# Implementation and delivery tasks

## Plan context

- Change name: `bi-066-test-coverage-obligations` (appears in every delivering branch and commit/PR subject).
- Linked items: [BI-066](.openspec.yaml). [BI-067](../bi-067-cover-existing-source-files/) is the follow-up that works the gaps down.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md). The change declares `skip_specs: true`.
- Reuse decision: a checker in `tooling/test-obligations/` that reads the lcov files `pnpm coverage` writes and the placement tooling's list of test files and kinds. No new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                       | Outcome                                                                                                                                    | Prerequisites                                                    |
| ---- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| 1    | Test layout                | `contracts`, `test-kit` and `media-decoder` keep their tests beside the source, with the kind in the file name                             | None                                                             |
| 2    | Tooling                    | `pnpm test:obligations` reports which logic files lack a unit test, from a gap list, and coverage is measured by level. Nothing fails      | Task 1                                                           |
| 3    | Tooling                    | The check knows the integration and functional triggers, entry points and `tested-by` links                                                | Task 2                                                           |
| 4    | Tooling                    | The check reports, in the one Coverage job over all measured suites, whether the lines a pull request writes are covered at the unit level | Task 3, in the same pull request; task 11                        |
| 5    | Tooling and planning rules | The core-flow register exists and is checked, and plans name the flows they touch                                                          | Task 2                                                           |
| 6    | CI                         | `Lint / Test obligations` fails on a violation and is required                                                                             | Tasks 3 and 5 merged; active sessions told; the owner's approval |
| 7    | CI                         | The Coverage job fails on a written-lines violation, and says which levels it could not judge                                              | Task 4 merged                                                    |
| 8    | CI                         | The Coverage job is qualified on pull requests and made required                                                                           | Task 7 merged; the qualification; the owner's approval           |
| 9    | Tooling                    | The integration level is measured for SQL, route and workflow files, as a report                                                           | Task 7; `add-test-coverage` task 4 merged                        |
| 10   | Sync and archive           | The change is archived                                                                                                                     | Every other PR merged                                            |
| 11   | CI                         | The test jobs measure coverage as they run, and one Coverage job gathers it. No job runs the tests a second time                           | Task 2                                                           |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                          | Prerequisites and merge order                                           | Base, branch and subject                                                                                                                                                                 | Verification and merge gates                                                                                                                                             |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | The three small packages' tests moved beside source; placement rules shared                                                               | Task 1                  | A move with no rule change, proved by mapped case lists                                | None                                                                    | Base `main`; branch `test/bi-066-test-coverage-obligations-small-packages`; subject `test(bi-066-test-coverage-obligations): tests beside source in the small packages (PR-A)`           | Mapped case lists equal, `pnpm test:intake`, placement and tooling checks, review, CI green                                                                              |
| PR-B   | The checker's static rules for unit tests, the shared inventory, the first gap list, coverage by level, the guide's rule, a reporting job | Task 2                  | The rule and its first report land together and fail nothing                           | PR-A                                                                    | Base `main`; branch `test/bi-066-test-coverage-obligations-checker`; subject `test(bi-066-test-coverage-obligations): report which source files lack a test (PR-B)`                      | Tooling tests, mutation runs, the job's summary read on the pull request, review, CI green                                                                               |
| PR-C   | Triggers, entry points, `tested-by`, and the written-lines rule                                                                           | Tasks 3 and 4           | Both extend the checker, and the written-lines rule needs the trigger classes          | PR-I                                                                    | Base `main`; branch `test/bi-066-test-coverage-obligations-triggers`; subject `test(bi-066-test-coverage-obligations): integration triggers and written lines (PR-C)`                    | Tooling tests, mutation runs, review, CI green                                                                                                                           |
| PR-D   | The core-flow register, its check and the planning rules                                                                                  | Task 5                  | The register and the rule that plans use it are one outcome                            | PR-B. Independent of PR-C                                               | Base `main`; branch `test/bi-066-test-coverage-obligations-core-flows`; subject `test(bi-066-test-coverage-obligations): register the core flows (PR-D)`                                 | Tooling tests, `pnpm test:openspec`, review, CI green; the owner's edits to the flow list applied                                                                        |
| PR-E   | The static job fails on a violation                                                                                                       | Task 6                  | Changes what blocks a merge, so it is alone                                            | PR-C and PR-D merged; active sessions told the date                     | Base `main`; branch `ci/bi-066-test-coverage-obligations-static`; subject `ci(bi-066-test-coverage-obligations): fail on a missing test file (PR-E)`                                     | Workflow tests, a scratch commit shown to fail, a spec-only run, review, CI green. The job is added to the required checks before this merges, with the owner's approval |
| PR-F   | The Coverage job's failing result and its notes on unmeasured levels                                                                      | Task 7                  | The job must exist and report on pull requests before it can be qualified              | PR-C                                                                    | Base `main`; branch `ci/bi-066-test-coverage-obligations-rollup`; subject `ci(bi-066-test-coverage-obligations): report written-line coverage on every pull request (PR-F)`              | Workflow tests, scratch commits, review, CI green                                                                                                                        |
| PR-G   | The qualification record and the guide's statement that the rollup is required                                                            | Task 8                  | The evidence is gathered after PR-F merges, so it cannot be in PR-F                    | PR-F merged and qualified                                               | Base `main`; branch `ci/bi-066-test-coverage-obligations-require-rollup`; subject `ci(bi-066-test-coverage-obligations): require the coverage rollup (PR-G)`                             | The qualification listed in the pull request body, review, CI green. The rollup is added to the required checks before this merges, with the owner's approval            |
| PR-H   | The integration level and the two reports for data-layer files                                                                            | Task 9                  | Depends on another change's delivery                                                   | PR-F; `add-test-coverage` task 4 merged                                 | Base `main`; branch `test/bi-066-test-coverage-obligations-integration-level`; subject `test(bi-066-test-coverage-obligations): report data-layer files on the integration level (PR-H)` | Tooling tests, the tier's coverage run read in CI, review, CI green                                                                                                      |
| PR-I   | Coverage measured in the test jobs, one Coverage job, the two coverage workflows removed, gates and budgets measured again                | Task 11                 | The owner's requirement for how coverage is collected, which tasks 4, 7 and 9 build on | PR-B                                                                    | Base `main`; branch `ci/bi-066-test-coverage-obligations-coverage-in-test-jobs`; subject `ci(bi-066-test-coverage-obligations): measure coverage in the test jobs (PR-I)`                | Tooling and workflow tests, `pnpm coverage` figures unchanged, review, CI green with coverage on, the Coverage job's summary read                                        |
| PR-Z   | Archive the change. Fully archived only after merge and post-merge checkout cleanup.                                                      | Task 10                 | Closes the change once all delivered work has merged                                   | Every other bundle merged, or tasks 8 and 9 moved to BI-067 as they say | Base `main`; branch `docs/bi-066-test-coverage-obligations-archive`; subject `docs(bi-066-test-coverage-obligations): sync specs and archive`                                            | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                              |

