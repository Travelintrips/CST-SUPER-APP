import type pg from "pg";
/** Original payment stays paid for audit. A posted, full refund reduces the
 * invoice's received cash, never its original payment event. */
export async function loadCustomerPortalNetTotals(client:Pick<pg.PoolClient,"query">,invoiceId:number,companyId:number) {
  const installed=(await client.query("SELECT to_regclass('customer_portal_payment_refunds') IS NOT NULL AS installed")).rows[0]?.installed===true;
  const r=await client.query(`SELECT coalesce(sum(p.amount) FILTER (WHERE p.status='paid'),0)
    ${installed?"- coalesce(sum(r.amount),0)":""} AS paid,
    coalesce(sum(p.amount) FILTER (WHERE p.status='pending'),0) AS reserved,
    count(*) FILTER (WHERE (p.status IN ('paid','pending') AND
      (p.amount IS NULL OR p.amount<=0 OR p.amount<>trunc(p.amount,2) OR p.company_id IS DISTINCT FROM $2))
      ${installed?"OR (r.payment_id IS NOT NULL AND (r.company_id IS DISTINCT FROM $2 OR r.sales_document_id IS DISTINCT FROM $1 OR p.status<>'paid' OR r.amount<>p.amount OR r.journal_entry_id IS NULL))":""}) AS invalid_amounts
    FROM payments p ${installed?"LEFT JOIN customer_portal_payment_refunds r ON r.payment_id=p.id":""}
    WHERE p.ref_kind='sales' AND p.ref_id=$1`,[invoiceId,companyId]);
  return r.rows[0];
}
