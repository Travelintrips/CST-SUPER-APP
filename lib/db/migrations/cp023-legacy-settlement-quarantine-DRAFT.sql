-- Additive CP-023 draft. Requires CP-022; never modifies historical finance rows.
CREATE UNIQUE INDEX cp023_batch_identity ON public.customer_portal_settlement_batches(id,company_id,canonical_bank_mutation_id);
CREATE TABLE public.customer_portal_legacy_quarantines(
 mutation_id integer PRIMARY KEY CHECK(mutation_id>0),
 company_id integer NOT NULL CHECK(company_id=1),
 group_digest text NOT NULL CHECK(group_digest ~ '^[a-f0-9]{64}$'),
 batch_count integer NOT NULL CHECK(batch_count>0),
 snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='array' AND jsonb_array_length(snapshot)=batch_count),
 owner_id text NOT NULL CHECK(length(trim(owner_id))>0),
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 4 AND 300),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(mutation_id,company_id)
);
CREATE TABLE public.customer_portal_legacy_quarantine_items(
 batch_id bigint PRIMARY KEY,
 company_id integer NOT NULL CHECK(company_id=1),
 mutation_id integer NOT NULL,
 FOREIGN KEY(mutation_id,company_id) REFERENCES public.customer_portal_legacy_quarantines(mutation_id,company_id),
 FOREIGN KEY(batch_id,company_id,mutation_id) REFERENCES public.customer_portal_settlement_batches(id,company_id,canonical_bank_mutation_id)
);
ALTER TABLE public.customer_portal_legacy_quarantines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_portal_legacy_quarantines FORCE ROW LEVEL SECURITY;
ALTER TABLE public.customer_portal_legacy_quarantine_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_portal_legacy_quarantine_items FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_portal_legacy_quarantines,public.customer_portal_legacy_quarantine_items FROM PUBLIC,anon,authenticated,service_role,cp022_portal_producer;
-- Only finance consumer can read; mutation is intentionally not granted.
-- A separately reviewed maintenance identity is required; no new membership.
GRANT SELECT ON public.customer_portal_legacy_quarantines,public.customer_portal_legacy_quarantine_items TO cp022_finance_consumer;
CREATE POLICY cp023_group_read ON public.customer_portal_legacy_quarantines FOR SELECT TO cp022_finance_consumer USING(company_id=1);
CREATE POLICY cp023_item_read ON public.customer_portal_legacy_quarantine_items FOR SELECT TO cp022_finance_consumer USING(company_id=1);
CREATE FUNCTION public.cp023_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'CP023_QUARANTINE_APPEND_ONLY' USING ERRCODE='55000'; END $$;
CREATE TRIGGER cp023_group_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.customer_portal_legacy_quarantines FOR EACH STATEMENT EXECUTE FUNCTION public.cp023_immutable();
CREATE TRIGGER cp023_item_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.customer_portal_legacy_quarantine_items FOR EACH STATEMENT EXECUTE FUNCTION public.cp023_immutable();
REVOKE ALL ON FUNCTION public.cp023_immutable() FROM PUBLIC,anon,authenticated,service_role;
