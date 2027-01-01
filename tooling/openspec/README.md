# OpenSpec ownership checks

**Purpose** — Verify a proposed change against the integration history.

**Include** — Trusted runs, recovery and branch reconciliation.

**Exclude** — See [OpenSpec planning](../../docs/openspec.md) for creation and assessment.

The main branch workflow in `.github/workflows/verify-bi.yml` checks merge objects without executing candidate code.
When PR CI completes, the verifier requires one associated PR and checks its head against the CI run. For missing or ambiguous associations, including fork runs, use the manual refresh. Both routes check the merge’s parents against the PR before and after verification.
The merge may sit on an older commit of main, because GitHub rebuilds it in its own time. The push that lands the change checks it again against everything merged since.
Cancelled CI runs and stacked pull requests are skipped. Retargeting a stacked PR to main starts no check, so push a commit or run the workflow manually. When the PR has closed or a newer commit has replaced the one CI tested, the run passes with the notice “Nothing verified”, and the newer commit’s run does the check.
Before merging, verify that the exact workflow from main ran successfully. Check the verification step and its PR number, base, head, merge and tree against the current candidate.
Reject a missing, skipped, stale or same-named substitute, and a run that verified nothing. Refresh with **Run workflow** on main using the PR number. After merging the import or a checkpoint, confirm that the push verification succeeded on the exact integrated commit.

The first introduction of `sequence.json` on main anchors imported identities. Subsequent changes retain the same allocation workflow, offset and ownership. A failed check after a bad push requires restoration from the last intact revision.
Stop issuance if the workflow changes or proof is unavailable. Preserve unmerged allocations. Never restart the sequence from a checkout’s maximum.

## Change the verifier

`verify.cjs` and `verify-bi.yml` may change through a reviewed PR. The allocator, its workflow, `sequence.json` and the shared parsers may not.
Main’s copy judges the PR and the previous copy judges its push, so neither change can weaken its own check.
A push runs its own copy of the workflow, so only the exact versions listed in `invocations` count as proof. To change `verify-bi.yml`, check that it still runs the previous verifier and can’t succeed without it. Merge a PR that only appends its `git hash-object` value, then a second one with the change itself. Main’s verifier refuses a version it doesn’t list yet.

## Review a checkpoint

CI verifies each new allocation since the last checkpoint against GitHub. Local lookup stays offline. Before either the last verified boundary’s push record or the oldest uncheckpointed allocation expires, open a standalone PR changing only `tooling/openspec/checkpoint.json`.
Set `revision` to the full SHA of current main and `inventory` to the output of `git rev-parse <revision>:openspec/changes`. Use a JSON object with these two strings. Refresh both after any base change.
Require a fresh trusted verification of the entire interval, independent review and explicit merge approval. Only merged main PRs can establish a checkpoint. The association lookup alone cannot establish approval.
CI checks the latest standalone checkpoint first. It requires the pinned workflow’s successful main push and verification step for the integrated SHA. Without a verified checkpoint it requires the same proof for the import.
If a checkpoint failed verification, restore the last verified checkpoint exactly. If no verified starting point remains, stop for reviewed recovery. Never add a checkpoint to bypass missing evidence.

## Reconcile branches

For an outstanding branch, refresh from main, find each former name with `pnpm openspec:backlog`, and reconcile local edits and newly added files into the canonical path.
Check both sides of renames. Keep past commit subjects and branch history intact. Re-run validation on the refreshed merge tree.