## 1. Tests beside source in the small packages

- PR delivery: PR-A.

- Outcome: `contracts`, `test-kit` and `media-decoder` name a test's kind in its file name and place it by the intake server's three rules. The same cases run.

- Scope and approach: `tooling/test-placement/` (`node-projects.cjs`, `check.cjs`, `intake-kind.cjs`, `intake-rules.cjs`, `case-list.cjs`'s comparison, the guard's file matching, the ESLint rule), the three packages' test files, `package.json` scripts, `vitest.config.ts` and coverage excludes, a `tests/placement.json` for each package that keeps tests under `tests/`, and the three `TESTING.md` files plus the root guide's placement sections. The suffix rules become shared; the intake server's behaviour does not change. `check.cjs` stops treating every file under `test-kit/src` as support. Design: "Tests beside source in the three small packages".

- Prerequisites: None.

- Acceptance: `case-list.cjs compare` takes a map from old test paths to new and compares cases under it; today it keys every row by file path, so a moved file reads as one case missing and one extra. With the map, a case dropped in the move, and a case that now appears twice, are still reported. Each package's case list is the same before and after under that map, with `contracts`' deep project and `test-kit`'s `owned.test.ts` in the lists. No file sits under `tests/<kind>/local/`. `owned.test.ts` still runs on the built-in runner. Each test is placed by the subject its cases assert on, and the pull request body lists each test with its subject. Fixtures, compile-only cases and support stay under `tests/`. The placement check reports a misplaced test under `test-kit/src`, and still follows the helpers there as support.

