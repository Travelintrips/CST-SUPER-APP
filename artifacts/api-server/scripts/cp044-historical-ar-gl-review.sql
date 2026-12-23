-- CP044 historical AR/GL diagnostic: disposable DB only, read-only, aggregate output.
BEGIN READ ONLY;
DO $guard$ BEGIN
 IF current_database() NOT IN ('cp044_restore','cp044_fixture') THEN RAISE EXCEPTION 'CP044_DISPOSABLE_DB_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM public.sales_documents GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.payments GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.accounting_entries GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.accounting_entry_lines GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.chart_of_accounts GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.cp036_entry_evidence GROUP BY id HAVING id IS NULL OR count(*)<>1)
 THEN RAISE EXCEPTION 'CP044_DUPLICATE_SOURCE_ID'; END IF;
END $guard$;
WITH cfg AS (
 SELECT company_id,min(ar_account_id) ar_id,count(*) n FROM public.accounting_settings GROUP BY company_id
), gl AS (
 SELECT e.id,e.company_id,e.source,e.source_id,e.date,e.source_module,e.source_event_id,
 coalesce(f.n=1 AND ac.company_id=e.company_id AND ac.type='asset' AND ac.is_active IS TRUE AND ac.is_postable IS TRUE AND ac.is_header IS FALSE,false) config_ok,
 count(l.id) lines,
 coalesce(sum(l.debit-l.credit) FILTER(WHERE l.account_id=f.ar_id),0) ar,
 coalesce(sum(l.debit),0) debit,coalesce(sum(l.credit),0) credit,
 count(l.id) FILTER(WHERE l.company_id IS DISTINCT FROM e.company_id OR c.company_id IS DISTINCT FROM e.company_id
 OR c.id IS NULL OR l.debit IS NULL OR l.credit IS NULL OR l.debit<0 OR l.credit<0 OR (l.debit>0 AND l.credit>0)) bad,
 e.total_debit,e.total_credit,
 coalesce(x.is_voided IS FALSE AND x.is_reversed IS FALSE,false) original_ok
 FROM public.accounting_entries e LEFT JOIN cfg f ON f.company_id=e.company_id
 LEFT JOIN public.chart_of_accounts ac ON ac.id=f.ar_id
 LEFT JOIN public.accounting_entry_lines l ON l.entry_id=e.id LEFT JOIN public.chart_of_accounts c ON c.id=l.account_id
 LEFT JOIN public.cp036_entry_evidence x ON x.id=e.id
 WHERE e.status='posted' AND e.source IN ('sales_invoice','sales_payment')
 GROUP BY e.id,e.company_id,e.source,e.source_id,e.date,e.source_module,e.source_event_id,f.n,f.ar_id,ac.company_id,ac.type,ac.is_active,ac.is_postable,ac.is_header,e.total_debit,e.total_credit,x.is_voided,x.is_reversed
), checked AS (
 SELECT *,config_ok AND original_ok AND lines>=2 AND bad=0 AND debit>0 AND debit=credit AND debit=total_debit AND credit=total_credit AS valid FROM gl
), invoice AS (
 SELECT d.id,d.company_id,
 CASE WHEN d.company_id IS NULL OR d.company_id<=0 OR NOT EXISTS(SELECT 1 FROM public.cp036_company_evidence c WHERE c.id=d.company_id AND c.active IS TRUE) THEN 'COMPANY_HOLD'
 WHEN d.invoice_date IS NULL OR d.grand_total IS NULL OR d.grand_total<=0 THEN 'ISSUANCE_FIELDS_HOLD'
 WHEN (SELECT count(*) FROM checked g WHERE g.source='sales_invoice' AND g.source_id=d.id)<>1 THEN 'JOURNAL_MISSING_OR_AMBIGUOUS_HOLD'
 WHEN NOT EXISTS(SELECT 1 FROM checked g WHERE g.source='sales_invoice' AND g.source_id=d.id AND g.company_id=d.company_id AND g.date=d.invoice_date
 AND g.valid IS TRUE AND g.ar=d.grand_total AND g.source_module='customer_portal' AND g.source_event_id='customer_portal:invoice:'||d.id) THEN 'AR_GL_LINEAGE_OR_ALLOCATION_HOLD'
 ELSE 'INVOICE_LEDGER_REVIEW_CANDIDATE' END decision
 FROM public.sales_documents d WHERE d.invoice_status='invoiced'
), payment AS (
 SELECT p.id,
 CASE WHEN p.company_id IS NULL OR p.company_id<=0 OR NOT EXISTS(SELECT 1 FROM public.sales_documents d WHERE d.id=p.ref_id AND d.company_id=p.company_id) THEN 'COMPANY_HOLD'
 WHEN p.amount IS NULL OR p.amount<=0 THEN 'AMOUNT_HOLD'
 WHEN (SELECT count(*) FROM checked g WHERE g.source='sales_payment' AND g.source_id=p.id)<>1 THEN 'JOURNAL_MISSING_OR_AMBIGUOUS_HOLD'
 WHEN NOT EXISTS(SELECT 1 FROM checked g WHERE g.source='sales_payment' AND g.source_id=p.id AND g.company_id=p.company_id AND g.ar=-p.amount) THEN 'AR_CREDIT_ALLOCATION_HOLD'
 WHEN NOT EXISTS(SELECT 1 FROM checked g
 JOIN public.customer_portal_settlement_batches b ON b.settlement_journal_id=g.id
 JOIN public.customer_portal_settlement_items i ON i.settlement_id=b.id AND i.payment_id=p.id AND i.status='active'
 WHERE g.source='sales_payment' AND g.source_id=p.id AND g.company_id=p.company_id AND g.valid IS TRUE AND g.ar=-p.amount
 AND b.company_id=p.company_id AND b.canonical_bank_mutation_id IS NOT NULL AND i.gross_amount=p.amount
 AND g.source_module='customer_portal' AND g.source_event_id='customer_portal:payment:'||p.id||':bank_mutation:'||b.canonical_bank_mutation_id
 AND (SELECT count(*) FROM public.customer_portal_settlement_items z WHERE z.payment_id=p.id AND z.status='active')=1
 AND (SELECT count(*) FROM public.customer_payment_finance_events f WHERE f.source_project='customer_portal' AND f.event_type='payment_confirmed' AND f.source_payment_id=p.id)=1
 AND EXISTS(SELECT 1 FROM public.customer_payment_finance_events f WHERE f.source_project='customer_portal' AND f.event_type='payment_confirmed' AND f.source_payment_id=p.id AND f.company_id=p.company_id AND f.sales_document_id=p.ref_id AND f.amount=p.amount AND f.currency='IDR')) THEN 'PAYMENT_LINEAGE_HOLD'
 ELSE 'PAYMENT_LEDGER_REVIEW_CANDIDATE' END decision
 FROM public.payments p WHERE p.ref_kind='sales' AND p.status='paid'
)
SELECT 'CP044_INVOICE|'||decision||'|'||count(*) FROM invoice GROUP BY decision
UNION ALL SELECT 'CP044_PAYMENT|'||decision||'|'||count(*) FROM payment GROUP BY decision
ORDER BY 1;
SELECT 'CP044_CANONICAL_LIFECYCLE_COMPLETE|'||(count(*)=1 AND coalesce(bool_and(invoice_events AND refunds AND credit_notes),false))::text FROM public.cp035_source_contract;
SELECT 'CP044_AR_EXISTING|'||count(*) FROM public.ar_subledger;
-- Ledger candidates do not prove original invoices or bank statements.
SELECT 'CP044_AR_RECONSTRUCTION_AUTHORIZED|false';
ROLLBACK;
