# CP-022 — CST-DEV schema parity and migration rehearsal (draft only)

Read-only catalog audit informed the fixture: PostgreSQL 17.6; sales document and payment enums, text bank account/candidate identity, bigint settlement/event ids, timestamp without time zone for payment paid_at, posted-entry immutability trigger. The isolated test reproduces these selected contracts, not every installed trigger, foreign key or role membership. No active DB write, connection secret, deployment or worker activation.

## Ordered, reviewed migration plan
Preflight must run in an explicit transaction with the independently confirmed DEV target; stop if catalog differs or any candidate object already exists. Do not allow automatic migration/startup. Apply in order:
1. `cp022-preflight-DRAFT.sql`
2. `cp019c-customer-portal-refunds-DRAFT.sql`
3. `cp020-customer-portal-ledger-DRAFT.sql`
4. `cp021-customer-portal-invoice-event-DRAFT.sql`
5. `cp022-admission-DRAFT.sql`

Only a migration runner with explicit approval, backup/restore evidence, and verified runtime role identities may execute. Review current role membership, inherited grants and API exposure; the draft assigns NOLOGIN roles to no existing login. It restricts only the newly created objects, not unrelated live roles. Composite foreign keys bind new events/refunds/notes to the actual company of source documents, payments, bank mutations and journals; review index-building locks on shared tables in a separately approved maintenance window. No change to OTP. Do not use a privileged bypass-RLS service login as proof of runtime-user isolation.

Before financial data has been written, `cp022-rollback-DRAFT.sql` reverses only this bundle within a transaction, preserves older batches, and rejects partial deployment. After financial history exists, the down migration fails closed: disable the candidate feature/config through approved operations and plan append-only correction/forward recovery instead of deleting journals or evidence.

## Release gates
- Both draft heads and pinned paired checkout match; isolated Portal runtime and PostgreSQL + Owner synthetic DOM acceptance pass.
- Exact up/failure/down/reapply, forced RLS/API ACLs, initial schema drift and post-financial rollback denial pass on disposable PostgreSQL 17.6.
- The live historical duplicate/orphan settlement records are NOT modified. Candidate admission rejects ambiguous evidence and report flags historical anomalies. Historical reconciliation, deployment/real authenticated DEV UI acceptance, and binding of runtime roles remain separate HOLD gates. No user/session data is included in the fixture.
