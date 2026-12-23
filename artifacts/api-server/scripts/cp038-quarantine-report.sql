-- Read only review, not a financial report or authorization.
BEGIN READ ONLY;
SELECT 'CP038_DOC|'||decision||'|'||count(*) FROM cp038_review.document_review GROUP BY decision ORDER BY decision;
SELECT 'CP038_PAYMENT|'||decision||'|'||count(*) FROM cp038_review.payment_review GROUP BY decision ORDER BY decision;
SELECT 'CP038_GL|'||decision||'|'||count(*) FROM cp038_review.gl_review GROUP BY decision ORDER BY decision;
SELECT 'CP038_UNRESOLVED|INVOICED|'||count(*) FROM cp038_review.document_review WHERE decision<>'QA_REVIEW_ONLY' AND invoice_status='invoiced';
SELECT 'CP038_UNRESOLVED|INVALID_COMPANY|'||count(*) FROM cp038_review.document_review WHERE decision<>'QA_REVIEW_ONLY' AND NOT company_known;
SELECT 'CP038_UNRESOLVED|ISSUANCE_PROOF|'||count(*) FROM cp038_review.document_review WHERE decision<>'QA_REVIEW_ONLY' AND invoice_status='invoiced' AND invoice_date IS NOT NULL AND has_number AND has_pdf;
SELECT 'CP038_UNRESOLVED|UNISSUED|'||count(*) FROM cp038_review.document_review WHERE decision<>'QA_REVIEW_ONLY' AND invoice_status IS DISTINCT FROM 'invoiced';
SELECT 'CP038_GL_ORIGINAL|'||count(*) FROM public.accounting_entries;
SELECT 'CP038_GL_LINES_ORIGINAL|'||count(*) FROM public.accounting_entry_lines;
SELECT 'CP038_AR_EXISTING|'||count(*) FROM public.ar_subledger;
SELECT 'CP038_AR_AGING_CERTIFIED|false';
SELECT 'CP038_RECONCILIATION_CERTIFIED|false';
ROLLBACK;
