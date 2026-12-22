BEGIN READ ONLY;
SELECT 'CP034_LINE_CLASS|'||classification||'|'||count(*) FROM (
 SELECT CASE WHEN e.id IS NULL THEN 'ORPHAN_REJECT'
   WHEN e.company_id IS NULL OR e.company_id<=0 THEN 'HEADER_COMPANY_UNVERIFIED'
   WHEN l.company_id IS NULL THEN 'MISSING_LINE_COMPANY_REVIEW'
   WHEN l.company_id IS DISTINCT FROM e.company_id THEN 'CROSS_COMPANY_REJECT'
   ELSE 'HEADER_LINE_AGREE_COA_NOT_CERTIFIED' END classification
 FROM public.accounting_entry_lines l LEFT JOIN public.accounting_entries e ON e.id=l.entry_id
) s GROUP BY classification ORDER BY classification;
SELECT 'CP034_COA_PRESENT|'||(to_regclass('public.chart_of_accounts') IS NOT NULL)::text;
SELECT 'CP034_CANONICAL_INVOICE_EVENTS_PRESENT|'||(to_regclass('public.customer_portal_invoice_finance_events') IS NOT NULL)::text;
SELECT 'CP034_AR_ROWS|'||count(*) FROM public.ar_subledger;
SELECT 'CP034_SALES_DOC_ROWS|'||count(*) FROM public.sales_documents;
SELECT 'CP034_PAYMENT_ROWS|'||count(*) FROM public.payments;
ROLLBACK;
