-- CP043 supplemental evidence review. Never post or certify business AR.
-- Run only on a disposable restore, with separate verified-source projections.
BEGIN READ ONLY;
DO $guard$ BEGIN
 IF current_database() NOT IN ('cp043_restore','cp043_fixture') THEN RAISE EXCEPTION 'CP043_DISPOSABLE_DB_REQUIRED'; END IF;
 IF to_regclass('public.cp043_invoice_proofs') IS NULL OR to_regclass('public.cp043_bank_proofs') IS NULL OR to_regclass('public.cp043_payment_refs') IS NULL THEN
   RAISE EXCEPTION 'CP043_INDEPENDENT_EVIDENCE_MISSING';
 END IF;
 IF EXISTS(SELECT 1 FROM public.sales_documents GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.payments GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.accounting_entries GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 OR EXISTS(SELECT 1 FROM public.cp036_bank_evidence GROUP BY id HAVING count(*)<>1 OR id IS NULL)
 THEN RAISE EXCEPTION 'CP043_DUPLICATE_SOURCE_ID'; END IF;
END $guard$;
WITH invoice_review AS (
 SELECT d.id,
   (SELECT count(*) FROM public.cp043_invoice_proofs x WHERE x.document_id=d.id)=1
   AND EXISTS(SELECT 1 FROM public.cp043_invoice_proofs x
     WHERE x.document_id=d.id AND d.company_id>0 AND x.company_id=d.company_id
       AND d.invoice_date=x.issued_on AND d.grand_total=x.gross AND x.gross>0 AND x.currency='IDR'
       AND x.source_kind='original_issued_invoice' AND x.sha256 ~ '^[a-f0-9]{64}$'
       AND (SELECT count(*) FROM public.cp043_invoice_proofs y WHERE y.sha256=x.sha256)=1)
   AND (SELECT count(*) FROM public.accounting_entries e WHERE e.company_id=d.company_id AND e.source='sales_invoice'
       AND e.source_id=d.id AND e.status='posted' AND e.date=d.invoice_date)=1 AS review_candidate
 FROM public.sales_documents d WHERE d.invoice_status='invoiced'
), payment_review AS (
 SELECT p.id,
  (SELECT count(*) FROM public.cp043_payment_refs r WHERE r.payment_id=p.id)=1
  AND (SELECT count(*) FROM public.cp043_bank_proofs x WHERE x.payment_id=p.id)=1
  AND EXISTS(SELECT 1 FROM public.cp043_payment_refs r
    JOIN public.cp043_bank_proofs x ON x.payment_id=r.payment_id AND x.reference_sha256=r.reference_sha256
    JOIN public.cp036_bank_evidence b ON b.id=x.mutation_id
    JOIN public.customer_portal_settlement_batches s ON s.canonical_bank_mutation_id=b.id
    JOIN public.customer_portal_settlement_items i ON i.settlement_id=s.id AND i.payment_id=p.id AND i.status='active'
    JOIN public.cp036_batch_evidence bx ON bx.id=s.id
    JOIN public.accounting_entries e ON e.id=s.settlement_journal_id
    WHERE r.payment_id=p.id AND p.company_id>0 AND r.company_id=p.company_id AND x.company_id=p.company_id
      AND b.company_id=p.company_id AND b.owner_company_id=p.company_id AND s.company_id=p.company_id
      AND r.reference_sha256 ~ '^[a-f0-9]{64}$' AND x.statement_sha256 ~ '^[a-f0-9]{64}$'
      AND x.source_kind='independent_bank_statement' AND x.currency='IDR' AND x.direction='IN' AND b.direction='IN'
      AND b.amount=x.net_amount AND b.credit_amount=x.net_amount AND bx.net_amount=x.net_amount AND x.net_amount>0
      AND b.debit_amount=0 AND b.suspected_duplicate IS FALSE AND b.accounting_posted IS TRUE
      AND b.reconciliation_status='reconciled' AND b.journal_entry_id=e.id AND e.company_id=p.company_id AND e.status='posted'
      AND e.date=x.bank_date AND i.gross_amount=p.amount AND s.status='posted'
      AND (SELECT count(*) FROM public.cp043_payment_refs z WHERE z.reference_sha256=r.reference_sha256)=1
      AND (SELECT count(*) FROM public.cp043_bank_proofs y WHERE y.mutation_id=x.mutation_id)=1
      AND (SELECT count(*) FROM public.cp043_bank_proofs y WHERE y.statement_sha256=x.statement_sha256 AND y.statement_row=x.statement_row)=1
      AND (SELECT count(*) FROM public.customer_portal_settlement_batches z WHERE z.canonical_bank_mutation_id=b.id)=1
      AND (SELECT count(*) FROM public.customer_portal_settlement_items z WHERE z.payment_id=p.id AND z.status='active')=1
      AND x.statement_row>0) AS review_candidate
 FROM public.payments p WHERE p.ref_kind='sales' AND p.status='paid'
)
SELECT 'CP043_INVOICED|'||count(*) FROM invoice_review
UNION ALL SELECT 'CP043_ORIGINAL_INVOICE_REVIEW_CANDIDATE|'||count(*) FROM invoice_review WHERE review_candidate IS TRUE
UNION ALL SELECT 'CP043_INVOICE_HOLD|'||count(*) FROM invoice_review WHERE review_candidate IS NOT TRUE
UNION ALL SELECT 'CP043_PAID|'||count(*) FROM payment_review
UNION ALL SELECT 'CP043_INDEPENDENT_BANK_REVIEW_CANDIDATE|'||count(*) FROM payment_review WHERE review_candidate IS TRUE
UNION ALL SELECT 'CP043_BANK_HOLD|'||count(*) FROM payment_review WHERE review_candidate IS NOT TRUE;
-- A match is only a review candidate, not proof of original file authenticity,
-- payment allocation, tax treatment, GL account ownership, or AR closure.
SELECT 'CP043_AR_RECONSTRUCTION_AUTHORIZED|false';
ROLLBACK;
