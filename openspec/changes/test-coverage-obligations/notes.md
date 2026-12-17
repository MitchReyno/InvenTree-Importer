# Implementation notes

The plan is written and no implementation has started. Planning was asked for on 2026-12-17; the owner's three decisions are in the proposal.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-17T15:40+11:00, planning:** The intake server's unit and policy coverage is 34.5 percent of lines, against 89 to 94 percent in the other four suites. The cause is what is measured, not what is tested: its SQL and route code is run by integration and functional tests, which no coverage run sees yet. A unit floor on that code would have put about 200 data-layer files in debt and pushed later work toward unit tests that fake the database. The design leaves those files out of the coverage rule, holds them by their integration tests, and only reports their figures once the integration tier is measured (task 9).

## Decisions made during implementation

None yet.

## Review record

- **2026-12-17T15:55+11:00, adversarial pass before round 1 (draft plan, before the first commit):** read the design as someone refactoring, deleting code and adding a spec.
  - Deleting covered code from a listed file lowered its percentage and failed a no-drop rule, though nothing got worse. The entry now records uncovered lines and branches, which a deletion does not raise.
  - Splitting an untested file, or moving an untested function, made a new file that owed everything, under a list that could only lose entries. The rule is now per package: the totals do not rise above the base branch's, and entries may move within that. The trade this allows (a new untested file for a deleted one) is stated as accepted, since the list's diff shows it.
  - The changed-lines rule counted a moved function as new uncovered lines. Lines whose text the same pull request removes are left out.
  - A hand-added debt entry for an existing file was not refused by the first wording, which only refused entries for new files. The per-package totals cover it.
  - `frontend-api-access` was in neither the flow list nor the no-flow list, which the planned check would itself have failed. Added to the no-flow list with its reason.
  - Checked and left: a schema file with no function body owes no unit test (recorded as a risk); the frontend's floor counts every Vitest project, feature tests included, as its coverage run does today.

