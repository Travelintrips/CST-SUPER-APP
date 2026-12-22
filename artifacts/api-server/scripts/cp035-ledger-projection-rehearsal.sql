-- CP035 only: disposable database projection, never update source history.
BEGIN;
DO $guard$ BEGIN
 IF current_database() NOT IN ('cp035_restore','cp035_fixture') THEN RAISE EXCEPTION 'CP035_DISPOSABLE_DATABASE_REQUIRED'; END IF;
 IF EXISTS (SELECT 1 FROM public.accounting_entries GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS (SELECT 1 FROM public.accounting_entry_lines GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS (SELECT 1 FROM public.chart_of_accounts GROUP BY id HAVING count(*)<>1 OR id IS NULL) THEN RAISE EXCEPTION 'CP035_DUPLICATE_ID'; END IF;
END $guard$;
CREATE TEMP TABLE cp035_projected_lines ON COMMIT DROP AS
SELECT l.*,CASE WHEN l.company_id IS NULL AND e.company_id>0 AND c.company_id=e.company_id THEN e.company_id ELSE l.company_id END projected_company_id
FROM public.accounting_entry_lines l LEFT JOIN public.accounting_entries e ON e.id=l.entry_id
LEFT JOIN public.chart_of_accounts c ON c.id=l.account_id;
DO $verify$ BEGIN
 IF (SELECT count(*) FROM cp035_projected_lines)<>(SELECT count(*) FROM public.accounting_entry_lines)
 OR EXISTS(SELECT 1 FROM cp035_projected_lines p JOIN public.accounting_entry_lines l USING(id)
 WHERE (p.entry_id,p.account_id,p.company_id,p.debit,p.credit) IS DISTINCT FROM (l.entry_id,l.account_id,l.company_id,l.debit,l.credit))
 THEN RAISE EXCEPTION 'CP035_FINANCIAL_IDENTITY_CHANGED'; END IF;
 IF EXISTS(SELECT 1 FROM cp035_projected_lines p LEFT JOIN public.accounting_entries e ON e.id=p.entry_id LEFT JOIN public.chart_of_accounts c ON c.id=p.account_id
 WHERE p.projected_company_id IS NULL OR p.projected_company_id<=0 OR p.projected_company_id IS DISTINCT FROM e.company_id OR p.projected_company_id IS DISTINCT FROM c.company_id)
 THEN RAISE EXCEPTION 'CP035_UNRESOLVED_OWNERSHIP'; END IF;
END $verify$;
SELECT 'CP035_PROJECTION|MAPPED|'||count(*) FROM cp035_projected_lines WHERE company_id IS NULL AND projected_company_id IS NOT NULL;
SELECT 'CP035_PROJECTION|VERIFIED_TOTAL|'||count(*) FROM cp035_projected_lines;
SELECT 'CP035_PROJECTION_ROLLBACK_ONLY_PASS';
ROLLBACK;
