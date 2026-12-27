# Implementation and delivery tasks

## Plan context

This plan delivers [the proposal](proposal.md) by [the design](design.md), using `@vitest/coverage-v8`, Node's built-in test coverage and Coveralls. The change declares `skip_specs: true`. Its name is `add-test-coverage`, and it has no BI index entry.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it describes, in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task                                               | Type             | Prerequisites                                                                                  |
| -------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------- |
| 1. Local coverage command                          | Tooling          | None                                                                                           |
| 2. CI coverage jobs and Coveralls upload           | CI configuration | Task 1                                                                                         |
| 3. Documentation                                   | Documentation    | Tasks 1 and 2                                                                                  |
| 4. Integration and functional tier coverage        | CI configuration | Coverage measured in the test jobs, which `bi-066-test-coverage-obligations` task 11 delivered |
| 5. Sync specs and archive                          | Lifecycle        | Every other task merged                                                                        |
| 6. Coverage builds on `main` and review follow-ups | CI configuration | PR-A merged                                                                                    |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                   | Task/checklist coverage | Why this boundary is sensible                                                                                                               | Prerequisites and merge order                  | Base, branch and subject                                                                                                   | Verification and merge gates                                                                                      |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| PR-A   | `pnpm coverage` for the frontend and the Node packages' local suites; CI coverage jobs; Coveralls uploads; documentation; this plan         | Tasks 1, 2 and 3        | The command, the jobs that call it and their documentation are one reviewable unit, and its real run answers the Coveralls unknowns cheaply | None                                           | Base `main`; branch `ci/add-test-coverage`; subject `ci(add-test-coverage): measure coverage locally and in CI`            | Tooling tests, lint and format checks, local `pnpm coverage`, a review round with no blocking finding, CI green   |
| PR-A2  | A coverage build for every push to `main`; review round 4's follow-ups                                                                      | Task 6                  | Task 4.1 needs builds on `main` to read a comparison, and the follow-ups change the same files                                              | PR-A merged                                    | Base `main`; branch `ci/add-test-coverage-base`; subject `ci(add-test-coverage): measure every push to main`               | Tooling tests, CI script tests, lint, review, CI green                                                            |
| PR-B   | Coverage for the intake integration and functional tiers, and a repository variable that switches each kind of test's measurement on or off | Task 4                  | The costly, load-sensitive tiers arrive with the switch that turns them off                                                                 | PR-A2 merged; coverage in the test jobs merged | Base `main`; branch `ci/add-test-coverage-tier-switch`; subject `ci(add-test-coverage): measure the tiers behind a switch` | Tooling tests, CI script tests, one integration and one functional file run with measurement on, review, CI green |
| PR-Z   | Archive the change                                                                                                                          | Task 5                  | It closes the change once its work has merged                                                                                               | PR-A, PR-A2 and PR-B merged                    | Base `main`; branch `docs/add-test-coverage-archive`; subject `docs(add-test-coverage): sync specs and archive`            | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, review, CI green                   |

## 1. Local coverage command

- PR delivery: PR-A.

- Outcome: `pnpm coverage [suite…]` runs the chosen suites with coverage, leaves an lcov report per suite under `coverage/`, and prints one table of totals.

- Scope and approach: `tooling/test-coverage/run.cjs` and its tests; the `COVERAGE_DIR` clause in the `test` scripts of `contracts`, `media-decoder`, `test-kit` and `intake-server`; `test:coverage` and the `coverage` block in the frontend; the root `coverage` script; `.gitignore`. See the design's script and runner decisions.

- Prerequisites: None.

- Acceptance: every suite writes `coverage/<suite>/lcov.info` with paths under `src/`; no test file appears in a report; with `COVERAGE_DIR` unset every `test` script behaves as before; a failing suite does not stop the others.

- TDD approach: the runner's pure functions (arguments, lcov totals, table) get unit tests first, with totals counted by hand from fixture text. The script and config edits are verified by running them.

- Verification: `node --test tooling/tests/coverage.test.cjs`, `pnpm test:tooling`, `pnpm lint:tests`, `pnpm lint:tooling`, `pnpm lint:unused`, `pnpm coverage`.

- Risks and decisions: timing-sensitive tests may fail under coverage locally; the runner reports them and still writes the table.

- [x] 1.1 Confirm the scripts, the placement check's script parsing and the measured overheads recorded in the proposal.

- [x] 1.2 RED: write `tooling/tests/coverage.test.cjs` for argument parsing, lcov totals and the table, and see it fail without the runner.

- [x] 1.3 GREEN: write `tooling/test-coverage/run.cjs` and pass those tests.

