# Implementation and delivery tasks

## Plan context

- Change name: `remove-effects-plan-4`.
- Related changes: `bi-011-remove-unused-legacy-code` (archived), `bi-005-purchase-order-support` (active, overlapping deltas).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the delta specs under `specs/`.
- Reuse decision: none needed; the migration follows `0130_drop_earlier_plans.sql`.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work.

## Task map and dependencies

| Task | Type             | Outcome                                          | Prerequisites         |
| ---- | ---------------- | ------------------------------------------------ | --------------------- |
| 1    | Removal          | One effects plan version in code, types and data | None                  |
| 2    | Test support     | One InvenTree behaviour in the mock              | Task 1 merged         |
| 3    | Sync and archive | Specs synced and change archived                 | Every other PR merged |

## PR delivery map

All branches target `main`. This session's branch is used for each PR in turn.

| Bundle | Outcome and included work                                                                       | Task/checklist coverage | Why this boundary is sensible                                       | Prerequisites and merge order | Subject                                                                 | Verification and merge gates                                                       |
| ------ | ----------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| PR-A   | The plan; `/4` removed from production, contracts, frontend and database; tests moved to `/5`   | Task 1                  | The code, its types, its data and its tests can't change separately | None                          | `refactor(remove-effects-plan-4): apply one effects plan version`       | Independent review, CI green                                                       |
| PR-B   | The mock's `inventree-1.5.0` behaviour removed, and its test file pointed at the one that stays | Task 2                  | Test support only                                                   | PR-A merged                   | `test(remove-effects-plan-4): keep one InvenTree behaviour in the mock` | Independent review, CI green; fixes #1756 and #1357                                |
| PR-Z   | Sync delta specs into main specs and archive the change                                         | Task 3                  | Closes the change once all delivered work has merged                | Every other bundle merged     | `docs(remove-effects-plan-4): sync specs and archive`                   | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green |

## 1. One effects plan version

- PR delivery: PR-A.

- Outcome: nothing in production names `/4`, and every rule that ran on it is proved on `/5`.

- Scope and approach: design D1 to D6.

- Prerequisites: None.

- Acceptance: the delta specs' scenarios, and `/5`'s bytes unchanged.

- TDD approach: behaviour doesn't change, so the moved tests are the regression. The pinned digests were measured on `main` first. The migration test is written against the migration.

- Verification: design's verification strategy.

- Risks and decisions: design's risks.

- [x] 1.1 Pin `/5`'s plan and manifest bytes as `main` makes them.

- [x] 1.2 Remove `/4` and every branch on the plan's version from `intake-server`.

- [x] 1.3 Add the migration and its test.

- [x] 1.4 Remove the two capabilities from the contracts and raise the client level; remove the frontend's wording for older rounds.

- [x] 1.5 Let the `/5` mock hold a reply; move the tests to `/5` and remove the boundary cases no longer reachable.

- [x] 1.6 Update the guides and READMEs that describe two versions.

## 2. One InvenTree behaviour in the mock

- PR delivery: PR-B.

- Outcome: the mock answers as one InvenTree, and its files say which.

- Scope and approach: delete the `inventree-1.5.0` behaviour, the branches that ask for it and the request handlers only it or an unused mode reached. A case in its test file that covers shared code, and that the `/5` file doesn't already prove, runs on the behaviour that stays.

- Prerequisites: PR-A merged.

- Acceptance: `FakeBehaviour` has `owned-fake` and one InvenTree behaviour, and each case removed is named in the PR with the one that covers it.

- TDD approach: coverage of the shared fixture files is compared before and after.

- Verification: the mock's own test files, and the executor files that use it.

- Risks and decisions: None.

- [x] 2.1 List the 1.5.0 file's cases against the `/5` file's.

- [x] 2.2 Remove the behaviour, run what isn't covered on the one that stays, and remove the rest.

- [x] 2.3 Update the fixtures README.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into main specs, every box is checked, and the change is in `openspec/changes/archive/`.

- Prerequisites: every other task is complete and every other PR has merged.

- Verification: `pnpm openspec:overlap --change remove-effects-plan-4`, strict validation, no unchecked box in the PR head's `tasks.md`.

- [x] 3.1 Reconcile `tasks.md` so every box outside this task is checked.

- [x] 3.2 Run `pnpm openspec:overlap --change remove-effects-plan-4`, then sync the delta specs into the main specs.

- [x] 3.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.
