# Implementation and delivery tasks

## Plan context

- Change name: `test-coverage-obligations` (appears in every delivering branch and commit/PR subject).
- Linked items: [BI-066](../../../docs/PLANNED_FUNCTIONALITY.md). [BI-067](../../../docs/PLANNED_FUNCTIONALITY.md) is the follow-up that works the debt list down.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md). The change declares `skip_specs: true`.
- Reuse decision: a checker in `tooling/test-obligations/` that reads the lcov files `pnpm coverage` writes and reuses the placement check's file listing and import following. No new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                       | Outcome                                                                                                                             | Prerequisites                             |
| ---- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| 1    | Test layout                | `contracts`, `test-kit` and `media-decoder` keep their tests beside the source, with the kind in the file name                      | None                                      |
| 2    | Tooling                    | `pnpm test:obligations` reports each logic file's unit test and coverage against the floor, from a debt list, without failing a job | Task 1                                    |
| 3    | Tooling                    | The check knows the integration and functional triggers, entry points and `tested-by` links                                         | Task 2                                    |
| 4    | Tooling                    | The check reports coverage of the lines a pull request changes                                                                      | Task 2                                    |
| 5    | Tooling and planning rules | The core-flow register exists and is checked, and plans name the flows they touch                                                   | Task 2                                    |
| 6    | CI                         | The static part fails the lint job, and the coverage part is a required check                                                       | Tasks 3, 4 and 5; the evidence window     |
| 7    | Tooling                    | SQL, route and workflow files have a floor on unit and integration coverage together                                                | Task 6; `add-test-coverage` task 4 merged |
| 8    | Sync and archive           | The change is archived                                                                                                              | Every other PR merged                     |

## PR delivery map

| Bundle | Outcome and included work                                                            | Task/checklist coverage | Why this boundary is sensible                                      | Prerequisites and merge order                                                                                            | Base, branch and subject                                                                                                                                                 | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------ | ----------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | The three small packages' tests moved beside source; placement rules shared          | Task 1                  | A move with no rule change, proved by equal case lists             | None                                                                                                                     | Base `main`; branch `test/test-coverage-obligations-small-packages`; subject `test(test-coverage-obligations): tests beside source in the small packages (PR-A)`         | Equal case lists, `pnpm test:intake`, placement and tooling checks, review, CI green                                        |
| PR-B   | The checker, the first debt list, the guide's rule, reporting in CI                  | Task 2                  | The rule and its first measure land together and fail nothing      | PR-A                                                                                                                     | Base `main`; branch `test/test-coverage-obligations-checker`; subject `test(test-coverage-obligations): report what each source file owes (PR-B)`                        | Tooling tests, mutation runs, the CI summary read on the pull request, review, CI green                                     |
| PR-C   | Triggers, entry points, `tested-by`, and the changed-lines rule                      | Tasks 3 and 4           | Both extend the checker's rules and regenerate the debt list once  | PR-B                                                                                                                     | Base `main`; branch `test/test-coverage-obligations-triggers`; subject `test(test-coverage-obligations): integration triggers and changed lines (PR-C)`                  | Tooling tests, mutation runs, review, CI green                                                                              |
| PR-D   | The core-flow register, its check and the planning rules                             | Task 5                  | The register and the rule that plans use it are one outcome        | PR-B. Independent of PR-C                                                                                                | Base `main`; branch `test/test-coverage-obligations-core-flows`; subject `test(test-coverage-obligations): register the core flows (PR-D)`                               | Tooling tests, `pnpm test:openspec`, review, CI green; the owner's edits to the flow list applied                           |
| PR-E   | The check fails jobs and is required                                                 | Task 6                  | Changes what blocks a merge, so it is alone and waits for evidence | PR-C and PR-D merged; 20 clean coverage runs on `main`; active sessions told; the owner's approval for branch protection | Base `main`; branch `ci/test-coverage-obligations-required`; subject `ci(test-coverage-obligations): require the obligations check (PR-E)`                               | Workflow tests, a scratch commit shown to fail, review, CI green                                                            |
| PR-F   | The combined floor for SQL, route and workflow files                                 | Task 7                  | Depends on another change's delivery                               | PR-E; `add-test-coverage` task 4 merged                                                                                  | Base `main`; branch `test/test-coverage-obligations-integration-floor`; subject `test(test-coverage-obligations): floor data-layer files on integration coverage (PR-F)` | Tooling tests, the tier's coverage run read in CI, review, CI green                                                         |
| PR-Z   | Archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 8                  | Closes the change once all delivered work has merged               | Every other bundle merged, or task 7 moved to BI-067                                                                     | Base `main`; branch `docs/test-coverage-obligations-archive`; subject `docs(test-coverage-obligations): sync specs and archive`                                          | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Tests beside source in the small packages

