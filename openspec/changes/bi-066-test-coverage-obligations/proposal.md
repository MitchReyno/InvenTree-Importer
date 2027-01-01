# Change proposal

## Problem and intended outcome

The testing guides say where a test goes and how it is named. They do not say which tests a change must ship. An agent adding a source file can leave it with no test, and nothing reports it. Coverage is measured, but nothing acts on the figures.

The outcome sought, as the owner asked on 2026-12-17:

- Each source file with logic has a unit test file beside it.
- A file that works with the data layer, or does one of a listed set of other things, also has an integration test.
- Each core flow has functional test coverage, and the flows are a named list.
- Coverage is measured at each level and used to check that files are covered.
- Agents get clear direction: one section of the guide says what a change ships, and a check holds it.
- An OpenSpec plan names the core flows its change touches and the functional tests it will add. Implementation may add functional tests the plan did not name.

The owner's decisions on 2026-12-17:

- Existing gaps are held by a ratchet, not fixed in this change. A follow-up may bring existing files up.
- `contracts`, `test-kit` and `media-decoder` move their tests beside the source.
- The first core-flow list is drafted from the main specs, for the owner to edit.

## Change identity and linked items

- Canonical change name: `bi-066-test-coverage-obligations` (used in the directory, all delivering branches and every commit/PR subject).
- Linked BI items: [BI-066](.openspec.yaml). The follow-up that brings existing files up is [BI-067](../bi-067-cover-existing-source-files/), which this change does not deliver.

## Current behavior and evidence

Observed on `main` at `955537fd7`, 2026-12-17. File counts are of tracked `.ts` and `.tsx` files; a test is a file ending `.test.ts` or `.test.tsx`, and a source file is any other file under `src` that is not a `.d.ts` file.

**Guides.** [TESTING.md](../../../TESTING.md) defines the kinds of test, gives a five-question list for choosing one, and describes the placement checks, speed budgets, test kit and coverage command. Each TypeScript package has its own `TESTING.md`. None states an obligation: no rule says a source file needs a test.

**Checks.** `pnpm lint:tests` (`tooling/test-placement/check.cjs`) and a runtime guard hold placement and naming. They act on test files that exist. Nothing looks from a source file to its tests.

**Source files and tests beside them.** Counted by file name: a test counts for a source file when it has the same stem and sits in the same directory.

| Package         | Source files under `src` | Unit test beside | Integration test beside | Functional test beside | Tests under `src` | Tests under `tests/` |
| --------------- | ------------------------ | ---------------- | ----------------------- | ---------------------- | ----------------- | -------------------- |
| `intake-server` | 655                      | 66               | 13                      | 17                     | 299               | 94                   |
| `frontend`      | 622                      | 231              | 0                       | 0                      | 297               | 0                    |
| `contracts`     | 70                       | 0                | 0                       | 0                      | 0                 | 50                   |
| `media-decoder` | 13                       | 0                | 0                       | 0                      | 0                 | 8                    |
| `test-kit`      | 9                        | 0                | 0                       | 0                      | 0                 | 9                    |

The count understates what is tested. A test named for a behaviour (`sessions.service.supported.test.ts`), or one that covers several modules from their shared directory, does not match by stem. The coverage figures below are the better measure of what runs.

**Coverage.** `pnpm coverage` (`tooling/test-coverage/run.cjs`, delivered by [add-test-coverage](../archive/2026-12-27-add-test-coverage/)) writes one lcov file per suite: the frontend, `contracts`, `test-kit`, `media-decoder` and the intake server's unit and policy tests.

