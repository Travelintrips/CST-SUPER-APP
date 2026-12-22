-- CP039: correction PREVIEW only, on disposable CP038 projected restore.
BEGIN;
DO $guard$ BEGIN
 IF current_database() NOT IN ('cp038_restore','cp038_fixture') THEN
 RAISE EXCEPTION 'CP039_DISPOSABLE_DATABASE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM public.accounting_settings GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.customer_portal_settlement_batches GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.customer_portal_settlement_items GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.cp036_bank_evidence GROUP BY id HAVING id IS NULL OR count(*)<>1)
 THEN RAISE EXCEPTION 'CP039_AMBIGUOUS_EVIDENCE_ID'; END IF;
END $guard$;
CREATE SCHEMA cp039_review;
REVOKE ALL ON SCHEMA cp039_review FROM PUBLIC;
CREATE VIEW cp039_review.journal_review AS
WITH shape AS (
 SELECT e.id,e.company_id,e.source,e.source_id,e.date,e.status,e.total_debit,e.total_credit,
  x.source_table,x.is_voided,x.is_reversed,g.decision lineage,
  count(l.id) line_count,coalesce(sum(l.debit),0) debit,coalesce(sum(l.credit),0) credit,
  count(l.id) FILTER(WHERE c.id IS NULL OR c.company_id IS DISTINCT FROM e.company_id
    OR (l.company_id IS NOT NULL AND l.company_id IS DISTINCT FROM e.company_id)
    OR l.debit IS NULL OR l.credit IS NULL OR l.debit<0 OR l.credit<0
    OR (l.debit>0 AND l.credit>0) OR (l.debit=0 AND l.credit=0)) bad_lines,
  count(l.id) FILTER(WHERE l.company_id IS NULL) projected_owner_lines,
  encode(sha256(convert_to(jsonb_build_array(to_jsonb(e),to_jsonb(x),
   coalesce(jsonb_agg(jsonb_build_array(to_jsonb(l),to_jsonb(c)) ORDER BY l.id) FILTER(WHERE l.id IS NOT NULL),'[]'::jsonb))::text,'UTF8')),'hex') original_sha
 FROM public.accounting_entries e JOIN cp038_review.gl_review g ON g.id=e.id
 LEFT JOIN public.cp036_entry_evidence x ON x.id=e.id
 LEFT JOIN public.accounting_entry_lines l ON l.entry_id=e.id
 LEFT JOIN public.chart_of_accounts c ON c.id=l.account_id
 GROUP BY e.id,e.company_id,e.source,e.source_id,e.date,e.status,e.total_debit,e.total_credit,
 x.source_table,x.is_voided,x.is_reversed,g.decision,to_jsonb(e),to_jsonb(x)
), evaluated AS (
 SELECT s.*,
 (SELECT count(*) FROM public.accounting_entries a JOIN public.cp036_entry_evidence ax ON ax.id=a.id
   WHERE a.source=s.source AND ax.source_table=s.source_table AND a.source_id=s.source_id AND a.company_id=s.company_id) duplicate_source_count,
 EXISTS(SELECT 1 FROM public.cp036_bank_evidence b WHERE b.journal_entry_id=s.id
   OR (s.source='sales_payment' AND b.matched_payment_id=s.source_id)) bank_link,
 EXISTS(SELECT 1 FROM public.customer_portal_settlement_batches b WHERE b.settlement_journal_id=s.id
   OR (s.source='sales_payment' AND EXISTS(SELECT 1 FROM public.customer_portal_settlement_items i WHERE i.settlement_id=b.id AND i.payment_id=s.source_id))) settlement_link,
 EXISTS(SELECT 1 FROM public.customer_portal_settlement_items i
   WHERE s.source='sales_payment' AND i.payment_id=s.source_id) item_link
 FROM shape s
)
SELECT *, CASE
 WHEN lineage='OTHER_GL_UNCHANGED' THEN 'OTHER_GL_UNCHANGED'
 WHEN lineage<>'QA_TYPED_LINK_REVIEW' THEN 'UNTYPED_LEGACY_HOLD'
 WHEN source<>'sales_payment' OR source_table IS DISTINCT FROM 'payments' THEN 'INVOICE_OR_OTHER_LINEAGE_HOLD'
 WHEN status IS DISTINCT FROM 'posted' OR is_voided IS DISTINCT FROM false OR is_reversed IS DISTINCT FROM false OR date IS NULL THEN 'JOURNAL_LIFECYCLE_HOLD'
 WHEN duplicate_source_count<>1 THEN 'DUPLICATE_SOURCE_HOLD'
 WHEN bank_link OR settlement_link OR item_link THEN 'BANK_SETTLEMENT_LINEAGE_HOLD'
 WHEN company_id IS NULL OR company_id<=0 OR line_count<2 OR bad_lines<>0 OR debit<=0 OR debit IS DISTINCT FROM credit OR debit IS DISTINCT FROM total_debit OR credit IS DISTINCT FROM total_credit THEN 'GL_STRUCTURE_HOLD'
 WHEN projected_owner_lines>0 THEN 'LINE_OWNERSHIP_PROJECTION_HOLD'
 ELSE 'STRUCTURAL_REVERSAL_PREVIEW_ONLY' END decision
FROM evaluated;
-- A projection, not a journal posting: no identity allocations or period override.
CREATE VIEW cp039_review.reversal_preview AS
 SELECT j.id original_entry_id,j.company_id,j.original_sha,l.id original_line_id,l.account_id,
 l.credit AS debit,l.debit AS credit
 FROM cp039_review.journal_review j JOIN public.accounting_entry_lines l ON l.entry_id=j.id
 WHERE j.decision='STRUCTURAL_REVERSAL_PREVIEW_ONLY';
CREATE VIEW cp039_review.held_document_evidence AS
 SELECT d.id,d.company_id,d.invoice_status,d.company_known,d.has_number,d.has_pdf,d.invoice_date,
 (SELECT count(*) FROM public.payments p JOIN public.cp036_company_evidence c ON c.id=p.company_id
  WHERE p.ref_kind='sales' AND p.ref_id=d.id AND c.id>0) typed_payment_candidates,
 (SELECT count(*) FROM public.customer_payment_finance_events f JOIN public.cp036_company_evidence c ON c.id=f.company_id
  WHERE f.sales_document_id=d.id AND c.id>0 AND f.source_project='customer_portal') typed_event_candidates,
 (SELECT count(*) FROM public.accounting_entries e JOIN public.cp036_entry_evidence x ON x.id=e.id
  JOIN public.cp036_company_evidence c ON c.id=e.company_id WHERE e.source='sales_invoice'
  AND x.source_table='sales_documents' AND e.source_id=d.id AND e.status='posted' AND c.id>0) typed_gl_candidates,
 false AS independent_evidence_verified,false AS ar_admission_authorized
 FROM cp038_review.document_review d WHERE d.decision<>'QA_REVIEW_ONLY';
REVOKE ALL ON ALL TABLES IN SCHEMA cp039_review FROM PUBLIC;
COMMIT;
