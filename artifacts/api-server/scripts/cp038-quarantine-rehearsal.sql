-- CP038: projected evidence quarantine, DISPOSABLE DATABASE ONLY.
-- Not a production migration. No source tables, accounting balance or journal changed.
BEGIN;
DO $guard$ BEGIN
 IF current_database() NOT IN ('cp038_restore','cp038_fixture') THEN
 RAISE EXCEPTION 'CP038_DISPOSABLE_DATABASE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM public.sales_documents GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.payments GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.cp037_payment_provenance GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.cp036_company_evidence GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.cp036_invoice_evidence GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.accounting_entries GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.accounting_entry_lines GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.cp036_entry_evidence GROUP BY id HAVING id IS NULL OR count(*)<>1)
 OR EXISTS(SELECT 1 FROM public.chart_of_accounts GROUP BY id HAVING id IS NULL OR count(*)<>1)
 THEN RAISE EXCEPTION 'CP038_IDENTITY_AMBIGUOUS'; END IF;
END $guard$;
CREATE SCHEMA cp038_review;
REVOKE ALL ON SCHEMA cp038_review FROM PUBLIC;
CREATE VIEW cp038_review.document_evidence AS
SELECT d.id,d.company_id,d.invoice_status,d.invoice_date,d.due_date,
 EXISTS(SELECT 1 FROM public.cp036_company_evidence c WHERE c.id=d.company_id AND c.id>0) AS company_known,
 coalesce(x.has_number,false) has_number,coalesce(x.has_pdf,false) has_pdf,
 count(p.id) payment_count,
 coalesce(count(p.id)>0 AND d.company_id>0 AND EXISTS(SELECT 1 FROM public.cp036_company_evidence c WHERE c.id=d.company_id)
 AND bool_and(coalesce(p.company_id=d.company_id AND p.status='paid' AND p.amount>0
 AND z.document_id=d.id AND z.company_id=d.company_id AND z.document_company_id=d.company_id
 AND z.cfcp6c_doc AND z.cfcp6c_note AND z.raw_dev AND z.raw_cfcp6c AND z.typed_document_ref
 AND z.bank_reference_matches=0 AND z.bank_reference_amount_matches=0,false)),false) AS qa,
 encode(sha256(convert_to(jsonb_build_array(to_jsonb(d),to_jsonb(x),
  coalesce(jsonb_agg(jsonb_build_array(to_jsonb(p),to_jsonb(z)) ORDER BY p.id) FILTER(WHERE p.id IS NOT NULL),'[]'::jsonb))::text,'UTF8')),'hex') AS evidence_sha
FROM public.sales_documents d LEFT JOIN public.cp036_invoice_evidence x ON x.id=d.id
LEFT JOIN public.payments p ON p.ref_kind='sales' AND p.ref_id=d.id
LEFT JOIN public.cp037_payment_provenance z ON z.id=p.id
GROUP BY d.id,d.company_id,d.invoice_status,d.invoice_date,d.due_date,to_jsonb(d),x.has_number,x.has_pdf,to_jsonb(x);
CREATE TABLE cp038_review.quarantine (
 document_id int PRIMARY KEY,company_id int NOT NULL CHECK(company_id>0),
 evidence_sha text NOT NULL CHECK(evidence_sha ~ '^[0-9a-f]{64}$'),
 payment_count bigint NOT NULL CHECK(payment_count>0),
 classification text NOT NULL CHECK(classification='QA_CFCP6C_CORROBORATED'),
 recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);