- There is no threshold, and the two coverage jobs are not required checks. That change lists both as non-goals.
- The intake server's integration and functional tiers are not measured. That change's task 4 owns measuring them and is not done.
- The intake server's coverage config has no `include`, so a source file no test loads is left out of the report instead of counting as uncovered (`intake-server/vitest.config.ts`). The frontend's config counts every source file.
- Code a test runs only in a child process is not counted ([#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962)).
- A coverage run is 30 to 50 percent slower, and time-sensitive tests can fail under it. The coverage jobs pass when a test fails only under coverage.

**Measured coverage.** One `pnpm coverage` run in a worktree at `12ecba720`, 2026-12-17, on a machine with other work running. Every suite's tests passed. "Both floors" counts the files at or above 80 percent of lines and 70 percent of branches.

| Suite                            | Files in the report | Lines | Branches | Files at both floors | Files with no line run |
| -------------------------------- | ------------------- | ----- | -------- | -------------------- | ---------------------- |
| `frontend`                       | 597                 | 90.6% | 87.4%    | 528                  | 13                     |
| `contracts`                      | 70                  | 89.1% | 84.3%    | 54                   | 1                      |
| `test-kit`                       | 9                   | 90.0% | 81.3%    | 8                    | 0                      |
| `media-decoder`                  | 12                  | 94.4% | 85.9%    | 11                   | 0                      |
| `intake-server`, unit and policy | 494                 | 34.5% | 32.0%    | 111                  | 188                    |

The intake server's figure is low because its unit and policy tests are the only tier measured. Much of its source is SQL and route code, which its 123 integration files and 118 functional files run and this report does not see. A unit floor on that code would ask for unit tests that fake the database, which is the wrong test for it.

**Seams in the intake server's source.** Counted with `git grep` over `intake-server/src`, leaving out test files:

| What the file does                               | Files |
| ------------------------------------------------ | ----- |
| Calls `.query(`                                  | 108   |
| Imports the query builder at run time            | 79    |
| Opens or names a transaction                     | 12    |
| Imports the durable workflow SDK                 | 10    |
| Is a route module (`routes.ts` or `*-routes.ts`) | 13    |
| Imports `node:child_process`                     | 11    |
| Imports `node:net`                               | 13    |

Most imports of the PostgreSQL driver are type-only (372 files against 9 with a run-time import), so an import alone does not mark a data-layer file.

**Core flows.** No list exists. The 40 main specs hold 571 requirements and 1,564 scenarios between them, and nothing maps a flow to the tests that prove it. The functional tests that exist: 118 files in the intake server, nine feature test files in the frontend (eight `App.*.feature.test.tsx` and `ProcessingShell.feature.test.tsx`), and five end-to-end journeys under `e2e/journeys/`.

**Planning.** The design template has a "Verification strategy" section that maps outcomes to kinds of check. Neither it nor the [planning guide](../../schemas/bench-intake/guides/planning.md) asks a plan to name flows or functional tests.

## Scope and non-goals

In scope:

- A written rule for what a change ships: a unit test per source file with logic, an integration or functional test where a listed trigger applies, and a flow test per core flow.
- A check, `pnpm test:obligations`, that holds the rule for the five TypeScript packages and reports in CI.
- A gap list of the files that lack a required test today, so the check passes on `main` from the first day and fails when a new gap is added. An entry follows its code through a rename or a pure split, and nothing else joins.
- Coverage measured by level, and a rule that the lines a pull request writes are run by unit-level tests.
- A report of the existing files that are under-covered at each level, for the follow-up to work from.
- A register of core flows, first drafted from the main specs, with the tests that cover each.
- Planning rules: a plan names the flows it touches and the flow tests that prove the change.
- Moving the tests of `contracts`, `test-kit` and `media-decoder` beside their source, with the kind in the file name as the intake server has it.
- A required check for the test-file rules. The written-lines rule fails the `Coverage` job, which is advisory and not a required check.

Non-goals:

- Writing the missing tests for existing files. BI-067 owns that, working from the gap list and the under-covered report.
- Holding old code's coverage where it is. A deleted or weakened test is left to review and to the Coveralls report, as the design's risks explain.
- Measuring the integration and functional tiers. `add-test-coverage` task 4 owns that. This change uses the figures when they exist.
- Line coverage as the measure of functional tests. The flow register is the measure.
- The Python backend, which is to be decommissioned.
- Source under `tooling/`, `e2e/` and each package's `scripts/`. They keep their present tests.
- Retrofitting plans that are already active. Their delivery PRs meet the check like any other pull request.
- Judging whether a test asserts anything useful. Coverage shows that a line ran. Review, and the guide's rule that a regression test is shown to fail, stay the guard on that.

## Reuse and dependency assessment

| Option and relevant version                                                    | Goal fit and strengths                                                                                                                                                                                                         | Limitations, risks and total adoption cost                                                                                                                                                                                                                                            | Primary evidence and date checked                                                                                                                    | Unknowns / proof of fit                                                                                                  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Vitest 5.0.5 `coverage.thresholds` with `perFile` and `autoUpdate`             | Already installed; fails the run when a file is under a figure; `autoUpdate` raises the configured figures as coverage rises                                                                                                   | One figure per glob, written in each package's config: a per-file ratchet over about 1,300 files means that many config entries in five files. It knows nothing of test files, triggers or flows. It fails the test command itself, so a slow coverage run would fail tests           | Type declarations in the installed package name `thresholds`, `perFile` and `autoUpdate`, read 2026-12-17; behaviour not run here                    | How `autoUpdate` rewrites a config that builds its thresholds from a file                                                |
| Coveralls status checks                                                        | Already receives every suite; can set a status on a pull request for a drop in coverage                                                                                                                                        | An outside service would decide the coverage result, using carried-forward figures for a suite that did not run. Its status and comment on a pull request are still unread here: `add-test-coverage` task 4.1 owns reading them. It holds no rule about test files, triggers or flows | [add-test-coverage notes](../archive/2026-12-27-add-test-coverage/notes.md), read 2026-12-17; Coveralls' own documentation not re-read for this plan | What its status can be set to fail on                                                                                    |
| `diff-cover` (Python)                                                          | Reads lcov and a Git diff and reports coverage of changed lines                                                                                                                                                                | A Python dependency for a TypeScript check, added to a backend that is being decommissioned; covers only the changed-lines part                                                                                                                                                       | [Repository](https://github.com/Bachmann1234/diff_cover), not installed or run here                                                                  | –                                                                                                                        |
| A checker in `tooling/`, reading the lcov files `pnpm coverage` already writes | One place holds every rule: test file beside source, triggers, the gap list, written lines, flows. `tooling/test-coverage/run.cjs` already parses lcov, and `tooling/test-placement/` already lists test files and their kinds | Custom code to own and test, about the size of the placement check                                                                                                                                                                                                                    | `tooling/test-coverage/run.cjs`, `tooling/test-placement/check.cjs`, read 2026-12-17                                                                 | None for the static rules; the changed-lines rule and the comparison commit are proved on pull requests in tasks 2 and 4 |

Recommended: the checker in `tooling/`. The rules are about files, names, a gap list and a diff, which no coverage tool holds, and the coverage part is a join of the diff with lcov files the repository already produces. Vitest's thresholds are rejected because they judge a whole file's figure, which fails a file for old code a pull request did not write, and because they fail the test run itself. Coveralls is where a drop in old code's coverage shows. It reports on a pull request only once the repository is claimed there and the base commit has a build. `diff-cover` is rejected because the written-lines rule is a small addition to a checker that already reads lcov and the diff.

No new dependency is added.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. The change declares `skip_specs: true`: it adds test tooling, guides and planning rules, moves test files, and changes no product behavior.

## Impact and dependencies

- New `tooling/test-obligations/` with its tests under `tooling/tests/`, a root `test:obligations` script, and a gap list and registers it reads.
- The five packages' coverage configs read their include and exclude from one shared module, which the checker also reads. In the four Node packages an unloaded source file then counts as uncovered.
- `lint.yml` gains a job that runs on every pull request. The test jobs measure coverage as they run, by level, and one `Coverage` job gathers their reports and holds the written-lines rule; the separate coverage workflows go ([design](design.md#coverage-in-the-test-jobs), added after task 2 merged at the owner's request). The test that holds Coveralls' flags equal to the measured levels changes with it. `ci_paths.py` learns the new paths.
- `tooling/test-placement/` learns suffix kinds for `contracts`, `test-kit` and `media-decoder`. About 67 test files move, with their import paths.
- [TESTING.md](../../../TESTING.md), each package's `TESTING.md` and [AGENTS.md](../../../AGENTS.md) gain the rule.
- `openspec/schemas/bench-intake/`: the planning and apply guides, the design and tasks templates and the schema's instructions gain the flow rule.
- Every open pull request meets the check once it is required. Sessions with active changes are told when the report-only stage starts.
- Prerequisite for one task only: `add-test-coverage` task 4, for the integration level. Task 2 changes that change's runner and flag test, and tells its session first.
- Task 6 adds a required check, which changes the repository's branch protection and needs the owner's approval at that step.

## Open decisions and assumptions

- Assumption: the written-lines rule asks for 80 percent, with up to two uncovered lines allowed in a change of fewer than ten. The under-covered report uses 80 percent of lines and 70 percent of branches.
- Assumption: a file that runs SQL, is a route module or defines workflow steps is left out of the written-lines rule, because the integration level is not measured yet. It is held by its test files, and task 9 reports its figures.
- Assumption: the check reports first. The static job becomes required after the active sessions are told.
- Assumption: the drafted flow list in the design stands until the owner edits it. Task 5 builds the register from whatever the list then says.
- Settled, 2026-12-18: the integration tier is measured. `add-test-coverage` task 4 merged in #1035, so task 9 is delivered here.
- Settled, 2026-12-30: the `Coverage` job does not become a required check. The owner decided that coverage is advisory, so the task that would have qualified and required it is removed. A passed test job that left no report still fails the job.
