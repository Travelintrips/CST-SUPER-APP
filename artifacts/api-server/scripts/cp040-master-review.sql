-- CP040: minimal current master snapshot comparison; not historical ownership or AR authorization.
BEGIN;
DO $guard$ BEGIN
 IF current_database() NOT IN ('cp038_restore','cp038_fixture') THEN RAISE EXCEPTION 'CP040_DISPOSABLE_DATABASE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM public.cp040_master_evidence GROUP BY document_id HAVING document_id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.cp040_master_evidence m LEFT JOIN cp039_review.held_document_evidence d ON d.id=m.document_id WHERE d.id IS NULL)
 OR EXISTS(SELECT 1 FROM cp039_review.held_document_evidence d LEFT JOIN public.cp040_master_evidence m ON m.document_id=d.id WHERE m.document_id IS NULL)
 THEN RAISE EXCEPTION 'CP040_SCOPE_COVERAGE_REJECTED'; END IF;
END $guard$;
CREATE SCHEMA cp040_review;
REVOKE ALL ON SCHEMA cp040_review FROM PUBLIC;
CREATE VIEW cp040_review.master_review WITH (security_invoker=true) AS
WITH scope_valid AS (
 SELECT NOT EXISTS(SELECT 1 FROM public.cp040_master_evidence GROUP BY document_id HAVING document_id IS NULL OR count(*)<>1)
 AND NOT EXISTS(SELECT 1 FROM public.cp040_master_evidence m LEFT JOIN cp039_review.held_document_evidence d ON d.id=m.document_id WHERE d.id IS NULL)
 AND NOT EXISTS(SELECT 1 FROM cp039_review.held_document_evidence d LEFT JOIN public.cp040_master_evidence m ON m.document_id=d.id WHERE m.document_id IS NULL) AS valid
)
SELECT d.id,d.company_id,d.invoice_status,d.company_known,CASE WHEN s.valid THEN m.master_company_id ELSE NULL END AS master_company_id,
 CASE
 WHEN NOT s.valid THEN 'SOURCE_SCOPE_DRIFT_HOLD'
 WHEN m.read_only IS DISTINCT FROM true OR m.identity_snapshot_match IS DISTINCT FROM true
 OR m.current_invoice_status IS DISTINCT FROM d.invoice_status
 OR m.current_date_present IS DISTINCT FROM (d.invoice_date IS NOT NULL)
 OR m.current_number_present IS DISTINCT FROM d.has_number
 OR m.current_pdf_present IS DISTINCT FROM d.has_pdf
 THEN 'SOURCE_SNAPSHOT_MISMATCH_HOLD'
 WHEN m.customer_ref_present IS DISTINCT FROM true THEN 'CUSTOMER_REF_ABSENT_HOLD'
 WHEN m.master_found IS DISTINCT FROM true THEN 'CUSTOMER_MASTER_MISSING_HOLD'
 WHEN m.master_company_id IS NULL OR m.master_company_id<=0 OR m.master_company_registered IS DISTINCT FROM true THEN 'MASTER_COMPANY_UNASSIGNED_HOLD'
 WHEN d.company_known AND d.company_id IS DISTINCT FROM m.master_company_id THEN 'MASTER_COMPANY_CONFLICT_HOLD'
 WHEN m.master_company_active IS DISTINCT FROM true THEN 'MASTER_COMPANY_INACTIVE_HOLD'
 WHEN m.name_exact_match IS DISTINCT FROM true THEN 'MASTER_CUSTOMER_NAME_MISMATCH_HOLD'
 WHEN NOT d.company_known THEN 'CURRENT_MASTER_CANDIDATE_ONLY_HOLD'
 WHEN m.master_created_before_document IS DISTINCT FROM true OR m.master_not_updated_after_document IS DISTINCT FROM true THEN 'CURRENT_OWNER_MATCH_CHRONOLOGY_HOLD'
 ELSE 'CURRENT_OWNER_MATCH_HISTORICAL_PROOF_HOLD' END decision,
 false AS historical_ownership_verified,
 false AS ar_admission_authorized
FROM cp039_review.held_document_evidence d CROSS JOIN scope_valid s
LEFT JOIN LATERAL (SELECT * FROM public.cp040_master_evidence x WHERE x.document_id=d.id LIMIT 1) m ON s.valid;
REVOKE ALL ON ALL TABLES IN SCHEMA cp040_review FROM PUBLIC;
COMMIT;
