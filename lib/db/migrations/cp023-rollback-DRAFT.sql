-- Roll back CP-023 BEFORE CP-022, only if no evidence has been recorded.
LOCK TABLE public.customer_portal_legacy_quarantines,public.customer_portal_legacy_quarantine_items IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.customer_portal_legacy_quarantines) OR EXISTS(SELECT 1 FROM public.customer_portal_legacy_quarantine_items) THEN
  RAISE EXCEPTION 'CP023_ROLLBACK_BLOCKED_RETAIN_EVIDENCE';
 END IF;
END $$;
DROP TABLE public.customer_portal_legacy_quarantine_items;
DROP TABLE public.customer_portal_legacy_quarantines;
DROP FUNCTION public.cp023_immutable();
DROP INDEX public.cp023_batch_identity;
