-- CP041 consolidated review ledger, disposable copies only. No live migration.
BEGIN;
DO $guard$ BEGIN
 IF current_database() NOT IN ('cp038_restore','cp038_fixture') THEN RAISE EXCEPTION 'CP041_DISPOSABLE_DATABASE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM public.sales_documents GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM cp038_review.document_review GROUP BY id HAVING count(*)<>1)
 OR EXISTS(SELECT 1 FROM cp040_review.origin_review GROUP BY id HAVING count(*)<>1)
 THEN RAISE EXCEPTION 'CP041_SCOPE_AMBIGUOUS'; END IF;
END $guard$;
CREATE SCHEMA cp041_review;
REVOKE ALL ON SCHEMA cp041_review FROM PUBLIC;
CREATE VIEW cp041_review.evidence WITH (security_invoker=true) AS
SELECT d.id,d.company_id,d.invoice_status,
 CASE WHEN d.decision='QA_REVIEW_ONLY' THEN 'CFCP6C_QA_REVIEW_ONLY'
 WHEN d.decision='STALE_EVIDENCE_HOLD' THEN 'STALE_EVIDENCE_HOLD'
 WHEN o.decision='DEMO_ORIGIN_CORROBORATED_REVIEW_ONLY' THEN 'DEMO_REVIEW_ONLY'
 WHEN o.decision='OWNER_QA_ORIGIN_DOCUMENTED_LIFECYCLE_HOLD' THEN 'OWNER_QA_LIFECYCLE_HOLD'
 ELSE 'UNKNOWN_EVIDENCE_HOLD' END classification,
 encode(sha256(convert_to(jsonb_build_array(d.evidence_sha,d.decision,to_jsonb(o),to_jsonb(m))::text,'UTF8')),'hex') evidence_sha
FROM cp038_review.document_review d LEFT JOIN cp040_review.origin_review o ON o.id=d.id
LEFT JOIN public.cp040_master_evidence m ON m.document_id=d.id
WHERE NOT EXISTS(SELECT 1 FROM public.cp040_master_evidence GROUP BY document_id HAVING count(*)<>1 OR document_id IS NULL);
CREATE TABLE cp041_review.review_ledger(
 document_id int PRIMARY KEY,company_id int,classification text NOT NULL CHECK(classification IN
 ('CFCP6C_QA_REVIEW_ONLY','DEMO_REVIEW_ONLY','OWNER_QA_LIFECYCLE_HOLD')),
 evidence_sha text NOT NULL CHECK(evidence_sha ~ '^[a-f0-9]{64}$'),
 recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);
ALTER TABLE cp041_review.review_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE cp041_review.review_ledger FORCE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA cp041_review FROM PUBLIC;
CREATE FUNCTION cp041_review.guard_record() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,cp041_review AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'CP041_APPEND_ONLY'; END IF;
 IF NOT EXISTS(SELECT 1 FROM cp041_review.evidence e WHERE e.id=NEW.document_id
 AND e.company_id IS NOT DISTINCT FROM NEW.company_id AND e.classification=NEW.classification AND e.evidence_sha=NEW.evidence_sha)
 THEN RAISE EXCEPTION 'CP041_EVIDENCE_REJECTED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER review_guard BEFORE INSERT OR UPDATE OR DELETE ON cp041_review.review_ledger FOR EACH ROW EXECUTE FUNCTION cp041_review.guard_record();
CREATE TRIGGER review_no_truncate BEFORE TRUNCATE ON cp041_review.review_ledger FOR EACH STATEMENT EXECUTE FUNCTION cp038_review.no_truncate();
INSERT INTO cp041_review.review_ledger(document_id,company_id,classification,evidence_sha)
 SELECT id,company_id,classification,evidence_sha FROM cp041_review.evidence
 WHERE classification IN ('CFCP6C_QA_REVIEW_ONLY','DEMO_REVIEW_ONLY','OWNER_QA_LIFECYCLE_HOLD');
CREATE VIEW cp041_review.document_release WITH (security_invoker=true) AS
 SELECT d.id,d.company_id,CASE WHEN q.document_id IS NULL THEN 'UNKNOWN_EVIDENCE_HOLD'
 WHEN e.id IS NULL OR e.evidence_sha IS DISTINCT FROM q.evidence_sha OR e.classification IS DISTINCT FROM q.classification
 OR e.company_id IS DISTINCT FROM q.company_id THEN 'STALE_EVIDENCE_HOLD'
 ELSE q.classification END decision,
 false AS business_ar_admitted,false AS financial_release_authorized
 FROM public.sales_documents d LEFT JOIN cp041_review.review_ledger q ON q.document_id=d.id
 LEFT JOIN cp041_review.evidence e ON e.id=d.id;
CREATE VIEW cp041_review.journal_release WITH (security_invoker=true) AS
 SELECT j.id,j.company_id,j.lineage,j.decision,
 false AS posting_authorized,false AS reversal_authorized
 FROM cp039_review.journal_review j;
REVOKE ALL ON ALL TABLES IN SCHEMA cp041_review FROM PUBLIC;
COMMIT;
