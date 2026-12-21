import type pg from "pg";
export async function loadCustomerPortalNetTotals(client:Pick<pg.PoolClient,"query">,invoiceId:number,companyId:number){
  const installed=(await client.query("SELECT to_regclass('customer_portal_payment_refunds') IS NOT NULL AS refunds,to_regclass('customer_portal_credit_notes') IS NOT NULL AS credits")).rows[0];
  const refund=installed?.refunds===true,credit=installed?.credits===true;
  const r=await client.query(`SELECT coalesce(sum(p.amount) FILTER (WHERE p.status='paid'),0)
    ${refund?"- coalesce(sum(r.refunded),0)":""} AS paid,
    coalesce(sum(p.amount) FILTER (WHERE p.status='pending'),0) AS reserved,
    count(*) FILTER (WHERE (p.status IN ('paid','pending') AND (p.amount IS NULL OR p.amount<=0 OR p.amount<>trunc(p.amount,2) OR p.company_id IS DISTINCT FROM $2))
      ${refund?"OR (r.refunded>0 AND (r.bad>0 OR p.status<>'paid' OR r.refunded>p.amount))":""}) AS invalid_amounts
    FROM payments p ${refund?"LEFT JOIN LATERAL (SELECT coalesce(sum(x.amount),0) refunded,count(*) FILTER(WHERE x.company_id IS DISTINCT FROM $2 OR x.sales_document_id IS DISTINCT FROM $1 OR x.amount<=0 OR x.journal_entry_id IS NULL) bad FROM customer_portal_payment_refunds x WHERE x.payment_id=p.id) r ON true":""}
    WHERE p.ref_kind='sales' AND p.ref_id=$1`,[invoiceId,companyId]);
  const totals=r.rows[0];
  if(credit){
    const c=(await client.query(`SELECT coalesce(sum(amount),0) credit_notes,
      count(*) FILTER(WHERE company_id IS DISTINCT FROM $2 OR amount<=0 OR journal_entry_id IS NULL) bad
      FROM customer_portal_credit_notes WHERE sales_document_id=$1`,[invoiceId,companyId])).rows[0];
    totals.credit_notes=c.credit_notes;totals.invalid_amounts=String(Number(totals.invalid_amounts)+Number(c.bad));
  }
  return totals;
}
