import pg from "pg";
import { getCustomerPortalFinanceMode } from "./financeBoundary.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { postCustomerPortalSalesInvoiceAtomic, type AtomicPostingClient } from "./accounting.js";
import { resolveFinanceProjectConfigWithClient } from "./financeProjectConfigResolver.js";
import { settleCustomerPortalPayment } from "./customerPortalSettlementAdapter.js";
import { withCustomerPortalFinanceSavepoint } from "./customerPortalFinanceSavepoint.js";
import { loadCustomerPortalNetTotals } from "./customerPortalNetTotals.js";
import { reconcileCustomerPortalAr } from "./customerPortalArContract.js";

type QueryClient = Pick<pg.Pool, "query">;

function errorText(error: unknown): string {
  return String(error instanceof Error ? error.message : error).slice(0, 1000);
}

function manualReview(message: string): Error {
  return new Error(`CUSTOMER_PORTAL_MANUAL_REVIEW: ${message}`);
}

/** A manual event must be bound to the actual portal reservation, not a forged bank reference. */
export function validateManualPaymentProvenance(e:any,p:any,d:any){
  if(e.payment_method!=="portal_manual"&&e.payment_provider!=="portal_manual"&&p.payment_method!=="portal_manual"&&p.raw?.source!=="customer_portal")return;
  if(e.payment_method!=="portal_manual"||e.payment_provider!=="portal_manual"||p.payment_method!=="portal_manual"||
    p.provider!=="paylabs"||p.payment_url||p.raw?.source!=="customer_portal"||
    e.customer_id!==d.customer_id||e.product_scope!==d.product_scope||e.tax_rule_id!==d.tax_rate_id||e.tax_treatment!==d.tax_treatment||
    p.raw?.idempotencyKey!==e.provider_reference||p.provider_merchant_trade_no!==e.provider_reference||
    p.provider_order_id!==`portal-${e.sales_document_id}-${e.provider_reference}`||
    e.correlation_id!==`customer_portal:payment:${e.source_payment_id}:payment_confirmed`||
    !e.paid_at||!p.finance_paid_at||new Date(e.paid_at).getTime()!==new Date(p.finance_paid_at).getTime())
    throw manualReview("manual payment provenance mismatch");
}
export async function processCustomerPortalFinance(options: {
  client: pg.PoolClient;
  limit?: number;
  sourcePaymentIds?: number[];
  useSavepoints?: boolean;
}): Promise<{ claimed: number; posted: number; manualReview: number; retried: number }> {
  if (getCustomerPortalFinanceMode() !== "central" || (process.env.APP_ENV ?? process.env.NODE_ENV) === "production") {
    return { claimed: 0, posted: 0, manualReview: 0, retried: 0 };
  }
  const client = options.client;
  // The caller owns BEGIN/COMMIT. Verify it before any claim or write.
  if (!options.useSavepoints) throw new Error("CUSTOMER_PORTAL_TRANSACTION_SAVEPOINT_REQUIRED");
  await client.query("SAVEPOINT cp019b_transaction_check");
  await client.query("RELEASE SAVEPOINT cp019b_transaction_check");
  const schema=await client.query(`SELECT count(*)::int AS ready FROM pg_catalog.pg_class c
    WHERE c.oid IN (to_regclass('customer_portal_invoice_finance_events'),to_regclass('customer_portal_payment_refunds'),to_regclass('customer_portal_credit_notes'))
      AND c.relrowsecurity AND c.relforcerowsecurity AND has_table_privilege(c.oid,'SELECT')`);
  const admission=await client.query("SELECT to_regclass('cp022_admitted_bank_unique') IS NOT NULL AND EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('customer_portal_settlement_batches') AND attname='cp022_admitted' AND NOT attisdropped) AS ready");
  if(schema.rows[0]?.ready!==3||admission.rows[0]?.ready!==true)throw manualReview("CP022 protected finance schema missing");
  const postingClient = drizzle(client) as unknown as AtomicPostingClient;
  const limit = options.limit ?? 50;
  const sourcePaymentIds = options.sourcePaymentIds ?? null;
  await client.query(`
    INSERT INTO customer_finance_processing
      (source_project, source_payment_id, event_type, correlation_id)
    SELECT source_project, source_payment_id, event_type, correlation_id
      FROM customer_payment_finance_events e
     WHERE e.source_project='customer_portal' AND e.event_type = 'payment_confirmed'
           AND ($1::int[] IS NULL OR e.source_payment_id = ANY($1::int[]))
       AND NOT EXISTS (
         SELECT 1 FROM customer_finance_processing p
          WHERE p.source_project=e.source_project
            AND p.source_payment_id=e.source_payment_id
            AND p.event_type=e.event_type
        )
        ON CONFLICT DO NOTHING
  `, [sourcePaymentIds]);
  const claimed = await client.query(`
    UPDATE customer_finance_processing p
       SET status='processing', attempts=attempts+1, locked_at=NOW(), updated_at=NOW()
     WHERE p.id IN (
       SELECT p2.id FROM customer_finance_processing p2
         WHERE p2.source_project='customer_portal' AND p2.event_type='payment_confirmed' AND p2.status IN ('pending','failed')
           AND ($2::int[] IS NULL OR p2.source_payment_id = ANY($2::int[]))
          AND p2.available_at <= NOW()
          AND (p2.locked_at IS NULL OR p2.locked_at < NOW() - INTERVAL '15 minutes')
        ORDER BY p2.id
        FOR UPDATE SKIP LOCKED
        LIMIT $1
     )
     RETURNING p.*
  `, [limit, sourcePaymentIds]);
  let posted = 0, manualReviewCount = 0, retried = 0;
  for (const row of claimed.rows as Array<{ id: number; source_payment_id: number }>) {
    try {
      await withCustomerPortalFinanceSavepoint(client, async () => {
      // Lock the invoice before the payment, matching both AR writers. The
      // reference is rechecked in the joined event query after locking.
      const ref = await client.query(`
        SELECT sales_document_id FROM customer_payment_finance_events
         WHERE source_project='customer_portal' AND source_payment_id=$1 AND event_type='payment_confirmed'
      `, [row.source_payment_id]);
      if (ref.rows.length !== 1 || ref.rows[0].sales_document_id == null) throw manualReview("missing sales reference");
      await client.query("SELECT id FROM sales_documents WHERE id=$1 FOR UPDATE",[ref.rows[0].sales_document_id]);
      await client.query("SELECT id FROM payments WHERE id=$1 FOR UPDATE",[row.source_payment_id]);
      const event = await client.query(`
        SELECT e.*, p.company_id AS payment_company_id, sd.company_id AS document_company_id,
               sd.total_amount, sd.tax_amount AS document_tax_amount,
               sd.grand_total, sd.doc_number, sd.customer_name, sd.invoice_date,
               sd.invoice_status, sd.amount_paid, sd.payment_status AS invoice_payment_status,
               p.ref_kind AS payment_ref_kind, p.ref_id AS payment_ref_id,
               p.status AS payment_status, p.amount AS payment_amount, (to_jsonb(p)||jsonb_build_object('finance_paid_at',p.paid_at::timestamptz)) AS payment_snapshot, to_jsonb(sd) AS document_snapshot
          FROM customer_payment_finance_events e
          JOIN payments p ON p.id=e.source_payment_id
          LEFT JOIN sales_documents sd ON sd.id=e.sales_document_id
         WHERE e.source_project='customer_portal'
           AND e.source_payment_id=$1
           AND e.event_type='payment_confirmed'
         LIMIT 1
      `, [row.source_payment_id]);
      const e = event.rows[0];
      if (!e || Number(e.company_id) !== 1 || Number(e.payment_company_id) !== 1 ||
          Number(e.document_company_id) !== 1 || e.payment_status !== "paid" ||
          Number(e.sales_document_id)!==Number(ref.rows[0].sales_document_id) ||
          e.payment_ref_kind !== "sales" || Number(e.payment_ref_id) !== Number(e.sales_document_id) ||
          Number(e.amount) !== Number(e.payment_amount) || e.invoice_status !== "invoiced" ||
          e.currency !== "IDR") {
        throw manualReview("company ownership mismatch");
      }
      validateManualPaymentProvenance(e,e.payment_snapshot,e.document_snapshot);
      const totals = await loadCustomerPortalNetTotals(client,Number(e.sales_document_id),Number(e.company_id));
      try {
        reconcileCustomerPortalAr({grand_total:e.grand_total,amount_paid:e.amount_paid,payment_status:e.invoice_payment_status},
          totals,e.payment_amount,false);
      } catch {
        throw manualReview("AR balance requires reconciliation");
      }
      if (!["goods", "jasa"].includes(String(e.product_scope))) {
        throw manualReview("product scope missing or unknown");
      }
      if (e.product_scope === "jasa" && !String(e.service_scope ?? "").trim()) {
        throw manualReview("service scope missing");
      }
       if (e.tax_rule_id == null || e.tax_rate == null || e.tax_treatment !== "exclusive") {
        throw manualReview("tax snapshot incomplete or conflicting");
      }
      if (e.doc_number == null) throw manualReview("sales document missing");
      const effectiveDate = new Date(e.paid_at ?? new Date()).toISOString().slice(0, 10);
      const config = await resolveFinanceProjectConfigWithClient(client, {
        projectCode: "customer_portal",
        companyId: 1,
        paymentMethod: String(e.payment_method ?? ""),
        providerCode: String(e.payment_provider ?? ""),
        effectiveDate,
      });
      if (config.taxRuleId !== Number(e.tax_rule_id) || config.taxRate !== Number(e.tax_rate) || Number(e.document_tax_amount)!==Number(e.tax_amount)) {
        throw manualReview("tax snapshot does not match Customer Portal resolver");
      }
      if (e.product_scope === "jasa") {
        const mapping = await client.query(`
          SELECT coa_id FROM finance_project_coa_mappings
           WHERE finance_project_config_id=$2 AND account_role='REVENUE'
             AND product_scope='jasa' AND service_scope=$1 AND is_active
        `, [String(e.service_scope).trim().toLowerCase(),config.configId]);
        if (mapping.rows.length !== 1) throw manualReview("service revenue mapping is not deterministic");
        e.service_revenue_coa_id = Number(mapping.rows[0].coa_id);
      }
      const taxAccountId = config.accountIds.TAX_OUTPUT;
      const revenueAccountId = e.service_revenue_coa_id ?? config.accountIds.REVENUE;
      if (!taxAccountId || !revenueAccountId) throw manualReview("Customer Portal COA mapping missing");
      const invoiceDate = e.invoice_date instanceof Date ? e.invoice_date.toISOString().slice(0,10) : String(e.invoice_date ?? "");
      const invoiceJournalId = await postCustomerPortalSalesInvoiceAtomic(postingClient,{
        salesDocId: Number(e.sales_document_id),
        docNumber: String(e.doc_number),
        customerName: String(e.customer_name ?? "Customer Portal"),
        netAmount: Number(e.total_amount),
        taxAmount: Number(e.document_tax_amount ?? e.tax_amount ?? 0),
        taxAccountId,
        revenueAccountId,
        grandTotal: Number(e.grand_total),
        invoiceDate,
        companyId: 1,
      });
      if (!invoiceJournalId) throw new Error("CUSTOMER_PORTAL_ACCOUNTING_POST_FAILED");
      await settleCustomerPortalPayment(client, {
        paymentId: Number(row.source_payment_id),
        companyId: 1,
        providerCode: String(e.payment_provider),
        providerReference: e.provider_reference == null ? null : String(e.provider_reference),
        settlementDate: effectiveDate,
        grossAmount: Number(e.amount),
        config,
      });
      await client.query(`
        UPDATE customer_finance_processing
           SET status='posted', processed_at=NOW(), locked_at=NULL, last_error=NULL, updated_at=NOW()
         WHERE id=$1
      `, [row.id]);
      });
      posted++;
    } catch (error) {
      const message = errorText(error);
      const status =
        message.includes("CUSTOMER_PORTAL_MANUAL_REVIEW") || message.includes("BLOCKED_CONFIG_")
          ? "manual_review"
          : "failed";
      await client.query(`
        UPDATE customer_finance_processing
           SET status=$2, last_error=$3, locked_at=NULL,
               available_at=CASE WHEN $2='failed' THEN NOW()+INTERVAL '5 minutes' ELSE NOW() END,
               updated_at=NOW()
         WHERE id=$1
      `, [row.id, status, message]);
      if (status === "manual_review") manualReviewCount++; else retried++;
    }
  }
  return { claimed: claimed.rows.length, posted, manualReview: manualReviewCount, retried };
}

export function customerPortalFinanceClientShape(client: QueryClient): QueryClient {
  return client;
}