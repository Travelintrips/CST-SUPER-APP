-- CP037 correction plan: temporary only; source data remains unchanged.
BEGIN;
DO $guard$ BEGIN
 IF current_database() NOT IN ('cp037_restore','cp037_fixture') THEN RAISE EXCEPTION 'CP037_DISPOSABLE_DATABASE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM public.sales_documents GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.payments GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.cp037_payment_provenance GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 THEN RAISE EXCEPTION 'CP037_DUPLICATE_OR_NULL_ID'; END IF;
END $guard$;
CREATE TEMP TABLE cp037_payment_plan ON COMMIT DROP AS
SELECT p.id,p.ref_id document_id,p.company_id,
 CASE WHEN p.company_id>0 AND d.company_id=p.company_id AND x.document_id=p.ref_id AND x.company_id=p.company_id
 AND x.document_company_id=p.company_id AND x.cfcp6c_doc AND x.cfcp6c_note AND x.raw_dev AND x.raw_cfcp6c AND x.typed_document_ref
 THEN 'QA_CFCP6C_CORROBORATED' ELSE 'UNCLASSIFIED_HOLD' END classification,
 coalesce(x.bank_reference_matches,0) bank_reference_matches,
 coalesce(x.bank_reference_amount_matches,0) bank_reference_amount_matches,
 coalesce(x.bank_amount_only_matches,0) bank_amount_only_matches
FROM public.payments p LEFT JOIN public.sales_documents d ON d.id=p.ref_id AND d.company_id=p.company_id
LEFT JOIN public.cp037_payment_provenance x ON x.id=p.id
WHERE p.ref_kind='sales' AND p.status='paid';
CREATE TEMP TABLE cp037_document_plan ON COMMIT DROP AS
SELECT d.id,d.company_id,d.invoice_status,
 CASE WHEN d.company_id>0 AND count(p.id)>0 AND bool_and(p.classification='QA_CFCP6C_CORROBORATED') AND NOT EXISTS(SELECT 1 FROM public.payments z WHERE z.ref_kind='sales' AND z.ref_id=d.id AND (z.company_id IS DISTINCT FROM d.company_id OR z.status IS DISTINCT FROM 'paid')) THEN 'QA_CFCP6C_CORROBORATED'
 ELSE 'UNCLASSIFIED_HOLD' END classification,
 CASE WHEN d.company_id>0 AND count(p.id)>0 AND bool_and(p.classification='QA_CFCP6C_CORROBORATED') AND NOT EXISTS(SELECT 1 FROM public.payments z WHERE z.ref_kind='sales' AND z.ref_id=d.id AND (z.company_id IS DISTINCT FROM d.company_id OR z.status IS DISTINCT FROM 'paid')) THEN 'EXCLUDE_FROM_BUSINESS_AR_REVIEW_ONLY'
 WHEN d.invoice_status='invoiced' THEN 'HOLD_ORIGINAL_ISSUANCE_AND_OWNER_EVIDENCE'
 ELSE 'HOLD_UNISSUED_DOCUMENT_REVIEW' END proposed_action
FROM public.sales_documents d LEFT JOIN cp037_payment_plan p ON p.document_id=d.id AND p.company_id=d.company_id
GROUP BY d.id,d.company_id,d.invoice_status;
-- No invoice/AR/GL/bank mutations: QA label only excludes from a proposed review population.
SELECT 'CP037_DOCUMENT|'||classification||'|'||count(*) FROM cp037_document_plan GROUP BY classification ORDER BY classification;
SELECT 'CP037_DOCUMENT_ACTION|'||proposed_action||'|'||count(*) FROM cp037_document_plan GROUP BY proposed_action ORDER BY proposed_action;
SELECT 'CP037_PAYMENT|'||classification||'|'||count(*) FROM cp037_payment_plan GROUP BY classification ORDER BY classification;
SELECT 'CP037_BANK|ANY_REFERENCE|'||count(*) FROM cp037_payment_plan WHERE bank_reference_matches>0;
SELECT 'CP037_BANK|REFERENCE_AND_AMOUNT|'||count(*) FROM cp037_payment_plan WHERE bank_reference_amount_matches>0;
SELECT 'CP037_BANK|AMOUNT_ONLY|'||count(*) FROM cp037_payment_plan WHERE bank_amount_only_matches>0;
SELECT 'CP037_AR_EXISTING|'||count(*) FROM public.ar_subledger;
SELECT 'CP037_AR_RECONSTRUCTION_AUTHORIZED|false';
SELECT 'CP037_TEMP_CORRECTION_PLAN_ROLLBACK_ONLY_PASS';
ROLLBACK;