- TDD approach: the placement tooling changes, the comparator's path map among them, are test-first. The file move is not: its characterization is the case list taken before the move.

- Verification: `node tooling/test-placement/case-list.cjs compare <before> <after>` with the new path map for each package; `pnpm test:intake`; `pnpm --filter @invimport/contracts test:deep` left to CI, with its case list taken by listing; `pnpm lint:tests`; `pnpm test:tooling`; `pnpm typecheck:intake`; `pnpm coverage contracts test-kit media-decoder`.

- Risks and decisions: an app image or script that copies a package's `src` now carries its tests, as the intake server's already does. Step 1.1 checks each consumer.

- [x] 1.1 Record each package's case list on `main`, the deep and built-in cases included, and list everything that reads the three packages' test paths or copies their `src`: scripts, workflows, images, `ci_paths.py`, the speed budgets and the coverage excludes.

- [x] 1.2 RED: extend the placement tooling's tests so the three packages are held to suffix kinds and the three placement rules, with a fixture for a test beside source in `test-kit`, and see them fail on the present layout. Add comparator tests for a path map: a moved file compares equal, and a dropped case and a duplicated case under the map are reported.

- [x] 1.3 GREEN: share the suffix rules across Node packages, read each test for its subject, move it to its place with `git mv`, fix imports, and add the placement register entries for tests whose subject is outside `src`.

- [x] 1.4 Update the scripts, Vitest projects and coverage excludes, write the path map, and compare the case lists.

- [x] 1.5 Update the three `TESTING.md` files and the root guide, and check each stated path and command against the code.

- [x] 1.6 Run the verification commands and record the counts in the pull request body.

## 2. The checker, the gap list and coverage by level

- PR delivery: PR-B.

- Outcome: `pnpm test:obligations` classes every source file, finds the unit test beside each logic file and checks it reaches the file, and passes on `main` from a generated gap list. Coverage is written per suite and level, and the checker prints the report of under-covered files. A new job reports and fails nothing. The guide says what a change ships.

- Scope and approach: new `tooling/test-obligations/` (the shared inventory module that the five coverage configs also read, file classes by the TypeScript parser, test-name matching with the kind taken from the placement tooling, the import walk, the gap list with its header and `--update`, the comparison commit, the moved-lines detection that rule 3 uses, the report of under-covered files), tests under `tooling/tests/`, a root script, `tooling/test-coverage/run.cjs` running each suite's projects by level with the flag test updated, a new job `Lint / Test obligations` in `lint.yml` that is selected on every pull request and reports only, `ci_paths.py`, [TESTING.md](../../../TESTING.md) and [AGENTS.md](../../../AGENTS.md). Design: "The source inventory", "Which files owe a unit test", "Coverage by level", "The gap list" and "The comparison commit".

- Prerequisites: Task 1.

- Acceptance: on the branch, the check passes with the generated list. Each of these makes it report a violation: a new logic file with no test; a test beside a file that does not import it; a stale entry; a hand-added entry for a new file that holds no moved code; a new file beside an untouched listed one, claiming its kind; a split that also adds a function; a policy audit as the only test beside a logic file; a beside test that imports only types; a kind the checker does not know; an unreadable comparison commit on a pull request. On a push to `main` the same rules run against the pushed commit's first parent. These pass after `--update`: a renamed listed file, and a listed file split in two where every line of the new file moved out of it, other than imports and re-exports of names. A split whose new file adds `export default` of a new expression is reported. A file shaped like `contracts/src/capture-stock.ts` is declarations. `frontend/src/test-setup.ts` is not in the inventory. The intake server's `log.contract.test.ts` counts as a unit test. With the inventory as it is today, each suite's Coveralls totals are the same before and after the level split. The shared inventory then changes the four Node packages' totals once, and the pull request body gives the totals on each side of that step. The job runs on a pull request that changes only a spec, and on a draft.