- [x] 1.4 Add the `COVERAGE_DIR` clause to the four Node `test` scripts, the frontend's `test:coverage` script and `coverage` config, the root `coverage` script and the `coverage/` ignore entry.

- [x] 1.5 Run each package's `test` script with `COVERAGE_DIR` unset and compare with the baseline; run `pnpm coverage` for every suite and check the reports and the table.

- [x] 1.6 Run the tooling, placement, lint and unused-code checks.

## 2. CI coverage jobs and Coveralls upload

- PR delivery: PR-A.

- Outcome: a ready pull request and each push to `main` run coverage for the suites their paths select, upload each suite to Coveralls under its own flag, close the build with every flag carried forward, and show the totals on the job summary.

- Scope and approach: `.github/workflows/coverage.yml`, its call in `ci.yml`, the `tooling/test-coverage/` path in `ci_paths.py`, and the flag test. See the design's Coveralls decision.

- Prerequisites: Task 1.

- Acceptance: the jobs skip on a draft and on unselected paths; an upload failure does not fail a job; the flags uploaded equal the `carryforward` list; no existing job, gate or required check changes.

- TDD approach: the flag test is written before the workflow and fails until the workflow exists. The workflow itself is proved by its first CI run.

- Verification: `node --test tooling/tests/coverage.test.cjs`, `python3 -m unittest discover -s .github/scripts -p 'test_*.py'`, `pnpm test:tooling`, then the pull request's own CI run.

- Risks and decisions: the Coveralls unknowns in the design. Uploads fail quietly until the owner enables the repository there.

- [x] 2.1 RED: add the test that compares uploaded flags, the `carryforward` list and the runner's suites, and see it fail.

- [x] 2.2 GREEN: write `coverage.yml` and call it from `ci.yml`.

- [x] 2.3 Add `tooling/test-coverage/` to the intake path selection in `ci_paths.py`, with a case in its tests.

- [x] 2.4 Run the workflow, path-selection and tooling tests.

- [x] 2.5 Read the pull request's first coverage run: the jobs' results, summaries and artifacts, and what Coveralls shows. Record surprises in `notes.md`.

## 3. Documentation

- PR delivery: PR-A.

- Outcome: a reader of `TESTING.md` can run coverage, find the reports, and knows what the CI jobs do and what the figures leave out.

- Scope and approach: a Coverage section and a command-table row in `TESTING.md`; a line in the frontend's testing guide for its script.

- Prerequisites: Tasks 1 and 2.

- Acceptance: every command and path named in the documentation exists; the limits in the design are stated.

- TDD approach: documentation; checked by reading each claim against the code.

- Verification: `pnpm lint:markdown`, `pnpm format:check`.

- Risks and decisions: None.

- [x] 3.1 Write the Coverage section and the command rows.

- [x] 3.2 Check each documented command, path and limit against the code, and run the Markdown and format checks.

## 4. Integration and functional tier coverage

- PR delivery: PR-B.

- Outcome: the intake integration and functional tiers can report coverage, measured by the existing shards as they run, and the repository variable `TEST_COVERAGE_KINDS` says which kinds of test measure: unit, other, integration and functional. Unset, the unit, other and integration kinds measure.