ALTER TABLE cp038_review.quarantine ENABLE ROW LEVEL SECURITY;
ALTER TABLE cp038_review.quarantine FORCE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA cp038_review FROM PUBLIC;
CREATE FUNCTION cp038_review.guard_entry() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,cp038_review AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'CP038_APPEND_ONLY'; END IF;
 IF NOT EXISTS(SELECT 1 FROM cp038_review.document_evidence e WHERE e.id=NEW.document_id
 AND e.company_id=NEW.company_id AND e.qa AND e.evidence_sha=NEW.evidence_sha
 AND e.payment_count=NEW.payment_count) THEN RAISE EXCEPTION 'CP038_EVIDENCE_REJECTED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER quarantine_guard BEFORE INSERT OR UPDATE OR DELETE ON cp038_review.quarantine
 FOR EACH ROW EXECUTE FUNCTION cp038_review.guard_entry();
CREATE FUNCTION cp038_review.no_truncate() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'CP038_APPEND_ONLY'; END $$;
CREATE TRIGGER quarantine_no_truncate BEFORE TRUNCATE ON cp038_review.quarantine FOR EACH STATEMENT EXECUTE FUNCTION cp038_review.no_truncate();
INSERT INTO cp038_review.quarantine(document_id,company_id,evidence_sha,payment_count,classification)
 SELECT id,company_id,evidence_sha,payment_count,'QA_CFCP6C_CORROBORATED' FROM cp038_review.document_evidence WHERE qa;
-- Verify evidence again on every read; stale/changed records return to HOLD.
CREATE VIEW cp038_review.document_review AS
 SELECT e.*, CASE WHEN q.document_id IS NOT NULL AND e.qa AND e.company_id=q.company_id
 AND e.evidence_sha=q.evidence_sha AND e.payment_count=q.payment_count THEN 'QA_REVIEW_ONLY'
 WHEN q.document_id IS NOT NULL THEN 'STALE_EVIDENCE_HOLD'
 WHEN NOT e.company_known THEN 'COMPANY_IDENTITY_HOLD'
 WHEN e.invoice_status='invoiced' AND (e.invoice_date IS NULL OR NOT e.has_number OR NOT e.has_pdf) THEN 'ISSUANCE_EVIDENCE_HOLD'
 WHEN e.invoice_status IS DISTINCT FROM 'invoiced' THEN 'UNISSUED_HOLD'
 ELSE 'BUSINESS_EVIDENCE_HOLD' END AS decision
 FROM cp038_review.document_evidence e LEFT JOIN cp038_review.quarantine q ON q.document_id=e.id;
CREATE VIEW cp038_review.payment_review AS
 SELECT p.id,p.company_id,p.ref_id,
 CASE WHEN d.decision='QA_REVIEW_ONLY' AND d.company_id=p.company_id AND p.status='paid'
 THEN 'QA_REVIEW_ONLY' ELSE 'PAYMENT_EVIDENCE_HOLD' END decision
 FROM public.payments p LEFT JOIN cp038_review.document_review d ON d.id=p.ref_id WHERE p.ref_kind='sales';
-- Exact typed links only. Legacy invoice links without typed table remain candidates, never removed from GL.
CREATE VIEW cp038_review.gl_review AS
 SELECT e.id,e.company_id,e.source,
 CASE WHEN e.source='sales_payment' AND x.source_table='payments' AND EXISTS(
 SELECT 1 FROM cp038_review.payment_review p WHERE p.id=e.source_id AND p.company_id=e.company_id AND p.decision='QA_REVIEW_ONLY')
 THEN 'QA_TYPED_LINK_REVIEW'
 WHEN e.source='sales_invoice' AND EXISTS(SELECT 1 FROM cp038_review.document_review d WHERE d.id=e.source_id AND d.company_id=e.company_id AND d.decision='QA_REVIEW_ONLY')
 THEN CASE WHEN x.source_table='sales_documents' THEN 'QA_TYPED_LINK_REVIEW' ELSE 'QA_LEGACY_LINK_UNVERIFIED' END
 ELSE 'OTHER_GL_UNCHANGED' END decision
 FROM public.accounting_entries e LEFT JOIN public.cp036_entry_evidence x ON x.id=e.id;
REVOKE ALL ON ALL TABLES IN SCHEMA cp038_review FROM PUBLIC;
COMMIT;