- TDD approach: RED on fixture trees for each class, the name matching, the reach rule and each gap-list rule, each refusal beside a passing control; then GREEN.

- Verification: `pnpm test:tooling`; `pnpm test:obligations`; `pnpm coverage` then `pnpm test:obligations --coverage coverage` for the report; the mutation runs in the design's verification strategy, restoring from a copy; `pnpm lint:tooling`; the workflow tests; the Markdown checks.

- Risks and decisions: the level split changes how the coverage runner and the flag test work, which `add-test-coverage` delivered and still has a task open on. Step 2.1 tells that change's session before the split is written.

- [x] 2.1 Confirm the lcov each suite writes names source files by a path the checker can match, that the shared include makes an unloaded file appear with no line run, that a pull request job with a two-commit fetch can read its first parent, and that Coveralls accepts one upload per suite and level. Tell the session that owns `add-test-coverage`.

- [x] 2.2 Measure each suite's coverage run by level three times and record the time it adds and any file whose figure differs between runs.

- [x] 2.3 RED: write the checker's tests for the inventory, file classes, test-name matching, reach, each gap-list rule and the comparison commit.

- [x] 2.4 GREEN: write the shared inventory, the checker and `--update`, and generate the first gap list.

- [x] 2.5 Split the coverage runner by level with the inventory unchanged, update the flag test and the coverage workflows, and compare each suite's totals with the totals before the split.

- [x] 2.6 Point the five coverage configs at the shared inventory, record the totals before and after, and add the report of under-covered files.

- [x] 2.7 Add the reporting job to `lint.yml` with its tests, and the new paths to `ci_paths.py`.

- [x] 2.8 Run the mutation checks and the full verification commands.

- [x] 2.9 Write "What a change ships" in the root guide, with the table of levels, point each package guide and `AGENTS.md` at it, and check every stated command and figure against the code.

- [x] 2.10 Read the pull request's first CI run: the comparison commit was found, rule 3 ran, and what the summaries show. Record surprises in `notes.md`.

- [x] 2.11 Tell each session with an active change that the check now reports and what it will later fail on.

## 3. Integration and functional triggers

- PR delivery: PR-C.

- Outcome: the check knows which files owe an integration or functional test, and holds entry points and `tested-by` links through a register.

- Scope and approach: trigger detection in `tooling/test-obligations/`; a register file for entry points, `tested-by` links, the query helpers the SQL trigger lists and `contracts`' transport files; reach by import through generated files and reach by starting a file; the new kinds enrolled in the gap list's header with their first entries; the trigger table in the root guide and the intake server's guide. Design: "Where an integration or functional test is required".

- Prerequisites: Task 2.

- Acceptance: each trigger is detected, and its control is not: a file with a type-only driver import, a file that names `query` without calling it on a client, a file that imports the workflow SDK for a type. Every `*.repository.ts` file and every file that imports an exported query helper of `src/db/` at run time is marked, `intake-server/src/capture/observations.repository.ts` among them. An entry point that imports the workflow SDK owes only its named test. A `tested-by` entry is refused when the test is of the wrong kind or does not reach the file, accepted for a repository reached only through an assembled-app test, accepted for `session-worker-main.ts` from the functional test that starts it by path, and accepted for `contracts/src/client-runtime.ts` from a loopback test that imports the generated client. A pull request that writes ten lines in a file listed for `integration-test` is reported until the entry is gone, and one that writes nine is not.

- TDD approach: RED on fixtures for each trigger and control, both kinds of reach and each register rule; then GREEN.

- Verification: `pnpm test:tooling`; `pnpm test:obligations`; mutation runs: add a route module with no integration test, point a `tested-by` entry at a unit test, add a ten-line query to a listed repository; `pnpm lint:tooling`; the Markdown checks.

