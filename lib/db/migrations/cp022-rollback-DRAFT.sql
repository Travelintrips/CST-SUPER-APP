-- CP-022 DRAFT down: only before the first canonical financial event.
-- Run in one transaction and never use CASCADE. Existing legacy records remain.
LOCK TABLE public.customer_portal_invoice_finance_events,public.customer_portal_payment_refunds,public.customer_portal_credit_notes,
 public.customer_portal_settlement_batches,public.accounting_entries,public.bank_mutations,public.bank_mutation_imports,public.bank_reconciliation_matches
 IN ACCESS EXCLUSIVE MODE;
DO $cp$
BEGIN
 IF EXISTS(SELECT 1 FROM public.customer_portal_invoice_finance_events)
 OR EXISTS(SELECT 1 FROM public.customer_portal_payment_refunds)
 OR EXISTS(SELECT 1 FROM public.customer_portal_credit_notes)
 OR EXISTS(SELECT 1 FROM public.customer_portal_settlement_batches WHERE cp022_admitted)
 OR EXISTS(SELECT 1 FROM public.accounting_entries WHERE source_module='customer_portal' AND status='posted')
 OR EXISTS(SELECT 1 FROM public.bank_mutations WHERE linked_transaction_type IN ('customer_portal_payment','customer_portal_refund') AND journal_entry_id IS NOT NULL)
 THEN RAISE EXCEPTION 'CP022_ROLLBACK_BLOCKED_FINANCIAL_HISTORY'; END IF;
END
$cp$;
DROP TRIGGER cp019c_protect_bank_mutation ON public.bank_mutations;
DROP TRIGGER cp019c_protect_import ON public.bank_mutation_imports;
DROP TRIGGER cp019c_protect_match ON public.bank_reconciliation_matches;
DROP TRIGGER cp020_protect_cp_entry ON public.accounting_entries;
DROP TRIGGER cp020_protect_cp_line ON public.accounting_entry_lines;
DROP TABLE public.customer_portal_invoice_finance_events;
DROP TABLE public.customer_portal_credit_notes;
DROP TABLE public.customer_portal_payment_refunds;
DROP FUNCTION public.cp021_protect_invoice_event();
DROP FUNCTION public.cp019c_protect_refund();
DROP FUNCTION public.cp019c_protect_bank_mutation();
DROP FUNCTION public.cp019c_protect_import();
DROP FUNCTION public.cp019c_protect_match();
DROP FUNCTION public.cp020_protect_cp_entry();
DROP FUNCTION public.cp020_protect_cp_line();
DROP INDEX public.cp022_sales_document_company_identity;
DROP INDEX public.cp022_payment_company_invoice_identity;
DROP INDEX public.cp022_bank_mutation_company_identity;
DROP INDEX public.cp022_journal_company_identity;
DROP INDEX public.cp020_fee_correction_identity;
DROP INDEX public.cp022_admitted_bank_unique;
ALTER TABLE public.customer_portal_settlement_batches DROP CONSTRAINT cp022_admitted_identity;
ALTER TABLE public.customer_portal_settlement_batches DROP COLUMN cp022_admitted;
REVOKE USAGE ON SCHEMA public FROM cp022_portal_producer,cp022_finance_consumer;
DROP ROLE cp022_portal_producer,cp022_finance_consumer;
