# Implementation and delivery tasks

## Plan context

- Change name: `one-mock-record-store`.
- Related changes: `remove-effects-plan-4` (archived).
- Artifacts: [proposal.md](proposal.md) and [design.md](design.md). Specs are skipped.
- Reuse decision: extend the mock in place.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work.

## Task map and dependencies

| Task | Type         | Outcome                                   | Prerequisites         |
| ---- | ------------ | ----------------------------------------- | --------------------- |
| 1    | Test support | One table for each kind of record         | None                  |
| 2    | Test support | The mock's files named for what they hold | Task 1 merged         |
| 3    | Archive      | Change archived                           | Every other PR merged |

## PR delivery map

All branches target `main`. This session's branch is used for each PR in turn.

| Bundle | Outcome and included work                                   | Task/checklist coverage | Why this boundary is sensible                   | Prerequisites and merge order | Subject                                                                | Verification and merge gates                     |
| ------ | ----------------------------------------------------------- | ----------------------- | ----------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| PR-A   | The plan; one store, one list code path, the tests' queries | Task 1                  | The tables and their readers can't change apart | None                          | `refactor(one-mock-record-store): keep each record in one table`       | Independent review, CI green                     |
| PR-B   | The renamed files                                           | Task 2                  | Moves only, so the diff shows nothing else      | PR-A merged                   | `refactor(one-mock-record-store): name the mock's files for InvenTree` | Independent review, CI green; fixes #1220        |
| PR-Z   | Archive the change                                          | Task 3                  | Closes the change once all work has merged      | Every other bundle merged     | `docs(one-mock-record-store): archive`                                 | No unchecked box in `tasks.md`, review, CI green |

## 1. One table for each kind of record

- PR delivery: PR-A.

- Outcome: no read, write or check in the mock names two tables for one record.

- Scope and approach: design D1 to D6 and D8.

- Prerequisites: None.

- Acceptance: every recorded reply is still matched, and no `fake_match_*`, `fake_supported` or `fake_record` table remains.

- TDD approach: the replay and the files that use the mock are the regression. The new rules in the verification strategy get tests that fail on `main`.

- Verification: design's verification strategy.

- Risks and decisions: design's risks.

- [x] 1.1 Make every table in one module, and seed and create through the same inserts.

- [x] 1.2 Move each read, write, deletion and check to the one table, and both behaviours to one list code path.

- [x] 1.3 Point the tests' queries at the one table, and check what each now sees.

- [x] 1.4 Refuse an older development mock.

- [x] 1.5 Add the new tests, and update the fixtures README and the development guide.

## 2. The mock's files named for what they hold

- PR delivery: PR-B.

- Outcome: no file of the mock is named for InvenTree 1.5.0, except the recordings made from it.

- Scope and approach: move the files and their tests, and fix the paths that name them.

- Prerequisites: PR-A merged.

- Acceptance: the diff is moves and path changes only.

- TDD approach: not applicable to moves.

- Verification: typecheck, placement and documentation checks, and the mock's own tests.

- Risks and decisions: conflicts with open PRs that edit the same files.

- [x] 2.1 Move the files and update every path.

## 3. Archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: every box is checked, and the change is in `openspec/changes/archive/`.

- Prerequisites: every other task is complete and every other PR has merged.

- Verification: strict validation, no unchecked box in the PR head's `tasks.md`. After the merge, follow `openspec/schemas/bench-intake/guides/archive.md` for cleanup.

- [x] 3.1 Reconcile `tasks.md`, record final open items in `notes.md`, archive the change and repair links.
