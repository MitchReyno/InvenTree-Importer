# Implementation and delivery tasks

## Plan context

- Change name: `test-coverage-obligations` (appears in every delivering branch and commit/PR subject).
- Linked items: [BI-066](../../../docs/PLANNED_FUNCTIONALITY.md). [BI-067](../../../docs/PLANNED_FUNCTIONALITY.md) is the follow-up that works the debt list down.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md). The change declares `skip_specs: true`.
- Reuse decision: a checker in `tooling/test-obligations/` that reads the lcov files `pnpm coverage` writes and the placement check's list of test files and kinds. No new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                       | Outcome                                                                                                                             | Prerequisites                                     |
| ---- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 1    | Test layout                | `contracts`, `test-kit` and `media-decoder` keep their tests beside the source, with the kind in the file name                      | None                                              |
| 2    | Tooling                    | `pnpm test:obligations` reports each logic file's unit test and coverage against the floor, from a debt list, without failing a job | Task 1                                            |
| 3    | Tooling                    | The check knows the integration and functional triggers, entry points and `tested-by` links                                         | Task 2                                            |
| 4    | Tooling                    | The check reports coverage of the lines a pull request changes                                                                      | Task 3, in the same pull request                  |
| 5    | Tooling and planning rules | The core-flow register exists and is checked, and plans name the flows they touch                                                   | Task 2                                            |
| 6    | CI                         | The static part fails the lint job                                                                                                  | Tasks 3, 4 and 5 merged; active sessions told     |
| 7    | CI                         | A rollup reports the coverage part on every pull request, and becomes a required check                                              | Task 6; the evidence window; the owner's approval |
| 8    | Tooling                    | SQL, route and workflow files have a floor, and their integration tests are shown to reach them by measurement                      | Task 6; `add-test-coverage` task 4 merged         |
| 9    | Sync and archive           | The change is archived                                                                                                              | Every other PR merged                             |

## PR delivery map

| Bundle | Outcome and included work                                                                                        | Task/checklist coverage | Why this boundary is sensible                                                         | Prerequisites and merge order                        | Base, branch and subject                                                                                                                                                 | Verification and merge gates                                                                                                |
| ------ | ---------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | The three small packages' tests moved beside source; placement rules shared                                      | Task 1                  | A move with no rule change, proved by mapped case lists                               | None                                                 | Base `main`; branch `test/test-coverage-obligations-small-packages`; subject `test(test-coverage-obligations): tests beside source in the small packages (PR-A)`         | Mapped case lists equal, `pnpm test:intake`, placement and tooling checks, review, CI green                                 |
| PR-B   | The checker, the shared inventory, the first debt list, the guide's rule, reporting in CI                        | Task 2                  | The rule and its first measure land together and fail nothing                         | PR-A                                                 | Base `main`; branch `test/test-coverage-obligations-checker`; subject `test(test-coverage-obligations): report what each source file owes (PR-B)`                        | Tooling tests, mutation runs, the CI summary read on the pull request, review, CI green                                     |
| PR-C   | Triggers, entry points, `tested-by`, and the changed-lines rule                                                  | Tasks 3 and 4           | Both extend the checker's rules, and the changed-lines rule needs the trigger classes | PR-B                                                 | Base `main`; branch `test/test-coverage-obligations-triggers`; subject `test(test-coverage-obligations): integration triggers and changed lines (PR-C)`                  | Tooling tests, mutation runs, review, CI green                                                                              |
| PR-D   | The core-flow register, its check and the planning rules                                                         | Task 5                  | The register and the rule that plans use it are one outcome                           | PR-B. Independent of PR-C                            | Base `main`; branch `test/test-coverage-obligations-core-flows`; subject `test(test-coverage-obligations): register the core flows (PR-D)`                               | Tooling tests, `pnpm test:openspec`, review, CI green; the owner's edits to the flow list applied                           |
| PR-E   | The static part fails the lint job                                                                               | Task 6                  | Changes what blocks a merge, so it is alone                                           | PR-C and PR-D merged; active sessions told the date  | Base `main`; branch `ci/test-coverage-obligations-static`; subject `ci(test-coverage-obligations): fail on a missing test file (PR-E)`                                   | Workflow tests, a scratch commit shown to fail, review, CI green                                                            |
| PR-F   | The rollup job, the results file and the retry. Making the rollup required is a setting change after this merges | Task 7                  | The job must exist and report on open pull requests before it can be required         | PR-E                                                 | Base `main`; branch `ci/test-coverage-obligations-rollup`; subject `ci(test-coverage-obligations): report the coverage obligations on every pull request (PR-F)`         | Workflow tests, scratch commits, review, CI green. The setting change waits for the window and the owner                    |
| PR-G   | The floor and measured reach for SQL, route and workflow files                                                   | Task 8                  | Depends on another change's delivery                                                  | PR-E; `add-test-coverage` task 4 merged              | Base `main`; branch `test/test-coverage-obligations-integration-floor`; subject `test(test-coverage-obligations): floor data-layer files on integration coverage (PR-G)` | Tooling tests, the tier's coverage run read in CI, review, CI green                                                         |
| PR-Z   | Archive the change. Fully archived only after merge and post-merge checkout cleanup.                             | Task 9                  | Closes the change once all delivered work has merged                                  | Every other bundle merged, or task 8 moved to BI-067 | Base `main`; branch `docs/test-coverage-obligations-archive`; subject `docs(test-coverage-obligations): sync specs and archive`                                          | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Tests beside source in the small packages

