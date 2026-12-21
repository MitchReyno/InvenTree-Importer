# Implementation and delivery tasks

## Plan context

- Change name: `bi-081-split-processing-workspace-batch-and-app` (appears in every delivering branch and commit/PR subject).
- Related changes: `bi-028-push-agent-activity-live` (its frontend bundles land first), `bi-040-save-agent-settings-together`, `load-inventory-details-on-demand`, `speed-up-page-component-tests`, `bi-011-remove-unused-legacy-code` (old-link redirect kept).
- Artifacts: [proposal](proposal.md), [design](design.md); `skip_specs: true` (behaviour-preserving refactor).
- Reuse decision: components, hooks and plain functions in the existing patterns; no new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                      | Prerequisites                         |
| ---- | ---------------- | ------------------------------------------------------------ | ------------------------------------- |
| 1    | Refactor         | ProcessingWorkspace split                                    | BI-028 PR-B3 to PR-B5 and PR-C merged |
| 2    | Refactor         | Batch split                                                  | BI-028 PR-B3 to PR-B5 and PR-C merged |
| 3    | Refactor         | App split and one update-required rule                       | BI-028 PR-B3 to PR-B5 and PR-C merged |
| 4    | Sync and archive | Change archived                                              | Every other PR merged                 |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                              | Prerequisites and merge order       | Base, branch and subject                                                                                                                                          | Verification and merge gates                                                                                                              |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | ProcessingWorkspace                                                                                                       | Task 1                  | One page and its six suites                               | Task 1's prerequisites              | Base `main`; branch `refactor/bi-081-split-processing-workspace-batch-and-app-processing`; subject `refactor(bi-081-split-processing-workspace-batch-and-app): split the Processing workspace` | Typecheck, frontend lint, `pnpm test:frontend`, build, `pnpm test:obligations`, request-target check, no-change screenshot diff; review; green CI |
| PR-B   | Batch                                                                                                                     | Task 2                  | One page; independent of PR-A                             | Task 2's prerequisites; any order with PR-A | Base `main`; branch `refactor/bi-081-split-processing-workspace-batch-and-app-batch`; subject `refactor(bi-081-split-processing-workspace-batch-and-app): split the batch page`           | As PR-A                                                                                                                                   |
| PR-C   | App and the write gate's `updateRequired()`                                                                               | Task 3                  | The shell, reviewed with the lifecycle rules              | Task 3's prerequisites; any order   | Base `main`; branch `refactor/bi-081-split-processing-workspace-batch-and-app-shell`; subject `refactor(bi-081-split-processing-workspace-batch-and-app): split the app shell`           | As PR-A, plus `pnpm docs:check`                                                                                                           |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 4                  | Closes the change once all delivered work has merged      | Every other bundle merged           | Base `main`; branch `docs/bi-081-split-processing-workspace-batch-and-app-archive`; subject `docs(bi-081-split-processing-workspace-batch-and-app): sync specs and archive`             | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge              |

## 1. ProcessingWorkspace

- PR delivery: PR-A.

- Outcome: `processing/workspace-rules.ts`, `processing/useSessionDrawer.ts` and `processing/useAnswerFocus.ts` as the design's table; the workspace keeps reads, commands and the render, with any panel component the design allows.

- Scope and approach: decisions take explicit inputs; hooks are called where their first state was; Effects keep their dependencies. List in `notes.md` any Effect the guidelines would move to a handler, unchanged here.

- Prerequisites: BI-028 PR-B3 to PR-B5 and PR-C merged.

- Acceptance: the ProcessingWorkspace suites and `ProcessingShell.feature.test.tsx` pass unchanged; the screenshot diff shows no change.

- TDD approach: characterization. Write `workspace-rules.test.ts` against today's decisions (extracted with explicit inputs first, a pure move), then the hook tests; show one rule test discriminates by flipping one branch, restoring from a backup.

- Verification: `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`, `pnpm test:obligations`, `pnpm --filter @invimport/frontend check:request-targets`, the screenshot diff against the base commit.

- Risks and decisions: none beyond the design's.

- [ ] 1.1 Confirm BI-028's bundles have merged; re-read the component and update the design's line ranges if they moved.

- [ ] 1.2 Record the screenshot baseline on the base commit.

- [ ] 1.3 Extract the decisions with their unit test.

- [ ] 1.4 Extract the drawer and focus hooks with their tests.

- [ ] 1.5 Run every check in the verification list and put the results on the PR.

## 2. Batch

- PR delivery: PR-B.

- Outcome: `useBatchStores`, `useSavedBatch` and `useLegacySubjectRedirect` as the design's table; `Batch.tsx` keeps the operator read, edits and the render.

- Scope and approach: as task 1's.

- Prerequisites: BI-028 PR-B3 to PR-B5 and PR-C merged.

- Acceptance: the Batch tests and `App.capture-review.feature.test.tsx` pass unchanged; no screenshot change; `Batch.tsx`'s unit-test gap filled.

- TDD approach: hook tests written first against the moved state's current behaviour.

- Verification: as task 1.

- Risks and decisions: none beyond the design's.

- [ ] 2.1 Record the screenshot baseline and write the hook tests.

- [ ] 2.2 Move the stores, saved-values lifecycle and redirect into their hooks.

- [ ] 2.3 Run every check in the verification list and put the results on the PR.

## 3. App

- PR delivery: PR-C.

- Outcome: `useBootstrapRead`, `useRestoredHandoff` and `useFeatureClients`; `writeGate.updateRequired()` and one derived `updateRequired` value replace the seven comparisons; `App.tsx` keeps the shell. Update `frontend/ARCHITECTURE.md`, `frontend/src/lifecycle/README.md` and `docs/tech-debt.md` where they name moved code.

- Scope and approach: as the design's App section; `TODO(#455)` moves with the adoption.

- Prerequisites: BI-028 PR-B3 to PR-B5 and PR-C merged.

- Acceptance: the nine `App.*.feature.test.tsx` suites and `write-gate.dom.test.ts` pass; the new `updateRequired()` case passes; no screenshot change; `App.tsx`'s unit-test gap filled.

- TDD approach: write the `updateRequired()` case (RED until the method exists), then the hook tests against today's behaviour.

- Verification: as task 1, plus `pnpm docs:check`.

- Risks and decisions: bootstrap and restore timing; review compares the order of reads with today's using the restore-handoff and restore-boundary suites.

- [ ] 3.1 Add `updateRequired()` with its test and replace the comparisons.

- [ ] 3.2 Extract the bootstrap read and restored handoff with their tests.

- [ ] 3.3 Extract the feature clients with their test.

- [ ] 3.4 Update the docs named in the outcome; run every check in the verification list and put the results on the PR.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. It declares `skip_specs: true`, so there are no delta specs to sync. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-081-split-processing-workspace-batch-and-app`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 4.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 4.2 Run `pnpm openspec:overlap --change bi-081-split-processing-workspace-batch-and-app` (`skip_specs: true`: no delta specs to sync).

- [ ] 4.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
