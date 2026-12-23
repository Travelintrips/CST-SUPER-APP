-- CP-020 SOURCE-ONLY DRAFT. Never apply to active DB under this PR.
-- One append-only reclassification per original receipt, enforced in addition
-- to the original-journal row lock. Existing global manual journals unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS cp020_fee_correction_identity
 ON public.accounting_entries(company_id,source_event_id)
 WHERE source='manual' AND source_module='customer_portal'
   AND source_event_id LIKE 'customer_portal:fee_correction:%';

CREATE OR REPLACE FUNCTION public.cp020_protect_cp_entry() RETURNS trigger LANGUAGE plpgsql AS $cp$
BEGIN
  IF OLD.source_module='customer_portal' AND OLD.status='posted' THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CP020_CANONICAL_ENTRY_IMMUTABLE'; END IF;
    IF (NEW.company_id,NEW.journal_id,NEW.date,NEW.ref,NEW.description,NEW.source,NEW.source_id,
        NEW.source_module,NEW.source_event_id,NEW.status,NEW.total_debit,NEW.total_credit,
        NEW.created_by_id,NEW.bank_account_id,NEW.payment_method,NEW.payment_provider)
       IS DISTINCT FROM
       (OLD.company_id,OLD.journal_id,OLD.date,OLD.ref,OLD.description,OLD.source,OLD.source_id,
        OLD.source_module,OLD.source_event_id,OLD.status,OLD.total_debit,OLD.total_credit,
        OLD.created_by_id,OLD.bank_account_id,OLD.payment_method,OLD.payment_provider)
    THEN RAISE EXCEPTION 'CP020_CANONICAL_ENTRY_IMMUTABLE'; END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$cp$;
DROP TRIGGER IF EXISTS cp020_protect_cp_entry ON public.accounting_entries;
CREATE TRIGGER cp020_protect_cp_entry BEFORE UPDATE OR DELETE ON public.accounting_entries
 FOR EACH ROW EXECUTE FUNCTION public.cp020_protect_cp_entry();

CREATE OR REPLACE FUNCTION public.cp020_protect_cp_line() RETURNS trigger LANGUAGE plpgsql AS $cp$
BEGIN
  IF TG_OP<>'INSERT' THEN
    IF EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id=OLD.entry_id AND e.source_module='customer_portal' AND e.status='posted' FOR SHARE)
    THEN RAISE EXCEPTION 'CP020_CANONICAL_LINE_IMMUTABLE'; END IF;
  END IF;
  IF TG_OP<>'DELETE' THEN
    IF EXISTS(SELECT 1 FROM public.accounting_entries e WHERE e.id=NEW.entry_id AND e.source_module='customer_portal' AND e.status='posted' FOR SHARE)
    THEN RAISE EXCEPTION 'CP020_CANONICAL_LINE_IMMUTABLE'; END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$cp$;
DROP TRIGGER IF EXISTS cp020_protect_cp_line ON public.accounting_entry_lines;
CREATE TRIGGER cp020_protect_cp_line BEFORE INSERT OR UPDATE OR DELETE ON public.accounting_entry_lines
 FOR EACH ROW EXECUTE FUNCTION public.cp020_protect_cp_line();
