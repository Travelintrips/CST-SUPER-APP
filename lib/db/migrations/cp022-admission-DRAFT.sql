-- CP-022 DRAFT: new admissions only; never rewrite unresolved legacy batches.
ALTER TABLE public.customer_portal_settlement_batches ADD COLUMN cp022_admitted boolean NOT NULL DEFAULT false;
ALTER TABLE public.customer_portal_settlement_batches ADD CONSTRAINT cp022_admitted_identity
 CHECK(NOT cp022_admitted OR (company_id=1 AND canonical_bank_mutation_id IS NOT NULL AND canonical_key ~ '^customer_portal:payment:[1-9][0-9]*$'));
CREATE UNIQUE INDEX cp022_admitted_bank_unique ON public.customer_portal_settlement_batches(canonical_bank_mutation_id) WHERE cp022_admitted;

-- The tenant field itself is not sufficient: a writer must not relabel a
-- foreign-company document as company 1. Existing primary keys guarantee
-- these composite identities can be indexed without deduplicating history.
CREATE UNIQUE INDEX cp022_sales_document_company_identity ON public.sales_documents(id,company_id);
CREATE UNIQUE INDEX cp022_payment_company_invoice_identity ON public.payments(id,company_id,ref_id);
CREATE UNIQUE INDEX cp022_bank_mutation_company_identity ON public.bank_mutations(id,company_id);
CREATE UNIQUE INDEX cp022_journal_company_identity ON public.accounting_entries(id,company_id);
ALTER TABLE public.customer_portal_invoice_finance_events ADD CONSTRAINT cp022_issued_doc_company_fk
 FOREIGN KEY(sales_document_id,company_id) REFERENCES public.sales_documents(id,company_id);
ALTER TABLE public.customer_portal_credit_notes ADD CONSTRAINT cp022_credit_doc_company_fk
 FOREIGN KEY(sales_document_id,company_id) REFERENCES public.sales_documents(id,company_id),
 ADD CONSTRAINT cp022_credit_journal_company_fk FOREIGN KEY(journal_entry_id,company_id) REFERENCES public.accounting_entries(id,company_id);
ALTER TABLE public.customer_portal_payment_refunds ADD CONSTRAINT cp022_refund_doc_company_fk
 FOREIGN KEY(sales_document_id,company_id) REFERENCES public.sales_documents(id,company_id),
 ADD CONSTRAINT cp022_refund_payment_company_invoice_fk FOREIGN KEY(payment_id,company_id,sales_document_id) REFERENCES public.payments(id,company_id,ref_id),
 ADD CONSTRAINT cp022_refund_bank_company_fk FOREIGN KEY(bank_mutation_id,company_id) REFERENCES public.bank_mutations(id,company_id),
 ADD CONSTRAINT cp022_refund_journal_company_fk FOREIGN KEY(journal_entry_id,company_id) REFERENCES public.accounting_entries(id,company_id);

-- No login or membership is created or assigned. Runtime identities must be
-- verified separately; do not widen existing grants or bypass policies.
CREATE ROLE cp022_portal_producer NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
CREATE ROLE cp022_finance_consumer NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
GRANT USAGE ON SCHEMA public TO cp022_portal_producer,cp022_finance_consumer;
ALTER TABLE public.customer_portal_payment_refunds FORCE ROW LEVEL SECURITY;
ALTER TABLE public.customer_portal_credit_notes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.customer_portal_invoice_finance_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_portal_payment_refunds,public.customer_portal_credit_notes,public.customer_portal_invoice_finance_events
 FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.customer_portal_invoice_finance_events TO cp022_portal_producer;
GRANT SELECT ON public.customer_portal_invoice_finance_events TO cp022_finance_consumer;
GRANT SELECT ON public.customer_portal_payment_refunds,public.customer_portal_credit_notes TO cp022_portal_producer;
GRANT SELECT,INSERT ON public.customer_portal_payment_refunds,public.customer_portal_credit_notes TO cp022_finance_consumer;
CREATE POLICY cp022_invoice_read ON public.customer_portal_invoice_finance_events FOR SELECT TO cp022_portal_producer,cp022_finance_consumer USING(company_id=1);
CREATE POLICY cp022_invoice_write ON public.customer_portal_invoice_finance_events FOR INSERT TO cp022_portal_producer WITH CHECK(company_id=1);
CREATE POLICY cp022_refund_read ON public.customer_portal_payment_refunds FOR SELECT TO cp022_portal_producer,cp022_finance_consumer USING(company_id=1);
CREATE POLICY cp022_refund_write ON public.customer_portal_payment_refunds FOR INSERT TO cp022_finance_consumer WITH CHECK(company_id=1);
CREATE POLICY cp022_credit_read ON public.customer_portal_credit_notes FOR SELECT TO cp022_portal_producer,cp022_finance_consumer USING(company_id=1);
CREATE POLICY cp022_credit_write ON public.customer_portal_credit_notes FOR INSERT TO cp022_finance_consumer WITH CHECK(company_id=1);
-- Existing API roles may have received default direct grants. Keep them
-- denied explicitly, including TRUNCATE and the bypass-RLS service role.
REVOKE ALL ON FUNCTION public.cp019c_protect_bank_mutation(),public.cp019c_protect_import(),public.cp019c_protect_match(),
 public.cp019c_protect_refund(),public.cp020_protect_cp_entry(),public.cp020_protect_cp_line(),public.cp021_protect_invoice_event()
 FROM PUBLIC,anon,authenticated,service_role;
