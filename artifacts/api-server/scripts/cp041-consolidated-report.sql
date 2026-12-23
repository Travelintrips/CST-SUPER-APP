BEGIN READ ONLY;
SELECT 'CP041_DOCUMENT|'||decision||'|'||count(*) FROM cp041_review.document_release GROUP BY decision ORDER BY decision;
SELECT 'CP041_JOURNAL|'||decision||'|'||count(*) FROM cp041_review.journal_release GROUP BY decision ORDER BY decision;
SELECT 'CP041_AR|ADMITTED|'||count(*) FROM cp041_review.document_release WHERE business_ar_admitted;
SELECT 'CP041_GL|AUTHORIZED_REVERSALS|'||count(*) FROM cp041_review.journal_release WHERE reversal_authorized;
SELECT 'CP041_RELEASE|HOLD';
ROLLBACK;
