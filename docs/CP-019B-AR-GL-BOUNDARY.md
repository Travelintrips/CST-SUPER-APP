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
The consumer still calls postSalesInvoice without the consumer client and the
settlement adapter derives bank mutation rows from provider confirmation; no
central processing or finance release is permitted by this draft. Next gate must
establish same-transaction invoice and receipt posting with canonical company
COA, idempotent journal lines, two installments, rollback, reversals, and actual
independently sourced settlement evidence. Do not treat a provider confirmation
as a verified bank mutation. Standalone manual receipts remain AR-only until
the finance producer/ownership contract is explicitly integrated.
