# Implementation and delivery tasks

## Plan context

- Change name: `speed-up-page-component-tests` (appears in every delivering branch and commit/PR subject).
- Linked items: None. Test-suite maintenance, not a Bench Intake functionality item.
- Artifacts: `proposal.md`, `design.md`, `skip_specs: true`.
- Reuse decision: existing Vitest projects, `src/test/` support, RecordsStage-style splits, and the intake rollup pattern. No new package.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                      | Outcome                                                                                                             | Prerequisites         |
| ---- | ------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------- |
| 1    | Test                      | Agents suites mount AgentsSection; Leave/Return remounts it                                                         | None                  |
| 2    | Test                      | OperatorReview and Processing page tests use the narrowest mount that still asserts the rule; oversized files split | Task 1                |
| 3    | Verification and delivery | Affected tests, lint, typecheck and file times; draft PR                                                            | Tasks 1 and 2         |
| 4    | CI                        | Component tests run in their own job; `Test / Frontend` stays the required rollup                                   | Task 3                |
| 5    | Sync and archive          | Specs synced and change archived                                                                                    | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                        | Prerequisites and merge order | Base, branch and subject                                                                                                                | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Cheaper Settings, Review and Processing page-level component tests, and a CI job for the component project                | Tasks 1–4               | One cohesive test-speed change                       | None                          | Base `main`; branch `test/speed-up-page-component-tests`; subject `test(speed-up-page-component-tests): mount page subjects`            | Affected component tests, coverage and CI path tests, `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:tests`; review; CI |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 5                  | Closes the change once all delivered work has merged | PR-A merged                   | Base `main`; branch `docs/speed-up-page-component-tests-archive`; subject `docs(speed-up-page-component-tests): sync specs and archive` | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Mount AgentsSection in the Agents suites

- PR delivery: PR-A.

- Outcome: Agents component tests mount `AgentsSection` instead of `Settings`, except cases that assert Settings wiring.

- Scope and approach: `AgentsSection.test.tsx`, `AgentsPageSave.test.tsx`, `AgentsModels.test.tsx`, `AgentsStepInstructions.test.tsx`. Leave/Return remounts `AgentsSection`. Keep `Settings.test.tsx` and `useSubsectionInView` on Settings. Split `AgentsSection.test.tsx` if it remains over budget. Shared support goes in `src/test/` when several files need it.

- Prerequisites: None.

- Acceptance: the same Agents assertions pass; Leave/Return still unmounts and remounts the Agents page; Settings tests still mount Settings.

- TDD approach: existing tests are the characterization suite. Run them before the mount change, then after. A failing assertion after the mount change is a regression to fix, not a reason to keep Settings.

- Verification: `pnpm --filter @invimport/frontend exec vitest run --project component` on the four Agents files and `Settings.test.tsx`. Record file times.

- Risks and decisions: a Leave/Return case that asserts InvenTree chrome keeps Settings for that case only.

- [x] 1.1 Confirm the four Agents suites query Agents controls, not Settings chrome, and that Leave/Return only needs the Agents page to unmount.

- [x] 1.2 Run the four Agents files and `Settings.test.tsx` as the baseline.

- [x] 1.3 Mount `AgentsSection` in those suites; remount it for Leave/Return; keep Settings tests on Settings.

- [x] 1.4 Split `AgentsSection.test.tsx` by its existing describes if the file remains over the component budget.

- [x] 1.5 Re-run the affected files and record times.

## 2. Cheapen Review and Processing page tests

- PR delivery: PR-A.

- Outcome: OperatorReview and Processing page tests mount the narrowest tree that still asserts the rule, and oversized files are split by area.

- Scope and approach: `OperatorReview.test.tsx` and Processing workspace tests. Keep `Batch` where Batch wiring is the subject. Shared Review fixtures go in `src/test/`. Processing already mounts `ProcessingWorkspace`; narrow or split only if a file is over budget.