- Scope and approach: reworded on 2026-12-17, after [bi-066-test-coverage-obligations](../../bi-066-test-coverage-obligations/design.md#coverage-in-the-test-jobs) task 11 moved coverage into the test jobs, and again on 2026-12-18, when the owner asked for a switch that needs no pull request. `tooling/test-coverage/kinds.cjs` reads the variable in the `Changed paths` job. The test jobs set `TEST_COVERAGE_DIR` only for a kind that is on: the existing runs, and each integration and functional shard for its own part of a new level in `tooling/test-coverage/runs.cjs`. The one `Coverage` job merges the parts, names what is off, and uploads the new flags; the `carryforward` list and its test; `TESTING.md`. Design: "A repository variable switches each kind on or off".

- Prerequisites: coverage measured in the test jobs. The Coveralls prerequisite is gone: the tiers' figures are on the `Coverage` job's summary whether or not Coveralls reports, and reading Coveralls is now 6.5.

- Acceptance: no shard is added and no test runs twice; a kind that is off measures nothing and its runs are given no report directory; each tier's level uploads under its own flag from the `Coverage` job; a shard that fails leaves its level unmeasured and nothing uploaded for it; a word in the variable that names no kind fails the `Coverage` job; the killed-child limit is documented.

- TDD approach: the tests in `tooling/tests/coverage.test.cjs` are extended for the levels, the workflow steps and the switch, and a mutation run shows they fail on a broken switch. The scripts are verified on individual files, since the full tiers run only in CI.

- Verification: `pnpm test:tooling`, the CI script tests, `pnpm lint:tests`, one integration and one functional file run with `TEST_COVERAGE_DIR` set, then CI.

- Risks and decisions: an integration test may fail or pass a deadline when measured, in a required shard; the switch turns the tier off without a pull request. The functional tier is off by default for that reason, and because it leaves out what child processes run. A change to the variable has no review and no history, so the `Coverage` job's summary names the kinds each run measured.

- [x] 4.1 Decide each tier's level and parts in the table of runs, one part for each shard, and the switch's kinds and default; record them in the design and `notes.md`.

- [x] 4.2 Extend the collector, table and workflow tests for the tier levels and the switch, and show by mutation that they fail on a broken switch.

- [x] 4.3 Read the variable in one place, set `TEST_COVERAGE_DIR` behind it in every measuring run and in the existing shards, add the levels to the table of runs and the flags to the `Coverage` job.

- [x] 4.4 Run one integration and one functional file with `TEST_COVERAGE_DIR` set, and the tooling and placement checks.

- [x] 4.5 Document the switch, the tiers' coverage and its limits.

- [x] 4.6 Read the pull request's CI run: the integration shards passed while measured, their time against an unmeasured run, and the `Coverage` job's summary names the kinds and the tiers.

## 5. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`.

- Prerequisites: every other task is complete and PR-A, PR-A2 and PR-B have merged.

- Verification: `pnpm openspec:overlap --change add-test-coverage`, strict validation, and no unchecked box left in `tasks.md`.

- [x] 5.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done. Do not check work that has not been done.

- [x] 5.2 Run `pnpm openspec:overlap --change add-test-coverage`. The change declares `skip_specs: true`, so there is nothing to sync.

- [x] 5.3 Record the final open items in `notes.md` and archive the change.

## Delivery evidence and lifecycle follow-up

Each bundle's reviewed commit, check results and merge are recorded in its PR description as they happen. There is no BI item to update.

## 6. Coverage builds on `main` and review follow-ups

- PR delivery: PR-A2.

- Outcome: every push to `main` leaves a Coveralls build that holds every suite, and review round 4's follow-ups are fixed.

- Superseded, 2026-12-17: `bi-066-test-coverage-obligations` task 11 deleted `coverage.yml` and `coverage-main.yml`. The `Coverage` job in `ci.yml` now measures pushes to `main`, for the suites their paths select. The lines below describe PR-A2 as it was delivered.

- Scope and approach: `coverage-main.yml`, which calls `coverage.yml` with both groups on every push to `main`, with no concurrency group; the `ci.yml` coverage job limited to pull requests; `continue-on-error` on the Coveralls steps; `lcovTotals` counting only complete records; the wording follow-ups in the design and the proposal; `TESTING.md`.

- Prerequisites: PR-A merged.

- Acceptance: a push to `main` that changes only Markdown still measures every suite; a pull request is measured once, by `ci.yml`; a truncated final record adds nothing to the totals.

- TDD approach: the workflow and parser tests in `tooling/tests/coverage.test.cjs` are extended with the change.

- Verification: `node --test tooling/tests/coverage.test.cjs`, `pnpm test:tooling`, the CI script tests, `pnpm lint:tooling`, `pnpm format:check`, `pnpm lint:markdown`, then the first push to `main` after the merge.

- Risks and decisions: every push to `main` now spends two coverage jobs, about six minutes each. Runs for several pushes can overlap.

- [x] 6.1 Add `coverage-main.yml`, limit the `ci.yml` coverage job to pull requests, and test both.

- [x] 6.2 Fix review round 4's follow-ups: `continue-on-error` on the Coveralls steps, complete records only in `lcovTotals`, and the two wording points.

- [x] 6.3 Update `TESTING.md` and the design.

- [x] 6.4 Read the first push to `main` after PR-A2 merged: both coverage jobs of `coverage-main.yml` ran and Coveralls shows a finished build for that commit. Reworded on 2026-12-27: that workflow has since been replaced by the `Coverage` job in `ci.yml`, so this reads the run it made at the time.

- [x] 6.5 Read the Coveralls build of a ready pull request whose base commit has a finished build: project coverage, the comparison with the base, the comment or the reason there is none, and a run that carried a flag forward. Record the result in `notes.md`. This was 4.1 until 2026-12-18. Reworded on 2026-12-27: 6.4's commit predates the `Coverage` job, so any base with a build serves, and Coveralls posts no comment until the repository is claimed there.
