-- CP-019C source proposal. Do not run on any live DB under this draft.
-- Immutable full receipt refunds, only after independent outgoing bank evidence.
CREATE TABLE IF NOT EXISTS public.customer_portal_payment_refunds (
  payment_id INTEGER PRIMARY KEY REFERENCES public.payments(id),
  company_id INTEGER NOT NULL CHECK(company_id=1),
  sales_document_id INTEGER NOT NULL REFERENCES public.sales_documents(id),
  bank_mutation_id INTEGER NOT NULL UNIQUE REFERENCES public.bank_mutations(id),
  refund_reference TEXT NOT NULL UNIQUE CHECK(refund_reference ~ '^[A-Za-z0-9_-]{4,160}$'),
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
