-- CP036: diagnostic on encrypted, isolated projected restore; no posted journal repair.
BEGIN READ ONLY;
DO $guard$ BEGIN
 IF EXISTS(SELECT 1 FROM public.sales_documents GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.payments GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.accounting_entries GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.accounting_entry_lines GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.chart_of_accounts GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.customer_payment_finance_events GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.customer_portal_settlement_batches GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.customer_portal_settlement_items GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.cp036_invoice_evidence GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.cp036_entry_evidence GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.cp036_batch_evidence GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.cp036_bank_evidence GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.cp036_company_evidence GROUP BY id HAVING count(*)<>1 OR id IS NULL) THEN RAISE EXCEPTION 'CP036_DUPLICATE_OR_NULL_ID'; END IF;
END $guard$;
WITH i AS (
 SELECT d.id,d.company_id,d.invoice_status,d.invoice_date,x.has_number,x.has_pdf,x.tenant_audit_collision,x.alternate_ref_candidate,x.accounting_payment_candidate,
 (SELECT count(*) FROM public.accounting_entries e WHERE e.source='sales_invoice' AND e.status='posted' AND e.source_id=d.id AND e.company_id=d.company_id) j,
 (SELECT count(*) FROM public.customer_payment_finance_events f WHERE f.sales_document_id=d.id AND f.company_id>0) candidate_events,
 (SELECT count(*) FROM public.accounting_entries e WHERE e.source='sales_invoice' AND e.status='posted' AND e.source_id=d.id AND e.company_id>0) candidate_journals,
 (SELECT count(*) FROM public.payments p WHERE p.ref_kind='sales' AND p.ref_id=d.id AND p.company_id>0) candidate_payments
 FROM public.sales_documents d LEFT JOIN public.cp036_invoice_evidence x ON x.id=d.id
), facts AS (
 SELECT 'INVOICED' k,count(*) n FROM i WHERE invoice_status='invoiced'
 UNION ALL SELECT 'ISSUE_DATE_PRESENT',count(*) FROM i WHERE invoice_status='invoiced' AND invoice_date IS NOT NULL
 UNION ALL SELECT 'ISSUE_NUMBER_PRESENT',count(*) FROM i WHERE invoice_status='invoiced' AND has_number
 UNION ALL SELECT 'PDF_POINTER_PRESENT',count(*) FROM i WHERE invoice_status='invoiced' AND has_pdf
 UNION ALL SELECT 'TENANT_AUDIT_COLLISION_REJECT',count(*) FROM i WHERE invoice_status='invoiced' AND tenant_audit_collision
 UNION ALL SELECT 'POSTED_INVOICE_JOURNAL_UNIQUE',count(*) FROM i WHERE invoice_status='invoiced' AND j=1
 UNION ALL SELECT 'POSTED_INVOICE_JOURNAL_MISSING',count(*) FROM i WHERE invoice_status='invoiced' AND j=0
 UNION ALL SELECT 'MISSING_JOURNAL_ALTERNATE_REF_CANDIDATE',count(*) FROM i WHERE invoice_status='invoiced' AND j=0 AND alternate_ref_candidate
 UNION ALL SELECT 'MISSING_JOURNAL_ACCOUNTING_PAYMENT_CANDIDATE',count(*) FROM i WHERE invoice_status='invoiced' AND j=0 AND accounting_payment_candidate
 UNION ALL SELECT 'COMPANY_INVALID',count(*) FROM i WHERE company_id IS NULL OR company_id<=0 OR NOT EXISTS(SELECT 1 FROM public.cp036_company_evidence c WHERE c.id=i.company_id)
 UNION ALL SELECT 'COMPANY_INVALID_WITH_TYPED_CANDIDATE',count(*) FROM i WHERE (company_id IS NULL OR company_id<=0 OR NOT EXISTS(SELECT 1 FROM public.cp036_company_evidence c WHERE c.id=i.company_id)) AND (candidate_events+candidate_journals+candidate_payments)>0
)
SELECT 'CP036_INVOICE|'||k||'|'||n FROM facts ORDER BY k;

