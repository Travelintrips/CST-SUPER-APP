import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { customerPortalPaymentCorrelation } from "./customerPortalPaymentContract.js";
import { getCustomerPortalFinanceMode } from "./financeBoundary.js";
import { reconcileCustomerPortalAr } from "./customerPortalArContract.js";

type ConfirmationInput = {
  paymentId: number;
  companyId: number;
  paymentMethod?: string | null;
  provider?: string | null;
  providerReference?: string | null;
  raw?: unknown;
  confirmedAt?: Date;
};

type ConfirmationResult = {
  payment: any;
  firstPaidTransition: boolean;
  financeEventId: number | null;
};

/**
 * Customer Portal's transitional finance boundary.
 *
 * The payment row lock is the idempotency gate for both webhook and
 * simulate-paid. The event is written in the same transaction as the
 * canonical paid transition; legacy accounting is deliberately outside this
 * helper and is called only when firstPaidTransition is true.
 */
export async function confirmCustomerPortalPayment(
  input: ConfirmationInput,
): Promise<ConfirmationResult> {
  return db.transaction(async (tx) => {
    // Match standalone Customer Portal: invoice first, payment second.
    // Discover the immutable reference without taking the payment row lock.
    const reference = await tx.execute(sql`
      SELECT ref_kind, ref_id FROM payments WHERE id = ${input.paymentId}
    `);
    const ref = (reference.rows as any[])[0];
    if (!ref) throw new Error("Payment not found");
    const mode = getCustomerPortalFinanceMode();
    let invoice: any = null;
    if (ref.ref_kind === "sales") {
      const result = await tx.execute(sql`
        SELECT id, company_id, grand_total, amount_paid, payment_status,
               invoice_status, status
          FROM sales_documents WHERE id = ${ref.ref_id} FOR UPDATE
      `);
      invoice = (result.rows as any[])[0];
      if (!invoice || Number(invoice.company_id) !== input.companyId || invoice.company_id == null) {
        throw new Error("CUSTOMER_PORTAL_PAYMENT_COMPANY_MISMATCH");
      }
    } else if (mode === "central") {
      throw new Error("CUSTOMER_PORTAL_CENTRAL_SALES_ONLY");
    }
    const locked = await tx.execute(sql`
      SELECT
        p.*,
        sd.customer_id AS sales_customer_id,
        sd.company_id AS sales_company_id,
        sd.doc_number AS sales_doc_number
      FROM payments p
      LEFT JOIN sales_documents sd
        ON p.ref_kind = 'sales'::payment_ref_kind
       AND sd.id = p.ref_id
      WHERE p.id = ${input.paymentId}
      FOR UPDATE OF p
    `);
    const payment = (locked.rows as any[])[0];
    if (!payment) throw new Error("Payment not found");
    if (payment.ref_kind !== ref.ref_kind || Number(payment.ref_id) !== Number(ref.ref_id) ||
        (payment.company_id != null && Number(payment.company_id) !== input.companyId)) {
      throw new Error("CUSTOMER_PORTAL_PAYMENT_REFERENCE_MISMATCH");
    }
    // The shared enum is paylabs even for portal manual reservations. Do not
    // overwrite manual evidence provenance through the provider path.
    if (payment.raw?.source === "customer_portal" &&
        typeof payment.raw?.idempotencyKey === "string" &&
        payment.provider_merchant_trade_no === payment.raw.idempotencyKey &&
        payment.provider_order_id === `portal-${payment.ref_id}-${payment.raw.idempotencyKey}` &&
        payment.payment_url == null) {
      throw new Error("CUSTOMER_PORTAL_MANUAL_PAYMENT_REQUIRES_PORTAL_REVIEW");
    }
    if (payment.status !== "pending" && payment.status !== "paid") {
      throw new Error("CUSTOMER_PORTAL_TERMINAL_PAYMENT_REQUIRES_REVIEW");
    }
    if (input.providerReference != null &&
        input.providerReference !== payment.provider_merchant_trade_no) {
      throw new Error("CUSTOMER_PORTAL_PROVIDER_REFERENCE_MISMATCH");
    }

    const firstPaidTransition = payment.status !== "paid";
    const paidAt = payment.paid_at ?? input.confirmedAt ?? new Date();
    const provider = input.provider ?? payment.provider ?? "paylabs";
    const paymentMethod = input.paymentMethod ?? payment.payment_method ?? null;
    const raw = input.raw === undefined ? payment.raw : input.raw;

    // Central mode owns both the paid transition and exact AR update.
    // Legacy/shadow retain their existing legacy accounting owner.
    let nextAr: ReturnType<typeof reconcileCustomerPortalAr> | null = null;
    if (mode === "central") {
      if (!invoice || payment.company_id == null ||
          invoice.invoice_status !== "invoiced" ||
          !["confirmed", "done", "completed"].includes(invoice.status)) {
        throw new Error("CUSTOMER_PORTAL_INVOICE_NOT_PAYABLE");
      }
      const installed = (await tx.execute(sql`SELECT to_regclass('customer_portal_payment_refunds') IS NOT NULL AS installed`)).rows[0]?.installed===true;
      if (installed && !firstPaidTransition) {
        const prior = await tx.execute(sql`SELECT payment_id FROM customer_portal_payment_refunds WHERE payment_id=${input.paymentId}`);
        if(prior.rows.length) throw Error("CUSTOMER_PORTAL_PAYMENT_ALREADY_REFUNDED");
      }
      const result = await tx.execute(sql`
        SELECT coalesce(sum(p.amount) FILTER (WHERE p.status='paid'),0) ${installed?sql`-coalesce(sum(r.refunded),0)`:sql``} AS paid,
               coalesce(sum(p.amount) FILTER (WHERE p.status='pending'),0) AS reserved,
               count(*) FILTER (WHERE (p.status IN ('paid','pending') AND
                 (p.amount IS NULL OR p.amount <= 0 OR p.amount <> trunc(p.amount,2)
                   OR p.company_id IS DISTINCT FROM ${input.companyId}))
                   ${installed?sql`OR (r.refunded>0 AND (r.bad>0 OR p.status<>'paid' OR r.refunded>p.amount))`:sql``}) AS invalid_amounts
          FROM payments p ${installed?sql`LEFT JOIN LATERAL (SELECT coalesce(sum(x.amount),0) refunded,count(*) FILTER (WHERE x.company_id IS DISTINCT FROM ${input.companyId} OR x.sales_document_id IS DISTINCT FROM ${invoice.id} OR x.amount<=0 OR x.journal_entry_id IS NULL) bad FROM customer_portal_payment_refunds x WHERE x.payment_id=p.id) r ON true`:sql``}
          WHERE p.ref_kind='sales' AND p.ref_id=${invoice.id}
      `);
      const totals=(result.rows as any[])[0];
      if((await tx.execute(sql`SELECT to_regclass('customer_portal_credit_notes') IS NOT NULL AS installed`)).rows[0]?.installed===true){
        const c=(await tx.execute(sql`SELECT coalesce(sum(amount),0) credit_notes,count(*) FILTER(WHERE company_id IS DISTINCT FROM ${input.companyId} OR amount<=0 OR journal_entry_id IS NULL) bad FROM customer_portal_credit_notes WHERE sales_document_id=${invoice.id}`)).rows[0] as any;
        totals.credit_notes=c.credit_notes;totals.invalid_amounts=String(Number(totals.invalid_amounts)+Number(c.bad));
      }
      nextAr = reconcileCustomerPortalAr(invoice, totals, payment.amount, firstPaidTransition);
    }
    if (firstPaidTransition) {
      await tx.execute(sql`
        UPDATE payments
           SET status = 'paid',
               paid_at = ${paidAt},
               updated_at = NOW(),
               company_id = ${input.companyId},
               payment_method = ${paymentMethod},
               raw = ${raw}
         WHERE id = ${input.paymentId}
      `);
    } else if (payment.company_id == null || payment.payment_method == null) {
      await tx.execute(sql`
        UPDATE payments
           SET company_id = COALESCE(company_id, ${input.companyId}),
               payment_method = COALESCE(payment_method, ${paymentMethod}),
               updated_at = NOW()
         WHERE id = ${input.paymentId}
      `);
    }

    if (firstPaidTransition && nextAr) {
      await tx.execute(sql`
        UPDATE sales_documents
           SET amount_paid=${nextAr.amountPaid}, payment_status=${nextAr.status}::sales_payment_status,
               updated_at=NOW()
         WHERE id=${invoice.id} AND company_id=${input.companyId}
      `);
    }

    const correlationId = customerPortalPaymentCorrelation(input.paymentId);
    let financeEventId: number | null = null;
    if (mode !== "legacy" && !firstPaidTransition) {
      // Never synthesize a new finance event from a historical paid row.
      const existing = await tx.execute(sql`
        SELECT id FROM customer_payment_finance_events
         WHERE source_project='customer_portal' AND source_payment_id=${input.paymentId}
           AND event_type='payment_confirmed' AND company_id=${input.companyId}
           AND correlation_id=${correlationId}
      `);
      financeEventId = Number((existing.rows as any[])[0]?.id ?? 0) || null;
      if (mode === "central" && financeEventId == null) {
        throw new Error("CUSTOMER_PORTAL_PAID_EVENT_MISSING_REQUIRES_REVIEW");
      }
    }
    if (mode !== "legacy" && firstPaidTransition) {
      const event = await tx.execute(sql`
        INSERT INTO customer_payment_finance_events (
          source_project, source_payment_id, event_type, correlation_id,
          company_id, customer_id, sales_document_id, order_id,
          amount, currency, payment_method, payment_provider,
          provider_reference, paid_at, confirmed_at, schema_version,
          product_scope, service_scope, tax_rule_id, tax_rate, tax_amount, tax_treatment
        )
        SELECT
          'customer_portal',
          p.id,
          'payment_confirmed',
          ${correlationId},
          ${input.companyId},
          CASE WHEN p.ref_kind = 'sales'::payment_ref_kind
            THEN sd.customer_id ELSE NULL END,
          CASE WHEN p.ref_kind = 'sales'::payment_ref_kind
            THEN p.ref_id ELSE NULL END,
          CASE WHEN p.ref_kind = 'logistic'::payment_ref_kind
            THEN p.ref_id ELSE NULL END,
          p.amount,
          'IDR',
          p.payment_method,
          ${provider},
          ${input.providerReference ?? payment.provider_merchant_trade_no},
          p.paid_at,
          ${input.confirmedAt ?? new Date()},
          1,
          sd.product_scope,
          (SELECT sdl.service_scope FROM sales_document_lines sdl
            WHERE sdl.document_id = sd.id AND sdl.service_scope IS NOT NULL
            ORDER BY sdl.id LIMIT 1),
          sd.tax_rate_id,
          (SELECT tr.tax_rate FROM tax_rules tr
            WHERE tr.id = sd.tax_rate_id AND tr.company_id = ${input.companyId}
            LIMIT 1),
          sd.tax_amount,
          sd.tax_treatment
        FROM payments p
        LEFT JOIN sales_documents sd
          ON p.ref_kind = 'sales'::payment_ref_kind
         AND sd.id = p.ref_id
        WHERE p.id = ${input.paymentId}
        ON CONFLICT (source_project, source_payment_id, event_type)
        DO UPDATE SET correlation_id = EXCLUDED.correlation_id
        RETURNING id
      `);
      financeEventId = Number((event.rows as any[])[0]?.id ?? 0) || null;
    }

    const current = await tx.execute(sql`
      SELECT * FROM payments WHERE id = ${input.paymentId}
    `);
    return {
      payment: (current.rows as any[])[0],
      firstPaidTransition,
      financeEventId,
    };
  });
}

