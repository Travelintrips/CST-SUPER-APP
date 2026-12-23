-- CP035: projected evidence only, no active database writes.
-- Run only on the disposable cp035_restore/fixture database.
BEGIN READ ONLY;
WITH id_checks AS (
 SELECT 'accounting_entries' name,count(*)-count(DISTINCT id) bad FROM public.accounting_entries
 UNION ALL SELECT 'accounting_entry_lines',count(*)-count(DISTINCT id) FROM public.accounting_entry_lines
 UNION ALL SELECT 'chart_of_accounts',count(*)-count(DISTINCT id) FROM public.chart_of_accounts
 UNION ALL SELECT 'sales_documents',count(*)-count(DISTINCT id) FROM public.sales_documents
 UNION ALL SELECT 'payments',count(*)-count(DISTINCT id) FROM public.payments
), line_review AS (
 SELECT l.id,e.company_id AS header_company,l.company_id AS line_company,c.company_id AS coa_company,
 CASE WHEN EXISTS(SELECT 1 FROM id_checks WHERE bad<>0) THEN 'DUPLICATE_ID_REJECT'
      WHEN e.id IS NULL OR e.company_id IS NULL OR e.company_id<=0 THEN 'HEADER_REJECT'
      WHEN c.id IS NULL OR c.company_id IS NULL OR c.company_id<=0 THEN 'COA_UNVERIFIED'
      WHEN c.company_id<>e.company_id THEN 'COA_CROSS_COMPANY_REJECT'
      WHEN l.company_id IS NULL THEN 'PROJECTED_COMPANY_ONLY'
      WHEN l.company_id<>e.company_id THEN 'LINE_CROSS_COMPANY_REJECT'
      ELSE 'EXACT_COMPANY_MATCH' END AS decision
 FROM public.accounting_entry_lines l LEFT JOIN public.accounting_entries e ON e.id=l.entry_id
 LEFT JOIN public.chart_of_accounts c ON c.id=l.account_id
)
SELECT 'CP035_LINE|'||decision||'|'||count(*) FROM line_review GROUP BY decision ORDER BY decision;
WITH source_gate AS (
 SELECT count(*)=1 AND coalesce(bool_and(invoice_events AND refunds AND credit_notes),false) AS complete
 FROM public.cp035_source_contract
), id_gate AS (
 SELECT (SELECT count(*)=count(DISTINCT id) FROM public.accounting_entries)
   AND (SELECT count(*)=count(DISTINCT id) FROM public.accounting_entry_lines)
   AND (SELECT count(*)=count(DISTINCT id) FROM public.chart_of_accounts)
   AND (SELECT count(*)=count(DISTINCT id) FROM public.sales_documents)
   AND (SELECT count(*)=count(DISTINCT id) FROM public.payments) AS valid
), cfg AS (
 SELECT company_id,min(ar_account_id) ar_account_id,count(*) n FROM public.accounting_settings GROUP BY company_id
), gl AS (
 SELECT e.id,e.company_id,e.source_id,e.total_debit,e.total_credit,
 count(l.id) lines,coalesce(sum(l.debit),0) debit,coalesce(sum(l.credit),0) credit,
 coalesce(sum(l.debit-l.credit) FILTER(WHERE l.account_id=f.ar_account_id),0) ar,
 count(l.id) FILTER(WHERE c.id IS NULL OR c.company_id IS DISTINCT FROM e.company_id
  OR (l.company_id IS NOT NULL AND l.company_id IS DISTINCT FROM e.company_id)
  OR l.debit IS NULL OR l.credit IS NULL OR l.debit<0 OR l.credit<0 OR (l.debit>0 AND l.credit>0)) bad
 FROM public.accounting_entries e LEFT JOIN public.accounting_entry_lines l ON l.entry_id=e.id
 LEFT JOIN public.chart_of_accounts c ON c.id=l.account_id LEFT JOIN cfg f ON f.company_id=e.company_id AND f.n=1
 WHERE e.status='posted' AND e.source='sales_invoice'
 GROUP BY e.id,e.company_id,e.source_id,e.total_debit,e.total_credit
), paid AS (
 SELECT company_id,ref_id,coalesce(sum(amount) FILTER(WHERE status='paid'),0) total,
 count(*) FILTER(WHERE status='paid' AND (amount IS NULL OR amount<=0)) invalid
 FROM public.payments WHERE ref_kind='sales' GROUP BY company_id,ref_id
), review AS (
 SELECT d.id,
 CASE
 WHEN NOT (SELECT valid FROM id_gate) THEN 'DUPLICATE_ID_REJECT'
 WHEN d.company_id IS NULL OR d.company_id<=0 THEN 'INVOICE_COMPANY_REJECT'
 WHEN d.invoice_status IS DISTINCT FROM 'invoiced' THEN 'NOT_INVOICED'
 WHEN d.grand_total IS NULL OR d.grand_total<=0 OR d.amount_paid IS NULL OR d.amount_paid<0 OR d.invoice_date IS NULL THEN 'INVOICE_FIELDS_INVALID'
 WHEN count(g.id)=0 THEN 'INVOICE_GL_MISSING'
 WHEN count(g.id)<>1 THEN 'INVOICE_GL_AMBIGUOUS'
 WHEN coalesce(f.n,0)<>1 OR ca.id IS NULL OR ca.company_id IS DISTINCT FROM d.company_id OR ca.type IS DISTINCT FROM 'asset' THEN 'AR_COA_UNVERIFIED'
 WHEN bool_or(g.lines<2 OR g.bad<>0 OR g.debit IS DISTINCT FROM g.credit OR g.debit IS DISTINCT FROM g.total_debit OR g.credit IS DISTINCT FROM g.total_credit OR g.ar IS DISTINCT FROM d.grand_total) THEN 'INVOICE_GL_INVALID'
 WHEN coalesce(p.invalid,0)>0 OR coalesce(p.total,0)>d.grand_total THEN 'PAYMENT_INVALID_OR_OVERPAID'
 WHEN coalesce(p.total,0) IS DISTINCT FROM d.amount_paid THEN 'PAID_SNAPSHOT_MISMATCH'
 WHEN NOT (SELECT complete FROM source_gate) THEN 'CANONICAL_LINEAGE_MISSING'
 ELSE 'CANONICAL_LINEAGE_REVIEW_REQUIRED' END AS decision
 FROM public.sales_documents d LEFT JOIN gl g ON g.company_id=d.company_id AND g.source_id=d.id
 LEFT JOIN cfg f ON f.company_id=d.company_id
 LEFT JOIN public.chart_of_accounts ca ON ca.id=f.ar_account_id
 LEFT JOIN paid p ON p.company_id=d.company_id AND p.ref_id=d.id
 GROUP BY d.id,d.company_id,d.invoice_status,d.grand_total,d.amount_paid,d.invoice_date,f.n,ca.id,ca.company_id,ca.type,p.total,p.invalid
)
SELECT 'CP035_AR|'||decision||'|'||count(*) FROM review GROUP BY decision ORDER BY decision;
SELECT 'CP035_CANONICAL_SOURCE_COMPLETE|'||(count(*)=1 AND coalesce(bool_and(invoice_events AND refunds AND credit_notes),false))::text FROM public.cp035_source_contract;
SELECT 'CP035_FACT|INVOICED_MISSING_DATE|'||count(*) FROM public.sales_documents WHERE invoice_status='invoiced' AND invoice_date IS NULL;
SELECT 'CP035_FACT|INVOICED_MISSING_POSTED_GL|'||count(*) FROM public.sales_documents d WHERE invoice_status='invoiced' AND NOT EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.company_id=d.company_id AND e.source_id=d.id AND e.status='posted' AND e.source='sales_invoice');
SELECT 'CP035_FACT|SALES_COMPANY_INVALID|'||count(*) FROM public.sales_documents WHERE company_id IS NULL OR company_id<=0;
SELECT 'CP035_AR_EXISTING|'||count(*) FROM public.ar_subledger;
-- No balances certified or writes authorized by this diagnostic.
SELECT 'CP035_AR_RECONSTRUCTION_AUTHORIZED|false';
ROLLBACK;
