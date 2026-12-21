-- CP-021 DRAFT ONLY. Apply only after schema/role review, never automatically.
CREATE TABLE public.customer_portal_invoice_finance_events (
 sales_document_id integer PRIMARY KEY REFERENCES public.sales_documents(id),
 company_id integer NOT NULL CHECK (company_id=1),
 customer_id integer NOT NULL,
 correlation_id text NOT NULL UNIQUE CHECK (correlation_id='customer_portal:invoice:'||sales_document_id||':issued'),
 doc_number text NOT NULL, invoice_number text NOT NULL,
 invoice_date date NOT NULL, due_date date NOT NULL CHECK (due_date>=invoice_date),
 net_amount numeric(18,2) NOT NULL CHECK(net_amount>=0),
 tax_amount numeric(18,2) NOT NULL CHECK(tax_amount>=0),
 gross_amount numeric(18,2) NOT NULL CHECK(gross_amount>0 AND gross_amount=net_amount+tax_amount),
 currency text NOT NULL CHECK(currency='IDR'),
 product_scope text NOT NULL CHECK(product_scope IN ('goods','jasa')),
 service_scope text, tax_rule_id integer NOT NULL, tax_rate numeric NOT NULL CHECK(tax_rate>=0),
 tax_treatment text NOT NULL CHECK(tax_treatment='exclusive'),
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.customer_portal_invoice_finance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_portal_invoice_finance_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_portal_invoice_finance_events FROM PUBLIC;
-- Deployment requires explicit verified service-role grants/policies; default deny.
CREATE FUNCTION public.cp021_protect_invoice_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'CP021_INVOICE_EVENT_IMMUTABLE'; END;
$$;
CREATE TRIGGER cp021_invoice_event_immutable BEFORE UPDATE OR DELETE ON public.customer_portal_invoice_finance_events
 FOR EACH ROW EXECUTE FUNCTION public.cp021_protect_invoice_event();