- **2026-12-17T16:35+11:00, round 1 (GPT-6.2 Sol, `d0bd99f30`):** eleven blocking findings and three minor ones. All were limits of the plan, so each is fixed in the plan and none is a known issue.
  1. The ratchet refused its own later baselines (flow debt in task 5, the data-layer floor after enforcement) and refused a split, because the count of test-owing entries rose. Now: the list's header names its kinds, a kind new to the comparison is not compared, and a new test-owing entry names the entry it came `from`.
  2. The base comparison was skipped in exactly the CI jobs that need it, which check out one commit. Now: one comparison commit is defined (the merge commit's first parent), the jobs fetch it, and an unreadable one fails on a pull request.
  3. Making the check required could strand open pull requests, and the evidence window was both a prerequisite and a step. Now: the static part and the coverage part are separate tasks, a rollup job reports on every pull request event, and it becomes required only after the window and after every open pull request has a result.
  4. A suite that died with no report failed the job before the checker could skip it. Now: the runner writes each suite's final outcome to a file and retries once, and the rollup follows the checker.
  5. The file classes missed effectful top-level code and disagreed with the coverage excludes. Now: one shared inventory, a top-level statement makes a file logic, and the `contracts` HTTP trigger is dropped because that client is generated.
  6. "Unit coverage" was not what the reports hold, and a combined figure cannot show that an integration test reaches a file. Now: the figure is the package's fast suite, stated per package, and task 8 adds a separate measured-reach rule with a unit-covered, integration-uncovered control.
  7. The SQL trigger missed repositories that go through `queryDatabase`, and the reused import walk stops at support modules. Now: `*.repository.ts` and the `src/db/` helpers are triggers, the checker has its own walk through production source, and task 3 checks for misses.
  8. Matching moved lines by text let one removed line exempt many. Now: runs of three or more lines, matched once, with indentation stripped.
  9. A flow could be dropped silently, and the planning rule demanded a new functional test where an existing flow test already covers the change. Now: flows leave only through a `retired` list, and a plan names existing or new evidence.
  10. The drafted flows misdescribed bootstrap and missed three outcomes. Now: `access-bootstrap` is reworded, and `settings-inventory`, `capture-proposed-values` and `vm-setup` are added.
  11. The move's comparison needs a path mapping, and the placement check treats all of `test-kit/src` as support. Both are now in task 1.
  - Minor: the frontend counts were stale (nine feature tests, 297 test files, 622 source files) and the counting filters are now stated; the unit suffixes are listed per package; task 4 depends on task 3; BI-066 no longer says the list only shrinks.

- **2026-12-17T16:50+11:00, impact check of the round 1 fixes:**
  - Readers of the changed rules: `tasks.md` acceptance in tasks 2, 3, 4, 5, 7 and 8 was rewritten against the new rules; the proposal's impact and assumptions, the follow-up's README and BI-066 were updated. Search used: `grep -n "task [0-9]"` and `grep -n "no-drop\|only shrink\|functional test"` over the change, the follow-up and the index; every match was read.
  - Siblings: the split into a static task and a rollup task renumbered tasks 7 and 8 and added PR-G; each reference to the old numbers was updated (proposal open decisions, design risks, the follow-up README).
  - Order: the static part now holds rules 3 to 6, which need only the two lists, so they run on drafts; the coverage part holds the floor, rule 2 and changed lines.

- **2026-12-17T16:55+11:00, adversarial pass before round 2:** tried the new rules against a later task, a split and the rollup.
  - Task 8 would have failed rule 4: giving trigger files a floor raises the `floor` sums, a kind already enrolled. It now has its own kinds, `data-floor` and `integration-reach`, and rule 4 sums per kind.
  - Splitting a file that has a unit test but is under the floor made a new file with no test and no `from` to claim. The design now says that split needs a test or a `tested-by` entry.
  - A pull request could add a made-up kind to the header to escape rules 4 and 5. An unknown kind now fails.
  - The rollup passes when the coverage jobs are skipped, so the skipped-jobs fault in #913 would pass it too. Recorded as a risk; not fixed here.
  - Checked and left: a moved function of fewer than three lines counts as new code; a pull request that edits the debt list selects every suite, so a recorded figure meets a measurement before merge.

- **2026-12-17T17:40+11:00, round 2 (GPT-6.2 Sol, `636f0a583`):** ten blocking findings and two minor ones. Round 1's findings 2, 8, 9 and 11 were closed. Six of the ten were further cases of two classes round 1 had already found:
  - **The debt ratchet (findings 1 and 2).** One listed file could excuse any number of new gaps through `from`, and a file at 8 of 10 lines fell under the floor by deleting a covered line. Shared rule: gaps may move with code and may not be created. The checker cannot tell the two apart from a checked-in figure; it would need the base commit's measurement.
  - **The rollout (findings 3, 4, 5 and 10).** The static check did not run on a spec-only pull request, the evidence window ran on `main` where the pull-request rules never run, a timeout could leave no result and fail the rollup, and task 7 held steps that could only be done after its own pull request merged. Shared rule: a binding check runs wherever its rule applies, has fresh evidence for that rule, and fails only on a violation it reported.
  - The other four: class rules that disagreed with real files (6), triggers that refused a worker started by path and missed `contracts`' hand-written transport (7), a unit obligation that pooled coverage could meet with no unit test reaching the file (8), and two missing actions in the flow draft (9).

- **2026-12-17T17:45+11:00, the loop was not converging, and the design changed.** Two rounds found new cases in the same two classes, so the cases were not patched again. Both classes are removed by design:
  - The checked-in coverage figures, the per-file floor as a gate, the package totals and `from` are gone. Coverage now decides one thing: the lines a pull request writes are run by unit-level tests, over the pull request and over each new file. The gap list holds paths only, and a new file may join it only when most of its code moved out of listed files, which the diff shows. Old code's coverage is not gated; a report lists it for BI-067, and Coveralls and review see a drop.
  - The static part is its own job on every pull request. The rollup fails only on a reported violation and passes with a note in every other case. Qualifying the rollup happens on pull-request runs and is its own task with its own pull request.
  - Coverage is measured per level, so "a unit test covers it" is a measurement and not a pooled figure.
  - Rejected alternative: keep the figures and measure the base commit in the same job. It would double the slowest step of a job that is already close to its deadline under load.

- **2026-12-17T18:05+11:00, impact check of the redesign:**
  - Readers: `tasks.md` was rewritten (tasks 2, 4, 6, 7, 8 and 9 changed outcome; PR-G is now the qualification, PR-H the integration level; ten tasks). The proposal's scope, reuse reasoning, impact and assumptions, the follow-up's README and both index entries were rewritten to match. Search used: `grep -n "debt\|floor\|task [0-9]"` over the change, the follow-up and the index; every match was read, and the remaining uses of "debt" are the rejected alternative and the index's unrelated entry.
  - Siblings: the moved-lines definition is now used by two rules (written lines and gap rule 3) and is stated once, in "Written lines are covered".
  - Order: the static job is required at PR-E, before the rollup exists; the rollup's qualification no longer gates it.
  - What moved to BI-067: holding old code's coverage, and making the integration-level measures bind. Both are in its README.

- **2026-12-17T18:10+11:00, adversarial pass before round 3:** tried the new rules as someone adding code the cheap way.
  - A new helper run only by a feature test: fails the written-lines rule, because only the unit level counts.
  - An empty test beside a new file: the test must import the file, and the file's lines must run at the unit level.
  - A new file that claims a gap: needs half its lines moved out of listed files of the same kind. A file split off a listed one passes; a new repository beside an untouched listed one does not.
  - A three-line new file with one uncovered line failed at 67 percent while the same lines in an old file passed the small-change allowance. The allowance now applies to a new file too.
  - A required check with no run on a stale pull request: the static job has run on every pull request event since PR-B, and task 6 checks each open pull request has a result before the job is required.
  - Left as stated limits: an effectful `const` is declarations; a deleted test is not gated; the rollup passes when jobs are skipped.

- **2026-12-17T19:20+11:00, round 3 (GPT-6.2 Sol, `770ce5f0e`):** seven blocking findings and two minor ones. The reviewer confirmed the redesign closed the deletion case and the delivery-order problem. One case was left in each of the two classes, and five findings were separate consistency gaps. All are fixed in the plan:
  1. A split that also adds a query could inherit a gap. Rule 3 now takes only a pure move, and new rule 4 makes a pull request that writes ten or more lines in a listed SQL, route, workflow or process file add the test.
  2. Each coverage job would have judged the pull-request-wide figure on its own package. The jobs now only measure, and one checker in the rollup job applies the rule once.
  3. Activation could rest on a run from before a rule, or on a notice in place of a result. Task 6 now runs the full rule set on every open pull request merged with `main`; task 8 counts only measured runs and waits for a fresh run on each open pull request, with the owner naming any exception.
  4. `case-list.cjs compare` keys rows by file path, so it could not compare moved files. Task 1 adds a path map to it, test-first.
  5. A policy audit beside a source file met the unit-test obligation. Policy is no longer a unit kind, for the file rule or for the measurement, and reach needs a run-time import.
  6. Task 2 asked for unchanged Coveralls totals while widening what is counted. The split is now checked with the inventory unchanged, and the inventory change is a separate, recorded step.
  7. The flow draft lacked dismissing a warning. Added `review-dismiss-warning`.
  - Minor: the `request-logging` row and the BI-066 description were reworded.

- **2026-12-17T19:35+11:00, impact check of the round 3 fixes:**
  - Readers: rule 4 is read by the state table's invariant, the comparison-commit section, task 3's acceptance and mutation list, and the design's risks; each was updated. The move of the checker into the rollup job is read by tasks 4 and 7, the task map, the PR map and the "Report first" section; each was updated.
  - Siblings: search `grep -n "unit level\|unit-level\|policy"` over the change. Matches: the unit-kind rule, the level table, the written-lines rule and the `tested-by` sentence, all now on the same list of unit kinds. The proposal's "unit-level tests" wording needs no change.
  - Order: task 4 now adds the gathering job, always passing, in PR-C; task 7 turns it into the failing rollup. Task 2's steps were renumbered after the inventory step was split out.
  - Found while checking: the required checks do not ask for an up-to-date branch (read from the repository's ruleset), so a pull request can merge on a result from before a rule. Recorded as a risk with its signal and fix.

- **2026-12-17T19:40+11:00, adversarial pass on the round 3 fixes:**
  - Rule 4 against a rename of a listed repository: moved lines are not written lines, so the entry carries. Against nine lines a time: allowed, and stated as a risk.
  - A pull request spread over three packages with one suite unmeasured: that suite leaves both halves of the fraction, and the summary names it.
  - A beside test that imports only a constant from its subject: meets the static rule; the subject's written lines must still run at the unit level.
  - A draft opened before the rollup existed: marking it ready reruns CI on the current merge.
  - Nothing new found.

- **2026-12-17T19:40+11:00, the round cap.** Three rounds were the cap. Round 3 still found blocking items, so the plan was not marked ready on it. Decision: one confirmation pass limited to the seven fixes above, not an open review. If it confirms them, the plan goes ready; anything new it raises outside those fixes is recorded for the implementing task and does not hold the plan.

- **2026-12-17T20:15+11:00, confirmation pass (GPT-6.2 Sol, `fadce3d4a`):** fixes 2, 4, 5, 6 and 7 confirmed. Three fixes disagreed with another part of the plan, and each was corrected:
  - Rule 3 exempted every export, so `export default pool.query(...)` could ride a split. Only imports and re-exports of names are exempt now. Rule 4's reason said every listed file was outside the written-lines rule; it now says which are, and applies to all files listed for the two kinds.
  - An unmeasured suite both "passed the rollup" and was "left out while the rest are judged". The second is the rule: measured suites are judged, unmeasured ones are named.
  - Task 8.2 asked for a refresh only when no run existed, not when the run was on an older head. And `main` skipped the comparison rules, so a stale merge would not have turned it red. The static part now compares a push to `main` with its first parent.
  - Note taken: the gap list has one line per file and kind.
  - Checked for what these change: the static job on `main` now needs the two-commit fetch that the pull-request jobs already have (task 2's scope covers the job); nothing else reads the changed sentences.

- **2026-12-17T20:40+11:00, second confirmation (GPT-6.2 Sol, `6c0197a47`):** corrections 2 and 3 confirmed. Two sentences in `tasks.md` still disagreed with the design: task 2's passing split still exempted every export, and task 4 did not say which rule wins for a file with two triggers. Both now follow the design: only imports and re-exports of names are exempt, and a SQL, route or workflow trigger leaves a file out whatever else it does. These were the last open points; no further round was run on a two-sentence alignment.

## Implementation

### Task 1, PR-A: tests beside source in the small packages

- **2026-12-17T15:40+11:00, what was built and where it departs from the plan.**
  - The shared suffix rules are a new module, `tooling/test-placement/test-kind.cjs`. `intake-kind.cjs` and `intake-rules.cjs` are unchanged: the intake launcher, the intake guard and the speed report still read the intake kinds from them, so the intake server's behaviour does not change.
  - Every Node package now goes through one path in `check.cjs`. The directory rules (`unknown-tier`, `unit-outside-local`, the `legacyLayout` switch) are removed with their tests. A test under a retired directory such as `tests/unit/local/` is `legacy-location`, and a suffix the package has no kind for is `unknown-kind`.
  - A unit project takes every test file that names no kind (`policy`, `contract`, `deep`, `integration`, `functional`), in every package. So a file whose kind the package lacks is in no project: the placement check and the collection check both report it, and it does not run as a unit test.
  - The comparator's path map is a second file, `--paths`, beside `--mapping`. Each old path must be a file of the old list, so a package's lists are compared whole: `contracts` with its deep list appended, `test-kit` with the built-in runner's list appended. A mapping still names files by their old paths.
  - Five validator tests whose one subject is `validate` in `index.ts` were renamed for it (`index.validation-*.contract.test.ts`). The others kept their names where they cover several modules.
  - Only `contracts` keeps a test under `tests/` (`tests/generate/client-policy-generation.contract.test.ts`, whose subject is `scripts/generate.cjs`), so only it has a `tests/placement.json`. `test-kit` no longer has a `tests/` directory.
  - Consumers of the old paths found in step 1.1 and changed: the three `vitest.config.ts` coverage excludes, `test-kit`'s two scripts that name `owned.test.ts`, root `lint:tests`, the root ESLint config (the unit-file list, the tests left out of the source rules, and a parser for the moved tests), `tooling/test-budgets/report.cjs` and `allow.json`, the app image's ignore file (the three packages' tests stay out of the image, as the intake server's do), fixtures in `.github/scripts/test_ci_paths.py` and `test_shard_report.py`, and the tooling tests that modelled the directory layout. No workflow names the old directories. The unused-code check and `ci_paths.py` needed no change.

- **2026-12-17T15:40+11:00, pre-review impact check and adversarial pass (made by the author, on the working tree before the first commit).**
  - Readers of the changed rules: `check.cjs` (all four packages), `guard.mjs` (built-in runner file matching), `eslint.mjs` and the root ESLint config, `node-projects.cjs` (Vitest projects, the collection check, the speed report's project list), `report.cjs`. Each was read and its tests run.
  - Siblings, by search: `grep -rln "tests/unit/local\|tests/policy/local\|tests/contract/local\|tests/integration/local\|tests/functional/local\|tests/{unit,policy}\|tests/\*/local"` over the repository outside `node_modules` and the archive. Every match in code, scripts, CI fixtures and the current guides was updated. Left as they are: other changes' plans and notes under `openspec/changes/`, `docs/tech-debt.md` (an intake path that predates the intake move), and fixtures that name a retired path on purpose (the `legacy-location` and `unclassified` cases, and the comparator's "old path" examples).
  - Probes, each added to the tree, checked and removed: a unit test in `test-kit/src` importing `./io.ts` and `node:child_process` (reported as `unit-imports-effectful-support`, and ESLint flags the import through the `lint:tests` glob); a test under `contracts/tests/unit/local/` (`legacy-location` and `unlisted-tests-file`); `contracts/src/x.functional.test.ts` and `media-decoder/src/x.deep.test.ts` (`unknown-kind`, `uncollected-test`, and the collection check names both); an unlisted test in `test-kit/tests/app/` (`unlisted-tests-file`).
  - Tried against the comparator: a moved file with no map (differs), a dropped case, a doubled case, two old files onto one path, a map naming a file the old list lacks, a map that is not paths, a mapping entry and an added case on a moved file. The added case on a moved file was found broken (the mapping was looked up under the old path after the rows had moved) and fixed, with a test.
  - Found and fixed in the pass: the readability lint could not parse the moved tests (no parser reached them); a unit project would have run a file whose suffix named a kind the package lacks.
  - Not changed, by decision: the intake server's own rules, scripts and projects.

- **2026-12-17T15:59+11:00, review round 1 (GPT-6.2 Sol, `8e286a110`).** Bar: a finding blocks only when this repository, CI or a planned task hits it; wording, speed and weak-test findings do not block.
  - Blocking, fixed: the decoder image (`intake-server/media-image/Dockerfile`) copies `contracts/src` and `media-decoder/src`, so it would have carried 57 test files. It now has its own ignore file, which the build script stages beside the Dockerfile; the documented `docker buildx build -f` command reads the same file. A tooling test holds every Dockerfile that copies a package's `src` to an ignore file that leaves its tests out. Checked by building the image: no `.test.ts` file inside, 83 source files.
  - Blocking, fixed: `validation-issues.contract.test.ts` calls `validate` and `validationIssues` from `index.ts`, so it is now `index.validation-issues.contract.test.ts`.
  - Non-blocking, fixed: a path map could send two old files to one path, where a doubled case of one could stand in for a dropped case of the other. The comparator now refuses a map under which two files of the old list end at one path.
  - Non-blocking, fixed: three wording points in the root guide, the test kit's guide and its README.

- **2026-12-17T15:59+11:00, impact check and adversarial pass on the round 1 fixes (by the author).**
  - Readers of the decoder ignore file: `build-media-image.cjs` (CI's intake shards and the dev launcher call it) and the documented build command. The probe image has its own Dockerfile, which copies no package source.
  - Siblings, by search: `grep -rn "contracts/src\|media-decoder/src\|test-kit/src"` over Dockerfiles, ignore files, scripts, workflows and configuration. Images: the app image (already excluded its tests) and the decoder image (now does); the media-resource fixture copies one probe file. Other matches are lint roots, the dev launcher's watch roots and the unused-code roots, which read test files in `intake-server/src` the same way already.
  - The dev launcher rebuilds the decoder image when a file under `contracts/src` or `media-decoder/src` changes, a test included. The rebuild now finds every layer cached, so this was left as it is.
  - Tried against the collision rule: two mapped files onto one path, and a mapped file onto a path an unmapped old file keeps. Both refused. A map that swaps two files' paths is still accepted, since no two files end at one path.
  - The rename: nothing else names the file (searched for `validation-issues.contract`). The case lists are still equal under the updated map.
  - Nothing new found.

- **2026-12-17T16:12+11:00, review round 2 (GPT-6.2 Sol, `1ca5119d6`).** The round 1 fixes were confirmed: both build routes read the decoder's ignore file, and the collision rule holds.
  - Blocking, fixed: `validation-left-out.contract.test.ts` asserts on `validate` and `validationIssues` from `index.ts` and uses `validation-schemas.ts` only to set up the case, so it is now `index.validation-left-out.contract.test.ts`.
  - This is the second round to find a test named for the wrong subject. The shared rule is the first placement rule: a test with one subject is named for that module. Instead of fixing one more file, every moved test was listed with the source modules it imports at run time and compared with its name. The tests whose name matches no sibling module were each read: `agent-sessions`, `contracts`, `forward-fields`, `validation-equivalence.deep`, `testing/testing-builders` and `owned-cleanup` assert on several modules and keep their own names under the second rule; `client-policy-generation` tests a script and is registered. No other file needed a rename. The rule needs judgment about which import is the subject, so the tooling does not check it; task 2's checker reads the name of the test beside a file.
  - Non-blocking, fixed: with both `--mapping` and `--paths`, a mapping keyed by a moved file's new path could claim the moved row. The comparator now refuses that key and names the old path.
  - Non-blocking, fixed: the unit project globs and the suffix rule disagreed on `.functional.serial.test.ts` outside the intake server. The list of named suffixes is now in `test-kind.cjs` and the globs read it, so such a file is in no project.
  - Non-blocking, fixed: the image test now finds every tracked Dockerfile, and pins which ones copy source with tests beside it.

- **2026-12-17T16:12+11:00, impact check and adversarial pass on the round 2 fixes (by the author).**
  - Readers of the unit globs: the three `vitest.config.ts` files, the collection check, the static check's collectors and the speed report. The case lists were recorded again with the new globs and are equal for all three packages; the collection check passes.
  - Siblings: the ESLint file list and the `lint:tests` script keep their own glob, which treats a `.functional.serial` file as a unit file. That is the stricter reading and no such file exists, so they were left.
  - The new-path key rule: tried a drop entry keyed by the new path (refused), the same entry keyed by the old path (applied), and a swap of two paths, where each key is also an old path and is read as one.
  - The Dockerfile discovery: six tracked Dockerfiles; two copy a package's `src` that holds tests, and the test pins those two, so a third fails it until its ignore file is added.
  - Nothing new found.

- **2026-12-17T16:24+11:00, review round 3 (GPT-6.2 Sol, `84a791df6`).** The round 2 fixes were confirmed: the globs collect the same files, a swap of two paths is read correctly, and the image test sees every source copy.
  - Blocking, fixed: `records-stock.contract.test.ts` calls `projectRecords` and asserts on what it returns, so its subject is `records-projection.ts`, not the `records-stock.ts` it reaches through it. It is now `records-projection.stock.contract.test.ts`.
  - **The loop was not converging on this class.** Rounds 1, 2 and 3 each found one more test named for a module other than its subject. The shared rule is the definition in the intake guide: the subject is the module whose exported behaviour the cases call and assert on. The round 2 sweep compared names with import paths, which a re-export through `index.ts` hides. This time a script resolved, with the type checker, the module that defines every name each of the 67 moved tests uses and every contract each one validates, and the rule was applied to that table. Two more files changed: `records-proposed` calls only `projectRecords` (it passes the commands a projection returned to `applyRecordChange` once, to check that they apply) and is now `records-projection.proposed.contract.test.ts`; `processing.stage-outputs` validates contracts of `sessions.ts`, `processing.ts` and `match-outcome.ts`, so it has several subjects and takes its own name back, `stage-outputs.contract.test.ts`. Every other test names a module it calls or whose contracts it validates, or has several subjects and keeps its own name. The table is on the pull request.
  - Non-blocking, fixed: the named suffix is `functional.serial`, not `serial`, so a bare `.serial.test.ts` is a unit file to the projects and to the check alike.
  - Non-blocking, fixed: a `--paths` or `--mapping` file that holds `null` is refused; it used to read as no file given.
  - Non-blocking, fixed: the image test pins the source trees each Dockerfile copies, so a copy its parser stops recognising fails the test.

- **2026-12-17T16:24+11:00, impact check and adversarial pass on the round 3 fixes (by the author).**
  - The three renames: nothing else names the files (searched for each name in code, configuration and docs). Case lists recorded again: equal for all three packages under the updated map.
  - Readers of `NAMED_SUFFIXES`: only the unit globs. A `.functional.serial` file outside the intake server is still in no project; a bare `.serial` file is a unit file in both places.
  - Readers of the comparator's command: this change's comparisons and the tooling tests. A map file holding `null`, for either flag, exits 2; an absent flag still compares without a map.
  - Tried removing one copied source from the pinned list by hand: the image test failed, naming the difference. It first failed for real, on `test-kit/src` in the app image, which the app's ignore file already covers.
  - Nothing new found.

- **2026-12-17T16:33+11:00, review round 4, a confirmation round (GPT-6.2 Sol, `3c37a5c00`).** No blocking finding. The three renames, the suffix and map-file fixes and the resolution of the merge conflict with `main` were confirmed. Two non-blocking points were fixed afterwards, in a commit no round reviewed: a map file holding any JSON value that is not an object (`false`, a list) is now refused like `null`, with a test for each; and the round 3 note about `applyRecordChange` was corrected.

## Open items

- The drafted core-flow list in the design is for the owner to edit before task 5.
- Whether `add-test-coverage` task 4 merges while this change is active decides whether task 9 is delivered here or moves to BI-067.
- Holding old code's coverage, and making the integration-level measures bind, are BI-067's.
- [#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962): coverage leaves out source a test runs only in a child process, which is why functional tests are held by the flow register and not measured.
- [#913](https://github.com/MitchReyno/InvenTree-Importer/issues/913): a push and a mark-ready together can skip jobs on a mergeable pull request. The coverage rollup would pass in that case, as the design's risks record.