- Prerequisites: Task 1.

- Acceptance: the same Review and Processing assertions pass; Batch cases still mount Batch when they need Batch wiring.

- TDD approach: existing tests are the characterization suite. Run them before and after the split or mount change.

- Verification: component project on the affected Review and Processing files. Record file times.

- Risks and decisions: do not move a Batch case to ManualWorkspace if it asserts Batch reads, edits or banners.

- [x] 2.1 Confirm which OperatorReview cases need `Batch` and which Processing files are over budget.

- [x] 2.2 Run the current OperatorReview and Processing workspace files as the baseline.

- [x] 2.3 Split `OperatorReview.test.tsx` by area, with shared support under `src/test/`. Narrow a Batch mount only when the case does not need Batch.

- [x] 2.4 Split or narrow a Processing file only if it remains over the component budget.

- [x] 2.5 Re-run the affected files and record times.

## 3. Verify and open the draft PR

- PR delivery: PR-A.

- Outcome: owning checks pass, `allow.json` matches remaining over-budget files, and a draft PR is open against `main`.

- Scope and approach: typecheck, frontend lint, test placement, affected component files. Remove an `allow.json` entry only when that file is under budget. PR body says Related to #671 unless every #671 file is fixed.

- Prerequisites: Tasks 1 and 2.

- Acceptance: affected tests pass; lint and typecheck pass; draft PR exists.

- TDD approach: characterization and owning checks; no new product behaviour.

- Verification: `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:tests`, affected Vitest files. Full `pnpm test:frontend` if time allows; otherwise CI.

- Risks and decisions: local times without coverage are not CI times. CI remains the budget authority.

- [x] 3.1 Run typecheck, frontend lint, test placement and the affected component files.

- [x] 3.2 Update `allow.json` only for files now under budget.

- [x] 3.3 Commit, push and open a draft PR against `main`.

## 4. Put component tests in their own CI job

- PR delivery: PR-A.

- Outcome: CI runs the component project in `Frontend component`, the other frontend projects in `Frontend other`, and `Test / Frontend` remains the required rollup of both.

- Scope and approach: `vitest-projects.cjs` accepts `--only` and `--except`. `test.yml` splits the current Frontend job. Coverage still reads the rollup result. Each child uploads its own speed and coverage artifacts. Path, coverage and budget tests follow the new commands. Guides name the two jobs.

- Prerequisites: Task 3.

- Acceptance: a frontend code change still runs typecheck once and both project subsets; a draft still skips them; the rollup fails unless both children succeeded; Coverage still sees one frontend result; local `pnpm coverage frontend` still runs every project.

- TDD approach: extend the existing coverage, budget and CI path tests to the new commands and rollup, then change the workflow and runner to match.

- Verification: `node --test tooling/tests/coverage.test.cjs tooling/tests/test-budgets.test.mjs`, `python3 .github/scripts/test_ci_paths.py`, and `node tooling/test-budgets/vitest-projects.cjs` usage for the new flags.

- Risks and decisions: the rollup must use `always()` so a failed child cannot skip a required check into a pass. Do not rename `Test / Frontend`.

- [x] 4.1 Teach `vitest-projects.cjs` to run a project subset, and cover `--only` and `--except` in the budget tests.

- [x] 4.2 Split `test.yml` into `Frontend other`, `Frontend component` and the `Frontend` rollup, with distinct speed and coverage artifacts.

- [x] 4.3 Update coverage, CI path and guide text so they follow the two jobs and the rollup result.

- [x] 4.4 Run the owning tooling and CI path tests, then commit, push and update the draft PR.

## 5. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change speed-up-page-component-tests`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 5.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 5.2 Run `pnpm openspec:overlap --change speed-up-page-component-tests`, then sync the delta specs into the main specs (`skip_specs: true` changes have none).

- [ ] 5.3 Record final open items in `notes.md`, archive the change and update any functionality index links to the archived path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-index-updates` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
