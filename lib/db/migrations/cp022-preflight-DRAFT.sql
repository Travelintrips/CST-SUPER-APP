-- CP-022: read-only preflight within one externally managed migration transaction.
-- DRAFT: never run against an active DB without the separately approved release.
DO $cp$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('sales_documents','id','integer'),('sales_documents','company_id','integer'),('sales_documents','status','public.sales_doc_status'),
    ('sales_documents','invoice_status','public.sales_invoice_status'),('sales_documents','customer_id','integer'),
    ('sales_documents','invoice_date','date'),('sales_documents','due_date','date'),
    ('payments','id','integer'),('payments','company_id','integer'),('payments','ref_id','integer'),('payments','ref_kind','public.payment_ref_kind'),
    ('payments','provider','public.payment_provider'),('payments','paid_at','timestamp without time zone'),
    ('bank_mutations','id','integer'),('bank_mutations','company_id','integer'),('bank_mutations','bank_account_id','text'),('bank_mutations','transaction_date','text'),
    ('bank_reconciliation_matches','candidate_id','text'),
    ('bank_mutation_imports','bank_account_id','integer'),('bank_mutation_imports','transaction_date','date'),
    ('customer_finance_processing','id','bigint'),('customer_payment_finance_events','id','bigint'),
    ('customer_payment_finance_events','paid_at','timestamp with time zone'),
    ('customer_portal_settlement_batches','id','bigint'),('customer_portal_settlement_batches','canonical_bank_mutation_id','integer'),
    ('customer_portal_settlement_items','settlement_id','bigint'),
    ('accounting_entries','id','integer'),('accounting_entries','company_id','integer'),('accounting_entries','status','public.accounting_entry_status'),
    ('accounting_entries','source','public.accounting_entry_source'),('accounting_entries','checksum_hash','text'),
    ('accounting_entry_lines','entry_id','integer')
  ) AS v(rel,col,typ)
  LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a
      WHERE a.attrelid=to_regclass('public.'||r.rel) AND a.attname=r.col AND a.attnum>0
        AND NOT a.attisdropped AND a.atttypid=to_regtype(r.typ))
    THEN RAISE EXCEPTION 'CP022_SCHEMA_DRIFT %.% expected %',r.rel,r.col,r.typ; END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname IN ('customer_portal_payment_refunds','customer_portal_credit_notes',
    'customer_portal_invoice_finance_events','cp020_fee_correction_identity','cp022_admitted_bank_unique','cp022_sales_document_company_identity','cp022_payment_company_invoice_identity','cp022_bank_mutation_company_identity','cp022_journal_company_identity'))
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname IN ('cp019c_protect_bank_mutation','cp019c_protect_import','cp019c_protect_match','cp019c_protect_refund','cp020_protect_cp_entry','cp020_protect_cp_line','cp021_protect_invoice_event'))
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE NOT t.tgisinternal AND t.tgname IN (
      'cp019c_protect_bank_mutation','cp019c_protect_import','cp019c_protect_match','cp019c_protect_refund','cp019c_protect_credit_note',
      'cp020_protect_cp_entry','cp020_protect_cp_line','cp021_invoice_event_immutable'))
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=to_regclass('public.customer_portal_settlement_batches') AND a.attname='cp022_admitted' AND NOT a.attisdropped)
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname IN ('cp022_portal_producer','cp022_finance_consumer'))
  THEN RAISE EXCEPTION 'CP022_PARTIAL_OR_PRIOR_INSTALL_REVIEW_REQUIRED'; END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('anon','authenticated','service_role'))<>3
  THEN RAISE EXCEPTION 'CP022_EXPECTED_API_ROLES_MISSING'; END IF;
END
$cp$;
