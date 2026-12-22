# CP-027 — exact candidate build and DEV release HOLD
Scope: source-only certification, never deployment authority.

## Immutable pairing
- Standalone Customer Portal draft PR #288: `2011f3632e1b430bf821e339aa45b5c2e1bd876c`, CI #998 (run 50815207763) release gate and isolated PostgreSQL successful. Verified job steps frozen lockfile, tests, typecheck, build, bundle contract and synthetic runtime smoke.
- CST-SUPER-APP draft PR #21: use the actual PR HEAD, not a mutable branch name, and exact-head CP-027 and finance regression workflow results. Before CP-027 the finance candidate was `092af7e92f2f1f9bb5a8ebbb91c97187b6db541c`, CI #26 successful. Never treat the previous run as proof of a changed HEAD.
- CI builds are without runtime credentials, payment providers, active database or worker. Synthetic build provenance is not an OCI production image attestation. Do not start the API server with a live connection.

## Read-only operational baseline (22 Dec 2026)
The existing Portal DEV certified timer was active and enabled; its script resolves only refs/heads/dev-vps-certified, compares the fetched SHA, refuses unrecognized/non-fast-forward history and detects checkout drift. It checks invoice handler bytes against the certified source and retains the running image if no certified update is available. Current running image revision observed: 88d35d445e6311c75e0859f4d2a46d88f70078fb. The draft feature ref is not the certified ref. Do not move the certified ref, trigger the timer, change its setup or assume the same guard exists for SUPER-APP.
CP-026 catalog evidence: 113/113 columns, 14/14 source tables RLS enabled, 3/3 expected API roles, no candidate migration objects installed. Actual grant/role binding, Owner session, Finance configuration and candidate runtime acceptance not certified. 55 historical settlement batches and original independent bank evidence remain unresolved.

## Preconditions for a separately authorized DEV-only release window
1. Review exact synchronized HEADs and official CI results; neither draft is release authority. Invalidate the approval if either HEAD or the proposed migration digest changes.
2. Record existing image digests, config fingerprints (no secrets in evidence), certified-ref state, current service health, DB target identity, and runtime worker/dispatcher/finance feature state. Verify DEV identity independently; reject PROD.
3. Require explicit Owner approval covering exact paired revisions, backup ID, migration digests, least-privilege grants and rollback plan. Existing OTP mechanism remains unchanged. Do not grant direct clients access to finance tables. Default Finance Owner and central-processing config remains disabled; require separately scoped approval for any activation. No worker activation.
4. Require actual target-specific backup, encrypted custody and restore validation in a distinct disposable instance. Record expected schemas, ACL/RLS/policies, checksums and restore evidence. CP-025 fixture is not actual target backup. No active DB migration is authorized by this draft.
5. Review CP-022 migration and CP-023 quarantine plan, reconcile actual schema drift and approved role mapping; execute only within explicitly approved window. No destructive rollback, no correction of legacy bank rows using heuristics.
6. Require official DEV-only release path with exact merge SHA, official CI at that SHA, approved image digest, and target/fencing checks. Existing Portal timer follows a separate certified ref; do not repoint it to a draft. Verify SUPER-APP path independently before deployment.
7. Subsequent restricted hosted UI/API acceptance: verify read-only dashboard, real Owner role and existing OTP boundaries, company isolation and fail-closed disabled state. For financial acceptance use separately approved isolated synthetic data; no actual bank/provider activity under this checkpoint.
8. Abort on any mismatch, missing backup, CI failure, role/target drift, unexpected worker state, accounting imbalance or stale evidence. For runtime failure, use only separately approved prior verified image and compatible config, preserve financial history. For migration failure, roll back transaction and verify readback; never destructively down-migrate populated finance tables. Reconcile independently before resuming.

Current decision: **DEV HOLD / PROD HOLD**. No merge, deploy, active database change, credential/OTP change, external payment, certified-ref modification or worker activation.
