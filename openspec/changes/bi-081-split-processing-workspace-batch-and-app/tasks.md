# Implementation and delivery tasks

## Plan context

- Change name: `bi-081-split-processing-workspace-batch-and-app` (appears in every delivering branch and commit/PR subject).
- Related changes: `bi-028-push-agent-activity-live` (its remaining frontend bundles change the same files; whichever lands second takes the other in), `bi-040-save-agent-settings-together`, `load-inventory-details-on-demand`, `speed-up-page-component-tests`, `bi-011-remove-unused-legacy-code` (its PR-E has merged).
- Artifacts: [proposal](proposal.md), [design](design.md); `skip_specs: true` (behaviour-preserving refactor).
- Reuse decision: plain functions and hooks over contiguous hook runs only (design); no new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                            | Prerequisites         |
| ---- | ---------------- | ------------------------------------------------------------------ | --------------------- |
| 1    | Refactor         | ProcessingWorkspace's plain decisions in `workspace-rules.ts`      | None                  |
| 2    | Refactor         | Batch's stores hook, retry hook and route decisions moved          | None                  |
| 3    | Refactor         | App's bootstrap and feature-client hooks; one update-required rule | None                  |
| 4    | Sync and archive | Change archived                                                    | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                        | Prerequisites and merge order | Base, branch and subject                                                                                                                                                                                                           | Verification and merge gates                                                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | ProcessingWorkspace                                                                                                       | Task 1                  | One page and its six suites                          | None                          | Base `main`; branch `refactor/bi-081-split-processing-workspace-batch-and-app-processing`; subject `refactor(bi-081-split-processing-workspace-batch-and-app): move the Processing workspace's decisions into plain functions`     | Typecheck, frontend lint, the reaching suites (all of `pnpm test:frontend` in CI), build, `pnpm test:obligations`, request-target check, no-change screenshot diff; review; green CI |
| PR-B   | Batch                                                                                                                     | Task 2                  | One page; independent of PR-A                        | Any order with PR-A           | Base `main`; branch `refactor/bi-081-split-processing-workspace-batch-and-app-batch`; subject `refactor(bi-081-split-processing-workspace-batch-and-app): move the batch page's stores and route decisions out`                    | As PR-A                                                                                                                                                                              |
| PR-C   | App and `updateRequired()`                                                                                                | Task 3                  | The shell, reviewed with the lifecycle rules         | Any order                     | Base `main`; branch `refactor/bi-081-split-processing-workspace-batch-and-app-shell`; subject `refactor(bi-081-split-processing-workspace-batch-and-app): move the app shell's bootstrap lifecycle and feature clients into hooks` | As PR-A, plus `pnpm docs:check`                                                                                                                                                      |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 4                  | Closes the change once all delivered work has merged | Every other bundle merged     | Base `main`; branch `docs/bi-081-split-processing-workspace-batch-and-app-archive`; subject `docs(bi-081-split-processing-workspace-batch-and-app): sync specs and archive`                                                        | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                                          |

## 1. ProcessingWorkspace

- PR delivery: PR-A.

- Outcome: `processing/workspace-rules.ts` holds the functions the design's ProcessingWorkspace table names; the component calls them where it called the inner functions. No hook moves.

- Scope and approach: move module-level functions unchanged; turn each inner decision into a function taking the values it reads, as the derivation lists them. JSX-returning helpers, `sessionRecovery` and DOM helpers stay.

- Prerequisites: none.

- Acceptance: the ProcessingWorkspace suites pass unchanged; `workspace-rules.test.ts` covers each function; the screenshot diff shows no change on the pages it can capture (#1782).

- TDD approach: write `workspace-rules.test.ts` against the extracted functions with hand-written expected values; show one case discriminates by flipping a condition, then restore it from a backup.

- Verification: `pnpm typecheck`, `pnpm lint:frontend`, the reaching suites (all of `pnpm test:frontend` in CI), `pnpm build`, `pnpm test:obligations`, `pnpm --filter @invimport/frontend check:request-targets`, the screenshot diff.

- Risks and decisions: none beyond the design's.

- [x] 1.1 Derive the moved code's boundaries, free variables, values used afterwards, imports, dependency lists and reaching tests with the tools in the design's "Derived, not planned"; record them in `notes.md`, compare them with the invariants, and record any departure. Stop and return to design on any stop condition there.

- [x] 1.2 Write `workspace-rules.test.ts`; move the functions.

- [x] 1.3 Run the verification list's local checks and put the results on the PR, where CI runs the rest.

## 2. Batch

- PR delivery: PR-B.

- Outcome: `useBatchStores` replaces the run of four store memos; `useSavedValuesRetry` lives in its own file; `manualStage` and `stageRoute` live in `stage-route.ts`.

- Scope and approach: verbatim moves; the hook is called where the run was.

- Prerequisites: none.

- Acceptance: the Batch tests in the design pass unchanged; the new tests pass; the screenshot diff shows no change on the pages it can capture (#1782).

- TDD approach: write the new tests against the moved code first with hand-written expected values.

- Verification: as task 1.

- Risks and decisions: none beyond the design's.

- [x] 2.1 Derive the moved code's boundaries, free variables, values used afterwards, imports, dependency lists and reaching tests with the tools in the design's "Derived, not planned"; record them in `notes.md`, compare them with the invariants, and record any departure. Stop and return to design on any stop condition there.

- [x] 2.2 Write the tests; move the code.

- [x] 2.3 Run the verification list's local checks and put the results on the PR, where CI runs the rest.

## 3. App

- PR delivery: PR-C.

- Outcome: `useBootstrapLifecycle` replaces the run from `refetchBootstrapRef` to `bootstrap` and `useFeatureClients` the run from `scope` to `apiClients`, each called there. `writeGate.updateRequired()` exposes the existing rule; the render-time and live-read sites use the design's two forms.

- Scope and approach: verbatim moves with the derived inputs as arguments, keeping the design's invariants: `prepared` inside the hook, both refetch options and `HistoryChanged` propagation. Update `frontend/src/lifecycle/README.md` and `frontend/ARCHITECTURE.md` where they name moved code. The change clears [#1193](https://github.com/MitchReyno/InvenTree-Importer/issues/1193).

- Prerequisites: none.

- Acceptance:
  - Every existing case in the thirteen `App.*.feature` suites, `ProcessingShell.feature` and `write-gate.dom.test.ts` passes unchanged. The restore-handoff and write-gate suites gain the cases the design describes.
  - The new hook tests and the latch regression the design describes pass.
  - The screenshot diff shows no change on the pages it can capture (#1782).

- TDD approach: on today's code first, write the `blocked()` characterization case and the latch regression; both pass before and after the move. Then add the `requiresUpdate` predicate and `updateRequired()`, with their agreement cases.

- Verification: as task 1, plus `pnpm docs:check`.

- Risks and decisions: re-trace the run's inputs and outputs first; if anything now sits inside the run that is not part of the lifecycle, split the hook there or stop and record why.

- [x] 3.1 Derive the moved code's boundaries, free variables, values used afterwards, imports, dependency lists and reaching tests with the tools in the design's "Derived, not planned"; record them in `notes.md`, compare them with the invariants, and record any departure. Stop and return to design on any stop condition there.

- [x] 3.2 Write the `blocked()` case and the latch regression on today's code; add the `requiresUpdate` predicate and `updateRequired()`, with their agreement cases.

- [x] 3.3 Move both runs into their hooks with their tests.

- [x] 3.4 Update the docs named in the scope; run the verification list's local checks and put the results on the PR, where CI runs the rest.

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
