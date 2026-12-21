# OpenSpec ownership checks

**Purpose** — Verify a proposed change against the integration history.

**Include** — Trusted runs, recovery and branch reconciliation.

**Exclude** — See [OpenSpec planning](../../docs/openspec.md) for creation and assessment.

The main branch workflow in `.github/workflows/verify-bi.yml` checks merge objects without executing candidate code.
Before merging, verify that the exact workflow from main ran successfully. Check the verification step and its PR number, base, head, merge and tree against the current candidate.
Reject a missing, skipped, stale or same-named substitute. Refresh with **Run workflow** on main using the PR number. Push results are diagnostic.

The first introduction of `sequence.json` on main anchors imported identities. Subsequent changes retain the same workflow, offset and ownership. A failed check after a bad push requires restoration from the last intact revision.
Stop issuance if the workflow changes or proof is unavailable. Preserve unmerged allocations. Never restart the sequence from a checkout’s maximum.

For an outstanding branch, refresh from main, find each former name with `pnpm openspec:backlog`, and reconcile local edits and newly added files into the canonical path.
Check both sides of renames. Keep past commit subjects and branch history intact. Re-run validation on the refreshed merge tree.
