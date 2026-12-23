# CP-019B source-only draft

Paired standalone Customer Portal PR #288 (baseline CP-019 PR #287).
Production remains legacy and HOLD; no service, environment, credentials, OTP,
database migration, or worker activation is authorized.

The payment producer locks a sales document before its payment, rechecks the
reference and company, refuses terminal/manual-provider conflicts, and in central
mode verifies exact paid and reserved totals before updating AR and creating the
finance event in the existing transaction. A paid-row replay cannot create a new
central event from history. The webhook and simulate-paid paths suppress legacy
journal writes and legacy balance recalculation in central mode. A non-paid
callback cannot overwrite a concurrently paid row.

The focused test exercises exact numeric AR arithmetic and checks source-level
owner/lock ordering. It is not an end-to-end database or accounting GL test.
The consumer now routes invoice posting through the existing canonical posting engine on the same supplied transaction client, with strict company-owned COA/journal checks, exact replay signature validation, no global fallback/migration or asynchronous posting side effects, and mandatory savepoints. The disposable PostgreSQL test exercises the exact savepoint helper with fixture ledger rows, rollback and retry; it is not an execution of the full canonical accounting adapter. The legacy settlement adapter still derives bank mutation rows from provider confirmation; no central processing or finance release is permitted by this draft. Next gate must validate actual canonical journal/settlement integration, outbox/immutability and independently sourced settlement evidence. Do not treat a provider confirmation
as a verified bank mutation. Standalone manual receipts remain AR-only until
the finance producer/ownership contract is explicitly integrated.