- Risks and decisions: the trigger can miss a file that runs SQL through a helper nobody listed, or mark one that only builds SQL text. Step 3.1 checks both directions.

- [x] 3.1 List the files each trigger marks on `main`. Read a sample of each for false matches. For misses, list every exported function of `src/db/` and every `*.repository.ts` file and check each is marked. Record the counts and the rule chosen.

- [x] 3.2 RED: write the trigger, reach, register and `tested-by` tests.

- [x] 3.3 GREEN: add detection, both kinds of reach and the register, enrol the new kinds and write their first gap entries.

- [x] 3.4 Write the trigger table and the "use the real seam in a unit test" list in the guides.

- [x] 3.5 Run the mutation checks and the verification commands.

## 4. Written lines

- PR delivery: PR-C.

- Outcome: the coverage part reports the share of the lines a pull request writes that its package's unit level runs, over the pull request and over each new file.

- Scope and approach: task 11's Coverage job already gathers each level's lcov file. In that job the checker reads the diff against the comparison commit, drops moved runs, joins the rest to the unit level's lcov line records, applies the 80 percent rule once over the pull request and once per new file, and names the uncovered lines by file in the summary. The job's checkout gains the history the comparison needs. The rule is applied only to a measured unit level, and the job does not fail on a violation in this task. Design: "Written lines are covered" and "Coverage in the test jobs".

- Prerequisites: Task 3, in the same pull request: the rule leaves out the files task 3 marks with a SQL, route or workflow trigger, and entry points. Task 11 merged.

- Acceptance: a diff that writes ten lines of which seven run reports 70 percent and names the three. A pull request with 7 of 10 written lines covered in the frontend and 10 of 10 in the intake server passes at 17 of 20. A new file under 80 percent is reported even when the pull request as a whole passes. A new helper run only by a feature test is reported. A pull request that writes six measured lines with two uncovered passes. Lines in test files, in SQL, route and workflow trigger files and in entry points are left out; lines in a file whose only trigger is starting a process, and in `contracts`' transport files, count. A file with a SQL, route or workflow trigger is left out whatever else it does. A rename with no edit counts no lines. A function of three or more lines moved between files, or into a deeper scope, counts none. One removed line that matches ten added lines exempts none of them. Copied code counts in full. A suite that was not measured is named and left out.

- TDD approach: RED with a hand-written diff and lcov files for each case; then GREEN.

- Verification: `pnpm test:tooling`; on the pull request, a scratch commit with an uncovered function is reported and then removed.

- Risks and decisions: lcov has no record for a line with no statement. Only lines with a record count, in both halves of the fraction.

- [x] 4.1 RED: write the written-lines tests, with the duplicate-line, copied-code, reindented-move, new-file, two-package and other-level controls, and the workflow test for the checker's step in the Coverage job.

- [x] 4.2 GREEN: implement the rule and add the checker's step and its summary to the Coverage job.

- [x] 4.3 Prove it on the pull request with the scratch commit, and record the output in the pull request body.

## 5. Core flows

- PR delivery: PR-D.

- Outcome: a checked register lists each core flow and the tests that prove it, every spec capability is accounted for, and plans name the flows they touch.

- Scope and approach: the register file and its check in `tooling/test-obligations/`; mapping the design's flow list, as the owner has edited it, to the existing integration, functional, feature and end-to-end tests; the flow sides with no test written to the gap list once; a "Core flows" section in the root guide; the planning guide, apply guide, design and tasks templates and schema instructions under `openspec/schemas/bench-intake/`. Design: "Core flows" and "Flows in plans".

- Prerequisites: Task 2.

- Acceptance: the check refuses a flow test that does not exist, one of a kind that cannot prove its side, a process flow proved only by an integration test, a spec directory named by no flow and no reason, a flow or a side that the comparison commit had and this tree does not unless it is in `retiredFlows` with a reason and a replacement, and a flow side added to the gap list after this task. A pull request that only adds a directory under `openspec/specs/` is reported by the static job until the register names it, and fails it once task 6 makes the job binding. `openspec instructions design` on a scratch change shows the flow rule, which accepts an existing flow test as evidence. The apply guide says an unplanned functional test needs no plan update.

