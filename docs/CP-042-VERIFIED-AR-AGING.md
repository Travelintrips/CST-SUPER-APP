# CP-042 — Verified AR Aging candidate (HOLD)
- Draft PR only; no deployment, merge, active database, OTP, worker changes.
- Legacy order exposure remains withheld. The Customer Portal report on the AR Aging page uses the existing Finance Owner capability and aging-gl boundary, company 1 only.
- Unknown-origin invoiced company documents without dated issuance evidence block certification conservatively until provenance is recovered. Diagnostic reconciliation is not business certification.
- PostgreSQL CI derives a disposable cohort from the actual synthetic Portal issuance, Owner AR posting, DP, final payment, partial refund, and credit note; expects AR/GL IDR 5.00 on the copied cohort and blocks absent and duplicate issuance evidence. Original mixed synthetic fixture stays held.
- UI tests exercise scoped read-only component and exact arithmetic response validation. These are synthetic, not hosted acceptance.
- Real historical AR remains uncertified; independent bank evidence and legacy source attribution remain blockers. No production release.
