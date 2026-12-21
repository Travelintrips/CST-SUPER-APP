-- CP-019C source proposal. Do not run on any live DB under this draft.
-- Immutable partial and full receipt refunds, only after independent outgoing bank evidence.
CREATE TABLE IF NOT EXISTS public.customer_portal_payment_refunds (
  payment_id INTEGER NOT NULL REFERENCES public.payments(id),
  company_id INTEGER NOT NULL CHECK(company_id=1),
  sales_document_id INTEGER NOT NULL REFERENCES public.sales_documents(id),
  bank_mutation_id INTEGER NOT NULL UNIQUE REFERENCES public.bank_mutations(id),
  refund_reference TEXT PRIMARY KEY CHECK(refund_reference ~ '^[A-Za-z0-9_-]{4,160}$'),
  amount NUMERIC(14,2) NOT NULL CHECK(amount>0),
  journal_entry_id INTEGER NOT NULL UNIQUE REFERENCES public.accounting_entries(id),
  owner_id TEXT NOT NULL,
  bank_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.customer_portal_payment_refunds ENABLE ROW LEVEL SECURITY;
-- No anonymous/authenticated direct write policies. The existing internal
-- transaction owner must be verified in the paired DEV release gate.
CREATE INDEX IF NOT EXISTS cp019c_refund_invoice_idx ON public.customer_portal_payment_refunds(company_id,sales_document_id);
-- No modification of existing OTP/session system or workers.

-- Authority and proof are immutable after posting. Generic bank correction
-- and void CAS cannot clear an accounted CP link or convert it into another
-- source. Corrections require a separate approved compensation contract.
CREATE OR REPLACE FUNCTION public.cp019c_protect_bank_mutation() RETURNS trigger LANGUAGE plpgsql AS $cp$
BEGIN
  IF OLD.linked_transaction_type IN ('customer_portal_payment','customer_portal_refund') AND OLD.journal_entry_id IS NOT NULL THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CP019C_CANONICAL_BANK_LINK_IMMUTABLE'; END IF;
    IF (NEW.company_id,NEW.bank_account_id,NEW.transaction_date,NEW.amount,NEW.credit_amount,NEW.debit_amount,NEW.direction,
        NEW.mutation_key,NEW.source,NEW.import_batch_id,NEW.import_row_id,NEW.status,NEW.journal_entry_id,
        NEW.accounting_posted,NEW.linked_transaction_type,NEW.linked_transaction_id,NEW.approved_by,NEW.approved_at)
      IS DISTINCT FROM
       (OLD.company_id,OLD.bank_account_id,OLD.transaction_date,OLD.amount,OLD.credit_amount,OLD.debit_amount,OLD.direction,
        OLD.mutation_key,OLD.source,OLD.import_batch_id,OLD.import_row_id,OLD.status,OLD.journal_entry_id,
        OLD.accounting_posted,OLD.linked_transaction_type,OLD.linked_transaction_id,OLD.approved_by,OLD.approved_at)
    THEN RAISE EXCEPTION 'CP019C_CANONICAL_BANK_LINK_IMMUTABLE'; END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$cp$;
DROP TRIGGER IF EXISTS cp019c_protect_bank_mutation ON public.bank_mutations;
CREATE TRIGGER cp019c_protect_bank_mutation BEFORE UPDATE OR DELETE ON public.bank_mutations
FOR EACH ROW EXECUTE FUNCTION public.cp019c_protect_bank_mutation();

CREATE OR REPLACE FUNCTION public.cp019c_protect_import() RETURNS trigger LANGUAGE plpgsql AS $cp$
BEGIN
  IF OLD.linked_transaction_type IN ('customer_portal_payment','customer_portal_refund') AND OLD.journal_entry_id IS NOT NULL THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CP019C_CANONICAL_IMPORT_IMMUTABLE'; END IF;
    IF (NEW.import_batch_id,NEW.unique_key,NEW.description,NEW.credit,NEW.debit,NEW.bank_account_id,
        NEW.transaction_date,NEW.status,NEW.journal_entry_id,NEW.linked_transaction_type,NEW.linked_transaction_id)
      IS DISTINCT FROM
       (OLD.import_batch_id,OLD.unique_key,OLD.description,OLD.credit,OLD.debit,OLD.bank_account_id,
        OLD.transaction_date,OLD.status,OLD.journal_entry_id,OLD.linked_transaction_type,OLD.linked_transaction_id)
    THEN RAISE EXCEPTION 'CP019C_CANONICAL_IMPORT_IMMUTABLE'; END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$cp$;
DROP TRIGGER IF EXISTS cp019c_protect_import ON public.bank_mutation_imports;
CREATE TRIGGER cp019c_protect_import BEFORE UPDATE OR DELETE ON public.bank_mutation_imports
FOR EACH ROW EXECUTE FUNCTION public.cp019c_protect_import();

CREATE OR REPLACE FUNCTION public.cp019c_protect_match() RETURNS trigger LANGUAGE plpgsql AS $cp$
BEGIN
  IF OLD.candidate_type IN ('customer_portal_payment','customer_portal_refund') AND OLD.candidate_source='public.payments' AND OLD.status='approved'
  THEN RAISE EXCEPTION 'CP019C_CANONICAL_APPROVAL_IMMUTABLE'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$cp$;
DROP TRIGGER IF EXISTS cp019c_protect_match ON public.bank_reconciliation_matches;
CREATE TRIGGER cp019c_protect_match BEFORE UPDATE OR DELETE ON public.bank_reconciliation_matches
FOR EACH ROW EXECUTE FUNCTION public.cp019c_protect_match();

CREATE OR REPLACE FUNCTION public.cp019c_protect_refund() RETURNS trigger LANGUAGE plpgsql AS $cp$
BEGIN
  RAISE EXCEPTION 'CP019C_REFUND_IMMUTABLE';
END
$cp$;
DROP TRIGGER IF EXISTS cp019c_protect_refund ON public.customer_portal_payment_refunds;
CREATE TRIGGER cp019c_protect_refund BEFORE UPDATE OR DELETE ON public.customer_portal_payment_refunds
FOR EACH ROW EXECUTE FUNCTION public.cp019c_protect_refund();

-- CP-019D: partial refunds and credit note draft, never apply to live DB here.
REVOKE ALL ON public.customer_portal_payment_refunds FROM PUBLIC;
CREATE INDEX IF NOT EXISTS cp019d_refund_payment_idx ON public.customer_portal_payment_refunds(payment_id);
CREATE TABLE IF NOT EXISTS public.customer_portal_credit_notes (
  sales_document_id INTEGER PRIMARY KEY REFERENCES public.sales_documents(id),
  company_id INTEGER NOT NULL CHECK(company_id=1),
  credit_reference TEXT NOT NULL UNIQUE CHECK(credit_reference ~ '^[A-Za-z0-9_-]{4,160}$'),
  amount NUMERIC(14,2) NOT NULL CHECK(amount>0),
  net_amount NUMERIC(14,2) NOT NULL CHECK(net_amount>=0),
  tax_amount NUMERIC(14,2) NOT NULL CHECK(tax_amount>=0),
  journal_entry_id INTEGER NOT NULL UNIQUE REFERENCES public.accounting_entries(id),
  owner_id TEXT NOT NULL, credit_date DATE NOT NULL, reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK(net_amount+tax_amount=amount)
);
ALTER TABLE public.customer_portal_credit_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_portal_credit_notes FROM PUBLIC;
DROP TRIGGER IF EXISTS cp019c_protect_credit_note ON public.customer_portal_credit_notes;
CREATE TRIGGER cp019c_protect_credit_note BEFORE UPDATE OR DELETE ON public.customer_portal_credit_notes
FOR EACH ROW EXECUTE FUNCTION public.cp019c_protect_refund();
