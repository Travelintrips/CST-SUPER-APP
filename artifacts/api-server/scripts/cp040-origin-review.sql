-- CP040 supplemental source-origin evidence, disposable review only.
BEGIN;
DO $guard$ BEGIN
 IF current_database() NOT IN ('cp038_restore','cp038_fixture') THEN RAISE EXCEPTION 'CP040_DISPOSABLE_DATABASE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM public.cp040_origin_evidence GROUP BY document_id HAVING document_id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.cp040_origin_evidence o LEFT JOIN cp040_review.master_review m ON m.id=o.document_id WHERE m.id IS NULL)
 OR EXISTS(SELECT 1 FROM cp040_review.master_review m LEFT JOIN public.cp040_origin_evidence o ON o.document_id=m.id WHERE o.document_id IS NULL)
 THEN RAISE EXCEPTION 'CP040_ORIGIN_SCOPE_REJECTED'; END IF;
END $guard$;
CREATE VIEW cp040_review.origin_review WITH (security_invoker=true) AS
WITH scope_ok AS (
 SELECT NOT EXISTS(SELECT 1 FROM public.cp040_origin_evidence GROUP BY document_id HAVING document_id IS NULL OR count(*)<>1)
 AND NOT EXISTS(SELECT 1 FROM public.cp040_origin_evidence o LEFT JOIN cp040_review.master_review m ON m.id=o.document_id WHERE m.id IS NULL)
 AND NOT EXISTS(SELECT 1 FROM cp040_review.master_review m LEFT JOIN public.cp040_origin_evidence o ON o.document_id=m.id WHERE o.document_id IS NULL) valid
)
SELECT m.id,CASE
 WHEN NOT s.valid OR m.decision IN ('SOURCE_SCOPE_DRIFT_HOLD','SOURCE_SNAPSHOT_MISMATCH_HOLD') THEN 'ORIGIN_EVIDENCE_STALE_HOLD'
 WHEN o.source_seed_exact IS TRUE AND o.archive_header_exact IS TRUE AND o.archive_lines_exact IS TRUE
 AND o.current_header_exact IS TRUE AND o.current_lines_exact IS TRUE AND o.owner_qa_documented IS FALSE
 THEN 'DEMO_ORIGIN_CORROBORATED_REVIEW_ONLY'
 WHEN o.owner_qa_documented IS TRUE AND o.owner_qa_reference_exact IS TRUE AND o.source_seed_exact IS FALSE
 THEN 'OWNER_QA_ORIGIN_DOCUMENTED_LIFECYCLE_HOLD'
 ELSE 'UNKNOWN_ORIGIN_HOLD' END decision,
 false AS ar_admission_authorized,false AS journal_reversal_authorized
 FROM cp040_review.master_review m CROSS JOIN scope_ok s
 LEFT JOIN LATERAL(SELECT * FROM public.cp040_origin_evidence x WHERE x.document_id=m.id LIMIT 1) o ON s.valid;
REVOKE ALL ON cp040_review.origin_review FROM PUBLIC;
COMMIT;
