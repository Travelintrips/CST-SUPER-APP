# CP-034 — ledger company identity and AR custody

Draft only. Never apply historical backfills, migrations, grants, OTP changes, deployments or worker starts from this runbook.

* The actual DEV catalog contains nullable accounting_entry_lines.company_id, previously unmapped in the Drizzle schema. New central posting and manual draft replacement set it from the verified parent company, not a request line.
* Strict canonical replay rejects a missing or mismatched line company; both canonical AR/GL report checks flag it as unreconciled, even if amounts balance and COA matches. Existing posted rows are not altered.
* Run scripts/cp034-restore-ledger-review.sql only against the isolated selected logical restore, with its exact table fingerprints checked. It emits aggregates, not individual account/customer/transaction identities. Header/line agreement is not proof of account ownership.
* A missing company needs independent same-company COA and original journal/transaction evidence. A conflicting owner, orphan or missing source stays HOLD. Do not update historical posted entries; a correction workflow needs separately approved evidence, period/immutability review and a new isolated rehearsal.
* The selected backup does not certify AR: an empty subledger is not proof of zero receivables; sales and payment rows alone are not canonical invoice recognition/settlement/refund/credit-note/reversal lineage. Require a separately authorized read-only complete relevant source snapshot and compare canonical AR with GL before proposing any corrective entries. No automatic legacy sync or AR backfill from this checkpoint.
* Source test mutates only disposable fixtures to prove invalid replay and report rejection, then restores those fixtures. No actual DB migration or RLS alteration. Release stays HOLD until independent historical evidence, complete schema/role acceptance and authorized DEV release are established.
