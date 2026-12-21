# BI migration rehearsal

**Purpose** — Check a proposed move from the frozen register to change metadata.

**Include** — Local rehearsal, recovery and the trusted transition check.

**Exclude** — Follow [OpenSpec planning](../../docs/openspec.md) for current creation and assessment rules.

## Local checks

Run `node tooling/openspec/migration.cjs YYYY-MM-DD` at the repository root with the intended archive date. This prints JSON without writing changes.
Compare `moves` with the complete backlog including archives. Check the structured fields, estimate comments and cancellation provenance.
The `review` list includes matching tracked lines in archives. Inspect each match in context. Historical citations and ordinary product words can share a name with a change.
Regenerate from a fresh main tree if inputs change. A failed rehearsal leaves no partial output in the repository.

Numbered creation stays disabled. Publication needs Python 3 and an exclusive directory rename on the host filesystem. An unsupported host fails without replacing a destination. `pnpm openspec:new example --no-bi` delegates to native OpenSpec. Do not dispatch the allocator for rehearsal.
When qualifying creation after installation, keep the request UUID and run ID. Find a lost response by the exact run title `BI <uuid> <slug>`.
Resume with `--request <uuid> --run-id <id>` and the original slug and options. A new dispatch consumes another number.
After a killed process, inspect any claim or staging directory and establish ownership and process exit before moving it aside. Preserve any published change and reconcile its receipt.

## Transition check

The main branch workflow in `.github/workflows/verify-bi.yml` inspects the merge tree without running candidate code. It remains dormant for ownership until the cutover adds `tooling/openspec/sequence.json`.
That file must contain the numeric `workflowId`, fixed numeric `offset`, allocator Git blob ID in `definition` and migration `date`.
The cutover replaces the one-time verifier with the ongoing verifier at the same path. Review its implementation separately. A successful import comparison alone cannot qualify its future behaviour.

When PR CI completes, the verifier requires one associated PR and checks its head against the CI run. For missing or ambiguous associations, including fork runs, use the manual refresh. Both routes check the live Git merge ref and both parents before and after verification.

Before merging the cutover, open the run from the exact trusted workflow on main. Require a successful verification step and a verified transition with the current PR number, base, head, synthetic merge and tree.
Reject missing results, skipped steps, stale revisions and same-named checks from other workflows. Refresh using **Run workflow** on main with the PR number.
Push verification compares the before revision with the pushed tree and is diagnostic. On initial installation there is no previous verifier.