- TDD approach: RED on fixtures for each register rule; then GREEN. The guide and template edits are verified by the instruction output and the OpenSpec checks.

- Verification: `pnpm test:tooling`; `pnpm test:obligations`; `pnpm test:openspec`; `openspec schema validate bench-intake --json`; `pnpm workflow-sync` if a skill copy changes; the Markdown checks.

- Risks and decisions: mapping tests to flows is a judgement. Each mapping is listed in the pull request body for the owner and the reviewer to read.

- [x] 5.1 Take the flow list as it stands in the design, with the owner's edits, and map each side to existing tests by reading them. Record sides with no test.

- [x] 5.2 RED: write the register's tests.

- [x] 5.3 GREEN: add the register and its check, and write the flow sides with no test to the gap list.

- [x] 5.4 Add the flow rule to the planning guide, apply guide, templates and schema instructions, and try it on a scratch change.

- [x] 5.5 Write the "Core flows" section of the root guide and check it against the register.

- [x] 5.6 Run the verification commands.

## 6. The static job fails and is required

- PR delivery: PR-E.

- Outcome: a pull request that adds a logic file with no unit test, a trigger file with no integration or functional test, a broken register entry, an unaccounted spec or a gap entry the rules refuse fails `Lint / Test obligations`, and the job is a required check.

- Scope and approach: the job stops tolerating the checker's result; the guide's "In CI" text; the required checks. Design: "Report first, then binding", steps 2 and 3.

- Prerequisites: Tasks 3 and 5 merged. The full rule set run against every open pull request, drafts included, merged with `main` as it stands, and every session with an active change told the date at least two working days ahead and what its pull requests would fail on. The owner's approval for the required-checks change.

- Acceptance: a scratch commit that adds an untested logic file fails the job with a message naming the file and the test to add. A spec-only pull request and a draft both run it. `main` passes. For every open pull request, drafts included, the pull request body lists the result of `pnpm test:obligations` on its head merged with `main`, taken no more than a day before the job is required; a run already on the pull request is not used for this.

- TDD approach: RED in the workflow tests for the failing step; then GREEN.

- Verification: the workflow tests; `pnpm test:tooling`; the scratch commit on the pull request; the required checks read back.

- Risks and decisions: the required checks do not ask for an up-to-date branch, so a pull request can merge on a result from before a rule existed. Steps 6.1 and 6.5 find those ahead of time; if one lands, the job fails on that merge's push to `main`, where it compares with the commit's first parent, and the fix is the missing test or a revert. A later push to `main` can cancel that run before it reports; the design's risks record this.

- [x] 6.1 For each open pull request, drafts included, merge its head with `main` in a scratch worktree and run `pnpm test:obligations`. List those with a violation, check each violation is a true one, and tell each owning session the date and what to add.

- [x] 6.2 RED: write the workflow test for the failing step.

- [x] 6.3 GREEN: change the job and the guide's CI text.

- [x] 6.4 Prove the failure with a scratch commit, then remove it.

- [ ] 6.5 Repeat 6.1 on the day. Check that every open pull request that can merge has a completed result of the job on its current head, and get one where a run was skipped or cancelled. Then, with the owner's approval and in one sitting, add `Lint / Test obligations` to the required checks, merge this pull request, read the setting back, and record it in `notes.md`. For any pull request whose head moved in between, run 6.1 again and check again for a completed result on the new head.

## 7. The Coverage job fails on a violation

- PR delivery: PR-F.

- Outcome: the Coverage job fails only when the checker ran and reported a written-lines violation, or when a test job that succeeded left no report. It is not required.

- Scope and approach: the checker's exit code fails the job on a violation; the summary opens with a note when a unit level was not measured, naming it and why (its job failed, was cancelled or was not selected); the guide's CI text. No results file, retry or attempt deadline: the test job's result is the measurement's. Design: "Report first, then binding", step 4.

- Prerequisites: Task 4 merged.

