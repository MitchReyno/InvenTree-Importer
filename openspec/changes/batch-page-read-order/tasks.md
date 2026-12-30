# Implementation and delivery tasks

## Plan context

- Change name: `batch-page-read-order`.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the [spec delta](specs/live-updates/spec.md).
- Reuse decision: one pure function over revisions the page already has. No new package.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                           | Prerequisites |
| ---- | ---------------- | ------------------------------------------------- | ------------- |
| 1    | Behavior         | The page settles on the newest batch in any order | None          |
| 2    | Sync and archive | Change archived                                   | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work    | Task coverage | Why this boundary is sensible        | Prerequisites and merge order | Base, branch and subject                                                                                   | Verification and merge gates   |
| ------ | ---------------------------- | ------------- | ------------------------------------ | ----------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------ |
| PR-A   | The rule, its readers, tests | 1             | One rule; its parts don't work alone | None                          | `main`, `fix/batch-page-read-order`, `fix(batch-page-read-order): show the newest batch in any read order` | Exact-head review and green CI |
| PR-Z   | Spec sync and archive        | 2             | Follows delivery                     | PR-A                          | `main`, `docs/batch-page-read-order-archive`, `docs(batch-page-read-order): archive`                       | OpenSpec and docs checks       |

## 1. Settle on the newest batch

**Verification:** `pnpm --filter @invimport/frontend exec vitest run src/components/batches src/capture`, frontend typecheck and lint.

- [x] 1.1 Write a test for each issue that fails on the current code (RED).
- [x] 1.2 Add `batchStanding` and its unit tests, and have `Batch.tsx` follow, show and announce by it (GREEN).
- [x] 1.3 Follow on Processing without a remount, and have `ReadingEdit` follow new readings while untouched.
- [x] 1.4 Track unanswered commands, and never put an older batch over a newer one.
- [x] 1.5 Give Capture the retired lots, marked.
- [x] 1.6 Add the seeded sequence test and its `CI_COUNTS` row.
- [x] 1.7 Update the fresh-read, architecture and testing guides.
- [x] 1.8 Remount Processing only for the operator's discard, and give each thing the remount cleared its own reset.
- [x] 1.9 Never show an older batch again, retry every failed read in one place, and announce only what is held back.
- [ ] 1.10 Independent review of the exact head finds nothing new, CI is green, and the PR is merged.

## 2. Sync and archive

- [ ] 2.1 Sync the delta spec, archive the change and follow `openspec/schemas/bench-intake/guides/archive.md`.
