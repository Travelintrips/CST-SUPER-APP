BEGIN READ ONLY;
SELECT 'CP040_MASTER|'||decision||'|'||count(*) FROM cp040_review.master_review GROUP BY decision ORDER BY decision;
SELECT 'CP040_SCOPE|'||count(*) FROM cp040_review.master_review;
SELECT 'CP040_MASTER|HISTORICAL_OWNER_VERIFIED|'||count(*) FROM cp040_review.master_review WHERE historical_ownership_verified;
SELECT 'CP040_AR|ADMITTED|'||count(*) FROM cp040_review.master_review WHERE ar_admission_authorized;
SELECT 'CP040_AR|AGEING_CERTIFIED|false';
SELECT 'CP040_BANK|RECONCILIATION_CERTIFIED|false';
ROLLBACK;
