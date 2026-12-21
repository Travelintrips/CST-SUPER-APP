# CP-024 — historical settlement evidence triage (DRAFT)
* No deployment or active schema/database change; no worker activation, OTP change, bank transaction, posting, or correction.
* DEV Finance Owner reads a current company-1 snapshot through its existing authentication and authorization. No new write action or permission. The CP023 reviewed group ledger must already be available. Missing schema, invisible source data (RLS), malformed response, or authorization failure blocks review rather than reporting zero.
* Triage lists every legacy (not CP022 admitted) settlement, including batches with items and unlinked batches. Exact one-item identity, paid sales payment, issued invoice, finance event/processing, bank direction/account/date/amount, original bank import with matching exact reference and approved match/audit, and journal provenance/lines are checked independently. No bank descriptions, names, or other-company records are returned.
* Review decisions:
  - Candidate quarantine: only the entire group satisfies CP023 review-only integrity rules. Existing valid evidence blocks quarantine.
  - Already quarantined: still HOLD, preserve history; changed evidence reopens review.
  - Missing payment: retrieve original payment, invoice, event and bank documentation; never create a substitute.
  - Voided/unposted/missing journal: review original ledger and authorized reversal chain. Never repost or reverse because a header is missing.
  - Missing independent bank evidence: obtain original statement/import row and exact reference, match currency/amount/account/direction/date, and separately authorized documented Finance Owner review. A Google Sheet description, similar payment ID or balanced journal is insufficient.
  - Ambiguous/cross-company or unmatched evidence: maintain hold, no reassignment, no canonical winner.
  - All structural indicators exact: HOLD manual accounting validation. This endpoint never certifies GL/AR or releases a historical settlement.
* The UI displays per-group dispositions and per-batch reasons, verifies company, exact response counts and HOLD, and removes stale output/locks on invalid responses. No direct quarantine/reconciliation control is added. Existing CP023 write flag remains off and existing bank-reuse and release gates remain unchanged.
* Real repair requires separately reviewed bank statement evidence, verified payment/invoice and reversal lineage, Finance Owner maintenance authorization, tested role mapping, backup, explicit migration/rollback plan, and approval before touching active data.
* Synthetic acceptance: 55 fabricated batches (42 itemless in 34 groups, 13 with items in 13 unique groups), 3 missing payments among those with items, one voided journal, two outgoing sheet mutations, absent independent imports; 34 quarantines stay HOLD. A structurally exact synthetic legacy row also stays HOLD. Validate ignored or malformed results in React DOM. No actual customer identifiers or amounts in the fixture.