- Acceptance: a pull request that changes no measured path, and a draft, skip the job, which the required checks count as passed. A scratch commit with an uncovered function fails it. A scratch commit that fails a unit test leaves that suite's unit level unmeasured: the job passes with a note at the top of the summary when no measured level shows a violation. With the frontend unmeasured and a violation in the intake server's written lines, the job fails on the intake server and names the frontend as unmeasured. The test jobs' own results still show their failures.

- TDD approach: RED in the checker's tests for measured and unmeasured levels, in the collector's tests for the note, and in the workflow tests for the job's outcomes; then GREEN.

- Verification: `pnpm test:tooling`; the workflow tests; on the pull request, a scratch commit for the failing case and one that fails a unit test, both removed afterwards.

- Risks and decisions: whether a succeeded test job with no report keeps failing the job is decided in task 8, before it is required.

- [x] 7.1 RED: write the tests for measured and unmeasured levels, the note, and each outcome of the job.

- [x] 7.2 GREEN: change the checker, the collector and the Coverage job.

- [x] 7.3 Prove the failing case and an unmeasured case with scratch commits, then remove them.

- [x] 7.4 Update the guide's CI text.

## 8. Qualify the Coverage job and make it required

- PR delivery: PR-G.

- Outcome: the rollup is a required check, with the evidence that it only fails on true violations recorded.

- Scope and approach: read the rollup's runs on pull requests since PR-F merged; get a fresh run on each open pull request; change the required checks; state it in the guide. Design: "Report first, then binding", step 5.

- Prerequisites: Task 7 merged. Since then, at least 20 rollup runs, from at least five pull requests, in which the rule was applied to a measured suite. The owner's approval.

- Acceptance: the pull request body lists the runs read, each reported violation and why it is a true one. Skipped and unmeasured runs are not in the count. Every open pull request that is not a draft holds a rollup run made after PR-F merged, on its current head; any exception is accepted by the owner and listed by number. Each failing one has been told what to add. Drafts are listed with a note that marking one ready reruns CI under the current rules. The rollup is in the required checks, read back.

- TDD approach: not test-first; this task gathers evidence and changes a setting. Its verification is the listed evidence.

- Verification: the qualification list; the required checks read back; the Markdown checks.

- Risks and decisions: if a reported violation was false, fix its cause in a pull request of its own and start the count again. If qualification is not met by the time every other bundle has merged, file a known issue for the cause, move this task to BI-067 and record it in `notes.md` before the archive.

- [ ] 8.1 List the rollup's runs on pull requests since PR-F merged in which a suite was measured, and read each reported violation.

- [ ] 8.2 List the open pull requests with each one's latest rollup run. Ask the owning session of each non-draft one with no run since PR-F on its current head to merge `main`, tell the owners of failing ones what to add, and wait until none is missing or the owner accepts it by number.

- [ ] 8.3 Update the guide's CI text to say the rollup is required.

- [ ] 8.4 With the owner's approval, decide whether a succeeded test job with no report still fails the job, then add `Coverage` to the required checks before this pull request merges, read the setting back, and record it in `notes.md`.

## 9. The integration level for data-layer files

- PR delivery: PR-H.

- Outcome: the checker reads the intake server's integration level and reports, for each SQL, route and workflow file, the written-lines figure on the unit and integration levels together and whether the integration level alone runs any of its lines. Both are reports.

- Scope and approach: read the integration tier's lcov where `add-test-coverage` task 4 produces it, as parts of one more level in `tooling/test-coverage/runs.cjs` that the shards write and the Coverage job merges; keep each level's line hits apart; add the two reports to the Coverage job's summary; update the guides. Design: "Where an integration or functional test is required".

- Prerequisites: Task 7. `add-test-coverage` task 4 merged, with the tier's lcov available to a job.

- Acceptance: a trigger file run only by integration tests is reported as covered and reached. A file the unit level covers fully and the integration level never runs is reported as covered and not reached. The report says which levels each figure came from. Nothing fails on it.

- TDD approach: RED with hand-written lcov files for the two levels, the unit-covered and integration-unreached control among them; then GREEN.