- PR delivery: PR-A.

- Outcome: `contracts`, `test-kit` and `media-decoder` name a test's kind in its file name and place it by the intake server's three rules. The same cases run.

- Scope and approach: `tooling/test-placement/` (`node-projects.cjs`, `check.cjs`, `intake-kind.cjs`, `intake-rules.cjs`, the guard's file matching, the ESLint rule), the three packages' test files, `package.json` scripts, `vitest.config.ts` and coverage excludes, a `tests/placement.json` for each package that keeps tests under `tests/`, and the three `TESTING.md` files plus the root guide's placement sections. The suffix rules become shared; the intake server's behaviour does not change. `check.cjs` stops treating every file under `test-kit/src` as support. Design: "Tests beside source in the three small packages".

- Prerequisites: None.

- Acceptance: each package's case list is the same before and after under a mapping from old paths to new, with `contracts`' deep project and `test-kit`'s `owned.test.ts` in the lists. No file sits under `tests/<kind>/local/`. `owned.test.ts` still runs on the built-in runner. Fixtures, compile-only cases and support stay under `tests/`. The placement check reports a misplaced test under `test-kit/src`, and still follows the helpers there as support.

- TDD approach: the placement tooling changes are test-first. The file move is not: its characterization is the case list taken before the move.

- Verification: `node tooling/test-placement/case-list.cjs compare <before> <after> --mapping <mapping.json>` for each package; `pnpm test:intake`; `pnpm --filter @invimport/contracts test:deep` left to CI, with its case list taken by listing; `pnpm lint:tests`; `pnpm test:tooling`; `pnpm typecheck:intake`; `pnpm coverage contracts test-kit media-decoder`.

- Risks and decisions: an app image or script that copies a package's `src` now carries its tests, as the intake server's already does. Step 1.1 checks each consumer.

- [ ] 1.1 Record each package's case list on `main`, the deep and built-in cases included, and list everything that reads the three packages' test paths or copies their `src`: scripts, workflows, images, `ci_paths.py`, the speed budgets and the coverage excludes.

- [ ] 1.2 RED: extend the placement tooling's tests so the three packages are held to suffix kinds and the three placement rules, with a fixture for a test beside source in `test-kit`, and see them fail on the present layout.

- [ ] 1.3 GREEN: share the suffix rules across Node packages, move each test to its place with `git mv`, fix imports, and add the placement register entries for tests whose subject is outside `src`.

- [ ] 1.4 Update the scripts, Vitest projects and coverage excludes, write the path mapping, and compare the case lists.

- [ ] 1.5 Update the three `TESTING.md` files and the root guide, and check each stated path and command against the code.

- [ ] 1.6 Run the verification commands and record the counts in the pull request body.

## 2. The checker, the debt list and the rule

- PR delivery: PR-B.

- Outcome: `pnpm test:obligations` classes every source file, finds the unit test beside each logic file, reads coverage against the floor, and passes on `main` from a generated debt list. It reports in CI and fails no job. The guide says what a change ships.

- Scope and approach: new `tooling/test-obligations/` (the shared inventory module that the five coverage configs also read, file classes by the TypeScript parser, test-name matching, lcov reading shared with `tooling/test-coverage/run.cjs`, the debt list with its header and `--update`, the comparison commit), tests under `tooling/tests/`, a root script, a report-only step in `lint.yml`'s test-lint job and in both coverage workflows with a two-commit fetch, `ci_paths.py` selecting every coverage suite when the debt list or a register changes, [TESTING.md](../../../TESTING.md) and [AGENTS.md](../../../AGENTS.md). Design: "The source inventory", "What a source file owes", "Which coverage counts", "The debt list and the ratchet" and "The comparison commit".

- Prerequisites: Task 1.

- Acceptance: on the branch, the check passes with the generated list. Each of these makes it report a violation: a new logic file with no test; a new logic file under the floor; a deleted test that raises a listed file's uncovered count; a debt change that raises a package's uncovered total above the comparison's; a new test-owing entry with no `from`, or a `from` that names no comparison entry of that kind; a debt entry that owes nothing; an unreadable comparison commit on a pull request. These pass after `--update`: splitting a listed file that has no unit test in two with `from` set, renaming one, and deleting covered code from one. A kind in the header that the checker does not know fails. A declarations-only file owes nothing, and `frontend/src/test-setup.ts` is not in the inventory. The CI summary names the comparison commit, the suites measured and the count of entries by what they owe.

- TDD approach: RED on fixture trees for each class, the name matching and each debt rule, each refusal beside a passing control; then GREEN.

- Verification: `pnpm test:tooling`; `pnpm test:obligations`; `pnpm coverage` then `pnpm test:obligations --coverage coverage`; the mutation runs in the design's verification strategy, restoring from a copy; `pnpm lint:tooling`; the workflow tests; the Markdown checks.

- Risks and decisions: the floors (80 and 70) and whether a file's figure is steady between runs. Steps 2.2 and 2.6 decide both with measurements, and record them in `notes.md`.

- [ ] 2.1 Confirm the lcov each suite writes names source files by a path the checker can match, that the shared include makes an unloaded file appear with no line run, and that a pull request job with a two-commit fetch can read its first parent.

- [ ] 2.2 Measure the spread: run `pnpm coverage` three times and record, per suite, the files at each floor and any file whose figure differs between runs. Propose the floors, and any slack for the uncovered-count rule, from it.

- [ ] 2.3 RED: write the checker's tests for the inventory, file classes, test-name matching with the longest stem and each suffix, the floor, each debt-list rule and the comparison commit.

- [ ] 2.4 GREEN: write the shared inventory, the checker and `--update`, and generate the first debt list.

- [ ] 2.5 Add the report-only steps to the lint and coverage workflows, with their tests, and the new paths to `ci_paths.py`.

- [ ] 2.6 Run the mutation checks and the full verification commands.

- [ ] 2.7 Write "What a change ships" in the root guide, with the table of which projects each suite's figure holds, point each package guide and `AGENTS.md` at it, and check every stated command and figure against the code.

- [ ] 2.8 Read the pull request's first CI run: the comparison commit was found, rules 4 and 5 ran, both parts reported, and what each summary shows. Record surprises in `notes.md`.

- [ ] 2.9 Tell each session with an active change that the check now reports and what it will later fail on.

## 3. Integration and functional triggers

- PR delivery: PR-C.

- Outcome: the check knows which files owe an integration or functional test, and holds entry points and `tested-by` links through a register.

- Scope and approach: trigger detection in `tooling/test-obligations/` for the intake server; a register file for entry points, `tested-by` links and the query helpers the SQL trigger lists; the checker's own import walk through production source; the new kinds enrolled in the debt list's header and their first entries written; trigger files taken out of the floor; the trigger table in the root guide and the intake server's guide. Design: "Where an integration or functional test is required".

- Prerequisites: Task 2.

- Acceptance: each trigger is detected, and its control is not: a file with a type-only driver import, a file that names `query` without calling it on a client, a file that imports the workflow SDK for a type. Every `*.repository.ts` file and every file that imports an exported query helper of `src/db/` at run time is marked, `intake-server/src/capture/observations.repository.ts` among them. A `tested-by` entry is refused when the test is of the wrong kind or its import closure through `src` does not hold the file, and accepted for a repository reached only through an assembled-app test. A file with a trigger has no floor reported.

- TDD approach: RED on fixtures for each trigger and control, the import walk and each register rule; then GREEN.

- Verification: `pnpm test:tooling`; `pnpm test:obligations`; mutation runs: add a route module with no integration test, point a `tested-by` entry at a unit test; `pnpm lint:tooling`; the Markdown checks.

- Risks and decisions: the trigger can miss a file that runs SQL through a helper nobody listed, or mark one that only builds SQL text. Step 3.1 checks both directions.

- [ ] 3.1 List the files each trigger marks on `main`. Read a sample of each for false matches. For misses, list every exported function of `src/db/` and every `*.repository.ts` file and check each is marked. Record the counts and the rule chosen.

- [ ] 3.2 RED: write the trigger, import-walk, register and `tested-by` tests.

- [ ] 3.3 GREEN: add detection, the walk and the register, enrol the new kinds and write their first debt entries.

- [ ] 3.4 Write the trigger table and the "use the real seam in a unit test" list in the guides.

- [ ] 3.5 Run the mutation checks and the verification commands.

## 4. Changed lines

- PR delivery: PR-C.

- Outcome: the coverage part reports the share of a pull request's added and changed lines, in logic files that have a floor, that the counting tests run.

- Scope and approach: read the diff against the comparison commit, join it to the lcov line records, apply the 80 percent rule per pull request, and name the uncovered lines by file in the summary. Design: "Changed lines" and "The comparison commit".

- Prerequisites: Task 3, in the same pull request: the rule leaves out the files task 3 classes as having a trigger.

- Acceptance: a diff that adds ten lines of which seven run reports 70 percent and names the three. Lines in test files, declarations-only files, entry points and trigger files are left out. A rename with no edit counts no lines. A function of three or more lines moved between files, or into a deeper scope, counts none. One removed line that matches ten added lines exempts none of them. Copied code counts in full. A file the suite did not measure is reported as unmeasured, not as uncovered.

- TDD approach: RED with a hand-written diff and lcov file for each case; then GREEN.

- Verification: `pnpm test:tooling`; on the pull request, a scratch commit with an uncovered function is reported and then removed.

- Risks and decisions: lcov has no record for a line with no statement. Only lines with a record count, in both halves of the fraction.

- [ ] 4.1 RED: write the changed-lines tests, with the duplicate-line, copied-code and reindented-move controls.

- [ ] 4.2 GREEN: implement the rule and its summary.

- [ ] 4.3 Prove it on the pull request with the scratch commit, and record the output in the pull request body.

## 5. Core flows

- PR delivery: PR-D.

- Outcome: a checked register lists each core flow and the tests that prove it, every spec capability is accounted for, and plans name the flows they touch.

- Scope and approach: the register file and its check in `tooling/test-obligations/`; mapping the design's flow list, as the owner has edited it, to the existing integration, functional, feature and end-to-end tests; the `flow-test` kind enrolled with its first debt entries; a "Core flows" section in the root guide; the planning guide, apply guide, design and tasks templates and schema instructions under `openspec/schemas/bench-intake/`. Design: "Core flows" and "Flows in plans".

- Prerequisites: Task 2.

- Acceptance: the check refuses a flow test that does not exist, one of a kind that cannot prove its side, a process flow proved only by an integration test, a spec directory named by no flow and no reason, and a flow or a side that the comparison commit had and this tree does not, unless it is in `retired` with a reason and a replacement. `openspec instructions design` on a scratch change shows the flow rule, which accepts an existing flow test as evidence. The apply guide says an unplanned functional test needs no plan update.

- TDD approach: RED on fixtures for each register rule; then GREEN. The guide and template edits are verified by the instruction output and the OpenSpec checks.

- Verification: `pnpm test:tooling`; `pnpm test:obligations`; `pnpm test:openspec`; `openspec schema validate bench-intake --json`; `pnpm workflow-sync` if a skill copy changes; the Markdown checks.

- Risks and decisions: mapping tests to flows is a judgement. Each mapping is listed in the pull request body for the owner and the reviewer to read.

- [ ] 5.1 Take the flow list as it stands in the design, with the owner's edits, and map each side to existing tests by reading them. Record sides with no test.

- [ ] 5.2 RED: write the register's tests.

- [ ] 5.3 GREEN: add the register and its check, enrol `flow-test` and write its first debt entries.

- [ ] 5.4 Add the flow rule to the planning guide, apply guide, templates and schema instructions, and try it on a scratch change.

- [ ] 5.5 Write the "Core flows" section of the root guide and check it against the register.

- [ ] 5.6 Run the verification commands.

## 6. The static part fails the lint job

- PR delivery: PR-E.

- Outcome: a pull request that adds a logic file with no unit test, a trigger file with no integration or functional test, a broken register entry or a debt entry the rules refuse fails `Lint`.

- Scope and approach: the lint workflow's step stops tolerating the static part's result; the guide's "In CI" text. Design: "Report first, then required", steps 2 and 3.

- Prerequisites: Tasks 3, 4 and 5 merged. Every session with an active change told the date, at least two working days ahead.

- Acceptance: a scratch commit that adds an untested logic file fails the lint job with a message naming the file and the test to add. `main` passes.

- TDD approach: RED in the workflow tests for the failing step; then GREEN.

- Verification: the workflow tests; `pnpm test:tooling`; the scratch commit on the pull request.

- Risks and decisions: an open pull request that already adds an untested file fails when it next merges `main`. Step 6.1 lists them from the report runs, so each owner is told by name.

- [ ] 6.1 List the open pull requests whose report runs show a static violation, and tell each owning session the date and what to add.

- [ ] 6.2 RED: write the workflow test for the failing step.

- [ ] 6.3 GREEN: change the lint workflow and the guide's CI text.

- [ ] 6.4 Prove the failure with a scratch commit, then remove it.

## 7. The coverage rollup, and making it required

- PR delivery: PR-F. The change to the required checks is a repository setting, made after PR-F merges, and step 7.7 records it.

- Outcome: `Coverage / Obligations` reports on every pull request event: success when the coverage jobs were skipped, and otherwise the coverage part's result, with unmeasured suites skipped and named. It is a required check once it has proved steady and every open pull request has a result.

- Scope and approach: the coverage runner writes a results file and runs a failed or reportless suite once more; the checker applies the coverage rules only to measured suites; a rollup job in the coverage workflow; the guide's CI text; the branch protection's required checks. Design: "Report first, then required", steps 4 and 5.

- Prerequisites: Task 6. For the setting change: 20 consecutive clean coverage runs on `main` under the complete rules, every open non-draft pull request holding a rollup result, and the owner's approval.

- Acceptance: a pull request that changes no measured path, and a draft, get a successful rollup. A scratch commit that raises a listed file's uncovered count fails it. A suite whose tests fail twice under coverage is named as unmeasured at the top of the summary and does not fail the rollup, and the same holds for a suite that left no report. A missing results file fails the rollup.

- TDD approach: RED in the runner's tests for the results file and the retry, in the checker's tests for measured and unmeasured suites, and in the workflow tests for the rollup's three outcomes; then GREEN.

- Verification: `pnpm test:tooling`; the workflow tests; the scratch commits on the pull request; the required checks read back after the setting change.

- Risks and decisions: if the window is never met, the rollup stays a report. Record the cause in `notes.md` and file a known issue for each test that fails only under coverage. Leave step 7.7 unchecked and move it to BI-067 before the archive.

- [ ] 7.1 RED: write the tests for the results file, the retry, measured and unmeasured suites, and the rollup's outcomes.

- [ ] 7.2 GREEN: change the runner, the checker and the coverage workflow.

- [ ] 7.3 Prove the rollup's outcomes with scratch commits, then remove them.

- [ ] 7.4 Update the guide's CI text.

- [ ] 7.5 After the merge, count coverage runs on `main` until 20 consecutive are clean, or record why they are not. A run is clean when no suite was unmeasured and no rule reported a violation.

- [ ] 7.6 List the open non-draft pull requests with no rollup result and get each one, by a re-run or by telling its owner to merge `main`.

- [ ] 7.7 With the owner's approval, add `Coverage / Obligations` to the required checks, read the setting back, and record it in `notes.md`.

## 8. The floor for data-layer files

- PR delivery: PR-G.

- Outcome: a file with a SQL, route or workflow trigger meets the floor on the fast suite's and the integration tier's coverage together, and the integration tier alone runs at least one of its lines. Present gaps are on the debt list. `tested-by` links for those triggers are gone.

- Scope and approach: read the integration tier's lcov where `add-test-coverage` produces it; keep each tier's line hits apart and also sum them per file; extend the floor, rule 2 and the changed-lines rule to these files where that coverage runs; enrol `data-floor` and `integration-reach` and write their first entries. Design: "Where an integration or functional test is required".

- Prerequisites: Task 6. `add-test-coverage` task 4 merged, with the tier's lcov available to a job.

- Acceptance: a trigger file run only by integration tests meets both rules. A file the unit tests cover fully and the integration tier never runs meets the floor and fails the reach rule. A file run by neither is on the debt list or fails. The check says which tiers each figure came from.

- TDD approach: RED with two hand-written lcov files for one source file, the unit-covered and integration-uncovered control among them; then GREEN.

- Verification: `pnpm test:tooling`; the tier's coverage run read in CI on the pull request.

- Risks and decisions: where the tier's coverage runs decides where these rules can be checked: every pull request, or pushes to `main` only. If it is `main` only, a violation is reported there and logged as a known issue, and it does not block a pull request. If the prerequisite has not merged when every other bundle has, move this task to BI-067 and record it in `notes.md` before the archive.

- [ ] 8.1 Read how the integration tier's coverage is produced and where, and decide where the rules are checked.

- [ ] 8.2 RED: write the combined-coverage and reach tests.

- [ ] 8.3 GREEN: read both tiers, extend the rules, and regenerate the debt list.

- [ ] 8.4 Update the guides and read the first CI run.

## 9. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged, or task 8 and step 7.7 have moved to BI-067 as their tasks say.

- Verification: `pnpm openspec:overlap --change test-coverage-obligations`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 9.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 9.2 Run `pnpm openspec:overlap --change test-coverage-obligations`. The change declares `skip_specs: true`, so there is nothing to sync.

- [ ] 9.3 Record final open items in `notes.md`, archive the change and update any functionality index links to the archived path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-index-updates` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