WITH paid AS (
 SELECT p.* FROM public.payments p WHERE p.ref_kind='sales' AND p.status='paid'
), chains AS (
 SELECT p.id,p.company_id,p.amount,p.ref_id,s.id item_id,s.gross_amount item_gross,b.id batch_id,b.company_id batch_company,b.gross_amount batch_gross,b.status batch_status,b.settlement_journal_id,b.canonical_bank_mutation_id,
 bx.net_amount,bx.mdr_amount,bx.fixed_fee_amount,bx.fee_tax_amount,m.id bank_id,m.company_id bank_company,m.owner_company_id,m.amount bank_amount,m.credit_amount,m.debit_amount,m.direction,m.status bank_status,m.reconciliation_status,m.accounting_posted,m.journal_entry_id,m.suspected_duplicate,e.id gl_id,e.company_id gl_company,e.status gl_status,e.total_debit,e.total_credit,ex.is_voided,ex.is_reversed,
 (SELECT count(*) FROM public.customer_payment_finance_events f WHERE f.source_project='customer_portal' AND f.event_type='payment_confirmed' AND f.source_payment_id=p.id AND f.sales_document_id=p.ref_id AND f.company_id=p.company_id AND f.amount=p.amount) AS event_exact,
 (SELECT count(*) FROM public.customer_payment_finance_events f WHERE f.source_project='customer_portal' AND f.event_type='payment_confirmed' AND f.source_payment_id=p.id) event_total,
 (SELECT count(*) FROM public.accounting_entries g JOIN public.cp036_entry_evidence gx ON gx.id=g.id WHERE g.source='sales_payment' AND g.status='posted' AND gx.source_table='payments' AND g.source_id=p.id AND g.company_id=p.company_id AND gx.is_voided IS NOT TRUE AND gx.is_reversed IS NOT TRUE) direct_gl,
 (SELECT count(*) FROM public.cp036_bank_evidence z WHERE z.matched_payment_id=p.id AND z.company_id=p.company_id) direct_bank,
 (SELECT count(*) FROM public.customer_portal_settlement_items t WHERE t.payment_id=p.id AND t.status='active') item_count,
 (SELECT count(*) FROM public.customer_portal_settlement_batches k WHERE k.canonical_bank_mutation_id=b.canonical_bank_mutation_id AND k.status='posted') reused,
 (SELECT coalesce(sum(t.gross_amount),0) FROM public.customer_portal_settlement_items t WHERE t.settlement_id=b.id AND t.status='active') batch_items_total,
 (SELECT count(*) FROM public.accounting_entry_lines l WHERE l.entry_id=e.id) gl_lines,
 (SELECT sum(l.debit) FROM public.accounting_entry_lines l WHERE l.entry_id=e.id) gl_debit,
 (SELECT sum(l.credit) FROM public.accounting_entry_lines l WHERE l.entry_id=e.id) gl_credit,
 (SELECT count(*) FROM public.accounting_entry_lines l LEFT JOIN public.chart_of_accounts c ON c.id=l.account_id WHERE l.entry_id=e.id AND (c.company_id IS DISTINCT FROM e.company_id OR (l.company_id IS NOT NULL AND l.company_id IS DISTINCT FROM e.company_id))) gl_owner_bad
 FROM paid p LEFT JOIN public.customer_portal_settlement_items s ON s.payment_id=p.id AND s.status='active'
 LEFT JOIN public.customer_portal_settlement_batches b ON b.id=s.settlement_id
 LEFT JOIN public.cp036_batch_evidence bx ON bx.id=b.id
 LEFT JOIN public.cp036_bank_evidence m ON m.id=b.canonical_bank_mutation_id
 LEFT JOIN public.accounting_entries e ON e.id=b.settlement_journal_id
 LEFT JOIN public.cp036_entry_evidence ex ON ex.id=e.id
), evaluated AS (
 SELECT *,coalesce(item_id IS NOT NULL AND item_count=1 AND company_id>0 AND company_id=batch_company AND amount>0 AND amount=item_gross AND batch_items_total=batch_gross AND batch_status='posted' AND net_amount>0 AND net_amount=batch_gross-coalesce(mdr_amount,0)-coalesce(fixed_fee_amount,0)-coalesce(fee_tax_amount,0),false) AS item_ok,
 coalesce(bank_id IS NOT NULL AND company_id=bank_company AND (owner_company_id IS NULL OR owner_company_id=company_id) AND direction='IN' AND bank_amount=net_amount AND credit_amount=net_amount AND coalesce(debit_amount,0)=0 AND suspected_duplicate IS NOT TRUE AND reused=1,false) AS bank_ok,
 coalesce(gl_id IS NOT NULL AND company_id=gl_company AND gl_status='posted' AND is_voided IS NOT TRUE AND is_reversed IS NOT TRUE AND gl_lines>=2 AND gl_debit>0 AND gl_debit=gl_credit AND gl_debit=total_debit AND gl_credit=total_credit AND gl_owner_bad=0,false) AS gl_ok,
 coalesce(accounting_posted AND journal_entry_id=settlement_journal_id AND bank_status<>'unmatched' AND reconciliation_status='reconciled',false) AS posting_ok
 FROM chains
), metrics AS (
 SELECT 'PAID' k,count(distinct id) n FROM evaluated
 UNION ALL SELECT 'EVENT_EXACT',count(distinct id) FROM evaluated WHERE event_exact=1 AND event_total=1
 UNION ALL SELECT 'DIRECT_GL_EXACT',count(distinct id) FROM evaluated WHERE direct_gl=1
 UNION ALL SELECT 'DIRECT_GL_MISSING',count(distinct id) FROM evaluated WHERE direct_gl=0
 UNION ALL SELECT 'DIRECT_BANK_EXACT',count(distinct id) FROM evaluated WHERE direct_bank=1
 UNION ALL SELECT 'SETTLEMENT_LINK',count(distinct id) FROM evaluated WHERE item_count=1 AND batch_company=company_id
 UNION ALL SELECT 'SETTLEMENT_ITEM_AND_FEES_EXACT',count(distinct id) FROM evaluated WHERE item_ok
 UNION ALL SELECT 'SETTLEMENT_BANK_NET_EXACT',count(distinct id) FROM evaluated WHERE item_ok AND bank_ok
 UNION ALL SELECT 'SETTLEMENT_BANK_DIRECTION_OUT',count(distinct id) FROM evaluated WHERE direction='OUT'
 UNION ALL SELECT 'SETTLEMENT_GL_BALANCED_OWNER_EXACT',count(distinct id) FROM evaluated WHERE item_ok AND gl_ok
 UNION ALL SELECT 'SETTLEMENT_BANK_GL_POSTING_EXACT',count(distinct id) FROM evaluated WHERE posting_ok
 UNION ALL SELECT 'FULL_CHAIN_REVIEW_CANDIDATE',count(distinct id) FROM evaluated WHERE event_exact=1 AND event_total=1 AND item_ok AND bank_ok AND gl_ok AND posting_ok
)
SELECT 'CP036_PAYMENT|'||k||'|'||n FROM metrics ORDER BY k;
SELECT 'CP036_AR_EXISTING|'||count(*) FROM public.ar_subledger;
-- No source document itself or canonical issuance/refund/credit chronology
-- is proven by these projections; never authorize an actual AR insert.
SELECT 'CP036_AR_RECONSTRUCTION_AUTHORIZED|false';
ROLLBACK;