- PR delivery: PR-A.

- Outcome: `contracts`, `test-kit` and `media-decoder` name a test's kind in its file name and place it by the intake server's three rules. The same cases run.

- Scope and approach: `tooling/test-placement/` (`node-projects.cjs`, `check.cjs`, `intake-kind.cjs`, `intake-rules.cjs`, the guard's file matching, the ESLint rule), the three packages' test files, `package.json` scripts, `vitest.config.ts` and coverage excludes, a `tests/placement.json` for each package that keeps tests under `tests/`, and the three `TESTING.md` files plus the root guide's placement sections. The suffix rules become shared; the intake server's behaviour does not change.

- Prerequisites: None.

- Acceptance: each package's case list is the same before and after, apart from paths. No file sits under `tests/<kind>/local/`. `test-kit`'s `owned.test.ts` still runs on the built-in runner. Fixtures, compile-only cases and support stay under `tests/`.

- TDD approach: not test-first; this is a move. Characterization is the case list taken before the move.

- Verification: `node tooling/test-placement/case-list.cjs compare` on each package's lists; `pnpm test:intake`; `pnpm --filter @invimport/contracts test:deep` left to CI; `pnpm lint:tests`; `pnpm test:tooling`; `pnpm typecheck:intake`; `pnpm coverage contracts test-kit media-decoder`.

- Risks and decisions: an app image or script that copies a package's `src` now carries its tests, as the intake server's already does. Step 1.1 checks each consumer.

- [ ] 1.1 Record each package's case list on `main`, and list everything that reads the three packages' test paths or copies their `src`: scripts, workflows, images, `ci_paths.py`, the speed budgets and the coverage excludes.

- [ ] 1.2 RED: extend the placement tooling's tests so the three packages are held to suffix kinds and the three placement rules, and see them fail on the present layout.

- [ ] 1.3 GREEN: share the suffix rules across Node packages, move each test to its place with `git mv`, fix imports, and add the placement register entries for tests whose subject is outside `src`.

- [ ] 1.4 Update the scripts, Vitest projects and coverage excludes, and compare the case lists.

- [ ] 1.5 Update the three `TESTING.md` files and the root guide, and check each stated path and command against the code.

- [ ] 1.6 Run the verification commands and record the counts in the pull request body.

## 2. The checker, the debt list and the rule

- PR delivery: PR-B.

- Outcome: `pnpm test:obligations` classes every source file, finds the unit test beside each logic file, reads unit coverage against the floor, and passes on `main` from a generated debt list. It reports in CI and fails no job. The guide says what a change ships.

- Scope and approach: new `tooling/test-obligations/` (file classes by the TypeScript parser, test-name matching, lcov reading shared with `tooling/test-coverage/run.cjs`, the debt list and `--update`), tests under `tooling/tests/`, a root script, a coverage `include` in the four Node packages' configs, a report-only step in `lint.yml`'s test-lint job and in both coverage workflows, `ci_paths.py`, [TESTING.md](../../../TESTING.md) and [AGENTS.md](../../../AGENTS.md). Design: "What a source file owes" and "The floor, the debt list and the ratchet".

- Prerequisites: Task 1.

- Acceptance: on the branch, the check passes with the generated list. Each of these makes it report a violation: a new logic file with no test; a new logic file under the floor; a deleted test that raises a listed file's uncovered count; a new debt entry that raises a package's total above the base's; a debt entry that owes nothing. Splitting a listed file in two, and deleting covered code from one, both pass after `--update`. A declarations-only file and a generated file owe nothing. The CI summary lists the suites measured and the count of entries by what they owe.

- TDD approach: RED on fixture trees for each class, the name matching and each debt rule, each refusal beside a passing control; then GREEN.

- Verification: `pnpm test:tooling`; `pnpm test:obligations`; `pnpm coverage` then `pnpm test:obligations --coverage coverage`; the mutation runs in the design's verification strategy, restoring from a copy; `pnpm lint:tooling`; the workflow tests; the Markdown checks.

- Risks and decisions: the floors (80 and 70) and whether a file's figure is steady between runs. Steps 2.2 and 2.6 decide both with measurements, and record them in `notes.md`.

- [ ] 2.1 Confirm the lcov each suite writes names source files by a path the checker can match, and that adding a coverage `include` makes an unloaded file appear with no line run.

- [ ] 2.2 Measure the spread: run `pnpm coverage` three times and record, per suite, the files at each floor and any file whose figure differs between runs. Propose the floors, and any slack for the uncovered-count rule, from it.

- [ ] 2.3 RED: write the checker's tests for file classes, test-name matching with the longest stem, the floor, and each debt-list rule.

- [ ] 2.4 GREEN: write the checker and `--update`, and generate the first debt list.

- [ ] 2.5 Add the report-only steps to the lint and coverage workflows, with their tests, and the new paths to `ci_paths.py`.

- [ ] 2.6 Run the mutation checks and the full verification commands.

- [ ] 2.7 Write "What a change ships" in the root guide, point each package guide and `AGENTS.md` at it, and check every stated command and figure against the code.

- [ ] 2.8 Read the pull request's first CI run: both parts reported, and what each summary shows. Record surprises in `notes.md`.

- [ ] 2.9 Tell each session with an active change that the check now reports and when it will start failing.

## 3. Integration and functional triggers

- PR delivery: PR-C.

- Outcome: the check knows which files owe an integration or functional test, and holds entry points and `tested-by` links through a register.

- Scope and approach: trigger detection in `tooling/test-obligations/` for the intake server and `contracts`; a register file for entry points, `tested-by` links and the trigger paths the config lists; reuse of the placement check's import following; the debt list regenerated with `integration-test` and `functional-test` owed; the trigger table in the root guide and the intake server's guide. Design: "Where an integration or functional test is required".

- Prerequisites: Task 2.

- Acceptance: each trigger is detected, and its control is not: a file with a type-only driver import, a file that names `query` without calling it on a client, a file that imports the workflow SDK for a type. A `tested-by` entry is refused when the test is of the wrong kind or its imports do not reach the file. A file with a trigger has no unit floor reported.

- TDD approach: RED on fixtures for each trigger and control and each register rule; then GREEN.

- Verification: `pnpm test:tooling`; `pnpm test:obligations`; mutation runs: add a route module with no integration test, point a `tested-by` entry at a unit test; `pnpm lint:tooling`; the Markdown checks.

- Risks and decisions: the SQL trigger reads source text, so it can mark a file that builds SQL for another to run. Step 3.1 reads the matches and decides whether the rule needs the call site or the text.

- [ ] 3.1 List the files each trigger marks on `main` and read a sample of each for false matches. Record the counts and the rule chosen.

- [ ] 3.2 RED: write the trigger, register and `tested-by` tests.

- [ ] 3.3 GREEN: add detection and the register, and regenerate the debt list.

- [ ] 3.4 Write the trigger table and the "use the real seam in a unit test" list in the guides.

- [ ] 3.5 Run the mutation checks and the verification commands.

## 4. Changed lines

- PR delivery: PR-C.

- Outcome: the coverage part reports the share of a pull request's added and changed lines, in logic files that have a floor, that the counting tests run.

- Scope and approach: read the diff against the merge base, join it to the lcov line records, apply the 80 percent rule per pull request, and name the uncovered lines by file in the summary. Skipped, and said so, without a base commit. Design: "The floor, the debt list and the ratchet".

- Prerequisites: Task 2.

- Acceptance: a diff that adds ten lines of which seven run reports 70 percent and names the three. Lines in test files, declarations-only files, generated files, entry points and trigger files are left out. A rename with no edit counts no lines, and a function moved between files counts none. A file the suite did not measure is reported as unmeasured, not as uncovered.

- TDD approach: RED with a hand-written diff and lcov file for each case; then GREEN.

- Verification: `pnpm test:tooling`; on the pull request, a scratch commit with an uncovered function is reported and then removed.

- Risks and decisions: lcov has no record for a line with no statement. Only lines with a record count, in both halves of the fraction.

- [ ] 4.1 RED: write the changed-lines tests.

- [ ] 4.2 GREEN: implement the rule and its summary.

- [ ] 4.3 Prove it on the pull request with the scratch commit, and record the output in the pull request body.

## 5. Core flows

- PR delivery: PR-D.

- Outcome: a checked register lists each core flow and the tests that prove it, every spec capability is accounted for, and plans name the flows they touch.

- Scope and approach: the register file and its check in `tooling/test-obligations/`; mapping the design's flow list, as the owner has edited it, to the existing integration, functional, feature and end-to-end tests; `flow-test` debt entries for sides with none; a "Core flows" section in the root guide; the planning guide, apply guide, design and tasks templates and schema instructions under `openspec/schemas/bench-intake/`. Design: "Core flows" and "Flows in plans".

- Prerequisites: Task 2.

- Acceptance: the check refuses a flow test that does not exist, one of a kind that cannot prove its side, a process flow proved only by an integration test, and a spec directory named by no flow and no reason. `openspec instructions design` on a scratch change shows the flow rule. The apply guide says an unplanned functional test needs no plan update.

- TDD approach: RED on fixtures for each register rule; then GREEN. The guide and template edits are verified by the instruction output and the OpenSpec checks.

- Verification: `pnpm test:tooling`; `pnpm test:obligations`; `pnpm test:openspec`; `openspec schema validate bench-intake --json`; `pnpm workflow-sync` if a skill copy changes; the Markdown checks.

- Risks and decisions: mapping tests to flows is a judgement. Each mapping is listed in the pull request body for the owner and the reviewer to read.

- [ ] 5.1 Take the flow list as it stands in the design, with the owner's edits, and map each side to existing tests by reading them. Record sides with no test.

- [ ] 5.2 RED: write the register's tests.

- [ ] 5.3 GREEN: add the register, its check and the `flow-test` debt entries.

- [ ] 5.4 Add the flow rule to the planning guide, apply guide, templates and schema instructions, and try it on a scratch change.

- [ ] 5.5 Write the "Core flows" section of the root guide and check it against the register.

- [ ] 5.6 Run the verification commands.

## 6. Make the check required

- PR delivery: PR-E.

- Outcome: the static part fails the lint job. The coverage part fails its job on a violation and is a required check. A suite that could not be measured is skipped and named.

- Scope and approach: the lint and coverage workflows, one retry under coverage for the suites' tests, the skip rule for a suite whose tests failed, the guide's "In CI" text, and the branch protection's required checks. Design: "Report first, then required".

- Prerequisites: Tasks 3, 4 and 5 merged. Twenty consecutive coverage runs on `main` with no test failing only under coverage, counted in step 6.1. Active sessions told. The owner's approval for the branch-protection change.

- Acceptance: a scratch commit that adds an untested logic file fails the lint job. One that lowers a file below its debt figure fails the coverage job. A suite with a failed test is skipped with a line at the top of the summary, and the job's result follows the other suites.

- TDD approach: RED in the workflow tests for the failing steps and the skip rule; then GREEN.

- Verification: the workflow tests; `pnpm test:tooling`; the scratch commits on the pull request; the required checks read back after the change.

- Risks and decisions: if the window is not met, the static part still becomes failing and the coverage part stays reporting. Record which in `notes.md` and file a known issue for each test that fails only under coverage.

- [ ] 6.1 Count the coverage runs on `main` since PR-B and list any test that failed only under coverage. Decide whether the coverage part can be required.

- [ ] 6.2 Tell each session with an active change the date the static part starts failing.

- [ ] 6.3 RED: write the workflow tests for the failing steps, the retry and the skip rule.

- [ ] 6.4 GREEN: change the workflows.

- [ ] 6.5 Prove both failures with scratch commits, then remove them.

- [ ] 6.6 With the owner's approval, add the coverage check to the required checks and read the setting back.

- [ ] 6.7 Update the guide's CI text.

## 7. The floor for data-layer files

- PR delivery: PR-F.

- Outcome: a file with a SQL, route or workflow trigger meets the floor on unit and integration coverage together, with its present gap on the debt list, and `tested-by` links for those triggers are gone.

- Scope and approach: read the integration tier's lcov where `add-test-coverage` produces it, sum line and branch hits per file across the two tiers, extend the floor, the uncovered-count rule and the changed-lines rule to these files where that coverage runs, and regenerate the debt list.

- Prerequisites: Task 6. `add-test-coverage` task 4 merged, with the tier's lcov available to a job.

- Acceptance: a trigger file run only by integration tests meets the floor. One run by neither is on the debt list or fails. The check says which tiers each figure came from.

- TDD approach: RED with two hand-written lcov files for one source file; then GREEN.

- Verification: `pnpm test:tooling`; the tier's coverage run read in CI on the pull request.

- Risks and decisions: where the tier's coverage runs decides where this floor can be checked: every pull request, or pushes to `main` only. If it is `main` only, a violation is reported there and logged as a known issue, and it does not block a pull request. If the prerequisite has not merged when every other bundle has, move this task to BI-067 and record it in `notes.md` before the archive.

- [ ] 7.1 Read how the integration tier's coverage is produced and where, and decide where the floor is checked.

- [ ] 7.2 RED: write the combined-coverage tests.

- [ ] 7.3 GREEN: sum the tiers, extend the rules and regenerate the debt list.

- [ ] 7.4 Update the guides and read the first CI run.

## 8. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged, or task 7 has moved to BI-067.

- Verification: `pnpm openspec:overlap --change test-coverage-obligations`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 8.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 8.2 Run `pnpm openspec:overlap --change test-coverage-obligations`. The change declares `skip_specs: true`, so there is nothing to sync.

- [ ] 8.3 Record final open items in `notes.md`, archive the change and update any functionality index links to the archived path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-index-updates` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