- Verification: `pnpm test:tooling`; the tier's coverage run read in CI on the pull request.

- Risks and decisions: making these reports bind is BI-067's, after the same qualification the rollup had. If the prerequisite has not merged when every other bundle has, move this task to BI-067 and record it in `notes.md` before the archive.

- [ ] 9.1 Read how the integration tier's coverage is produced and where.

- [ ] 9.2 RED: write the level and reach tests.

- [ ] 9.3 GREEN: read the level and add the two reports.

- [ ] 9.4 Update the guides and read the first CI run.

## 10. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged, or tasks 8 and 9 have moved to BI-067 as they say.

- Verification: `pnpm openspec:overlap --change bi-066-test-coverage-obligations`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 10.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 10.2 Run `pnpm openspec:overlap --change bi-066-test-coverage-obligations`. The change declares `skip_specs: true`, so there is nothing to sync.

- [ ] 10.3 Record final open items in `notes.md`, archive the change and repair active links to the archive.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## 11. Coverage in the test jobs

- PR delivery: PR-I.

- Outcome: the standard test jobs measure coverage as they run. One `Coverage` job gathers what they measured, prints the table and uploads to Coveralls. No job runs the tests a second time, and `coverage.yml` and `coverage-main.yml` are gone.

- Scope and approach: the `TEST_COVERAGE_DIR` switch in every Vitest config; `test:other` in the three small packages and a `test:unit` that is the unit level exactly; the frontend's CI runner making one run for each project; `tooling/test-coverage/` split into the settings, the table of runs, the lcov merge, the collector and the local command; the four measuring jobs and the Coverage job; gates and budgets measured again; the fix for [#994](https://github.com/MitchReyno/InvenTree-Importer/issues/994); the guides. Design: "Coverage in the test jobs".

- Prerequisites: Task 2. Added after it merged, at the owner's request, and delivered before task 4, whose job it replaces.

- Acceptance: with the variable unset, every test script runs as before and writes nothing. Each measured run holds one level's projects and no others. The packages job runs every file once. The Coverage job runs no test. It passes and marks the level when a test job failed. It fails when a test job that succeeded left no report, when a selected job has no result, and when a job said not to have run left a report. Every measured level uploads under its own flag; a level whose tests failed, or that was not run, uploads nothing. A failed coverage upload does not fail a test job. `Intake Tests / Unit` passes with coverage on.

- TDD approach: RED in `tooling/tests/coverage.test.cjs` for the merge, the collector, the table against the package scripts and against the workflow steps, and the Coverage job's wiring; then GREEN. The fix for #994 is shown by making the clock run fast in the six affected cases, which fails exactly those six.

- Verification: `pnpm test:tooling`, the workflow tests, `node tooling/test-placement/node-collection.cjs`, `pnpm coverage` for every suite with figures compared against task 2's, then the pull request's CI: the four measuring jobs, the Coverage job's summary and the Coveralls build.

- Risks and decisions: the required test jobs get slower by what coverage costs; record the measured figures in `notes.md` and set gates at twice the measurement. A push to `main` that selects neither suite group, or whose run is cancelled, makes no Coveralls build (design, "Risks and open decisions").

- [x] 11.1 Add the switch and the shared settings, and make each small package's scripts one level to a run.

- [x] 11.2 Split the coverage tooling into the table of runs, the merge, the collector and the local command, and make the frontend's CI runner run each project on its own.

- [x] 11.3 Measure in the four test jobs, add the Coverage job, and delete the two coverage workflows, with the tests that hold them to the table.

- [x] 11.4 Fix the six raw-output cases that fail when finalization is slow (#994).

- [x] 11.5 Update the guides, this plan and `add-test-coverage`'s task 4.

- [x] 11.6 Read the first CI run with coverage on, set the elapsed gates from it, and record the figures in `notes.md`. The feature tests' budget was set from a second run; the unit and component file budgets were read and kept. The notes say why.

- [x] 11.7 Read the Coverage job's summary and the Coveralls build on the pull request, and on `main` after the merge.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
