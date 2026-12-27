# Implementation notes

PR-A delivers the local `pnpm coverage` command, the CI coverage jobs and the Coveralls uploads. PR-B delivers the integration and functional tiers behind a switch. The archive remains.

## Changes to the plan

- **2026-12-15T14:07+11:00, task 6 (PR-A2):** added task 6 and PR-A2 ahead of the tier work. After PR-A merged, `main` had no build at Coveralls: the CI run for the merge commit was cancelled by the next push to `main`, and that push's own changed paths selected no coverage job. Without a build on `main`, task 4.1 cannot read a comparison with the base. `coverage-main.yml` now measures every suite on every push to `main`, uncancelled, and `ci.yml` measures pull requests only. PR-A2 also fixes review round 4's four Low findings instead of leaving them for PR-B, since it changes the same files.

- **2026-12-17T19:30+11:00:** the owner asked that coverage be collected in the standard test jobs, with no job running the tests a second time and one coverage job gathering the results. [bi-066-test-coverage-obligations](../../bi-066-test-coverage-obligations/design.md#coverage-in-the-test-jobs) task 11 delivers that. It replaces this change's `COVERAGE_DIR` clause, `coverage.yml`'s two measuring jobs and `coverage-main.yml` (tasks 1, 2 and 6). Task 4 here is reworded to match: no coverage shards, only the variable set in the existing shards and their levels added to the table of runs.

- **2026-12-18T14:26+11:00, task 4 (PR-B):** the owner asked that measurement be switchable for each kind of test without a pull request, through a GitHub Actions variable, with the unit tests as one of the kinds, on for integration and off for functional. Task 4 now delivers the tiers behind that switch (`TEST_COVERAGE_KINDS`, read by `tooling/test-coverage/kinds.cjs`). The session that planned `bi-066-test-coverage-obligations` took the task over. Three departures:
  - The Coveralls prerequisite is dropped. The tiers' figures are on the `Coverage` job's summary whatever Coveralls does, and the old 4.1, reading a Coveralls build, is now 6.5.
  - The other level is a kind too, so that every level follows one rule. The owner named unit, integration and functional.
  - The code was written before its tests. The tests were then shown to fail on eight mutations, one at a time: the default, the `off` outcome, the unknown-word failure, the gate on an intake step, the baseline guard on the shard step, the gate on a packages run, the frontend's per-run gate, and the local runner's leaving out the tiers. Each file was restored from a copy.

## Unexpected challenges

- **2026-12-15T12:47+11:00, task 1 (PR-A):** `.prettierignore` has `**/coverage/**`, meant for report output, which also skipped the runner's first directory, `tooling/coverage/`. A local `prettier --check` on it reported success because the file was ignored. The runner lives in `tooling/test-coverage/` instead.

- **2026-12-15T12:16+11:00, task 1 (PR-A):** `tooling/tests/test-scripts.test.mjs` reads every quoted token that starts with `src/` or `tests/` in a test script as a test-file glob, so `--test-coverage-include='src/**'` made it import the `src` directory. The script clauses quote each glob flag whole instead, and the design says so.

- **2026-12-15T12:24+11:00, task 1 (PR-A):** Vitest's `lcov` reporter also writes an HTML report, which duplicated the `html` reporter's. The config uses `lcovonly`.

- **2026-12-18T14:26+11:00, task 4 (PR-B):** two Python workflow tests pin the shard matrix rows and the caller's inputs: `test_shard_rollups.py` reads each row's last key, and `test_ci_paths.py` refuses an input it does not model. Both were extended for the rows' `level` and `part` and for the `coverage-kinds` input, which no job's condition reads.

## Decisions made during implementation

- **2026-12-15T12:05+11:00, task 1 (PR-A):** A run that writes no report fails even with `--tolerate-test-failures`. Rejected: tolerating it too, which would leave a broken coverage setup green.

- **2026-12-15T12:37+11:00, task 2 (PR-A):** The Report job closes the Coveralls build whenever a coverage job was selected, whatever its result. Rejected: closing only when a job succeeded, which left a build open when the only selected job failed after some uploads.

- **2026-12-15T12:37+11:00, task 1 (PR-A):** The runner passes `COVERAGE_DIR` as `../coverage`, relative to each package directory. Rejected: the absolute path, which `sh` would split in a checkout whose path has a space.

- **2026-12-18T14:26+11:00, task 4 (PR-B):** a tier's level takes its matrix job's result, not its rollup's. Rejected: the rollup (`Intake Tests / Integration`), which also fails when a shard's own report is missing; that is about the test report, and a level's coverage parts are checked for themselves.

- **2026-12-18T14:26+11:00, task 4 (PR-B):** a shard keeps its coverage artifact only when it wrote one (`hashFiles('coverage/**')`). Rejected: uploading always, which would warn in every shard of a switched-off tier and in every tier baseline.

- **2026-12-18T14:26+11:00, task 4.4 (PR-B):** `src/capture/batch-defaults.integration.test.ts` (7 passed) and `src/agents/shared-vm-raw-output.functional.test.ts` (1 passed) were each run through `pnpm db:intake test:files` with `TEST_COVERAGE_DIR` set. Each wrote an lcov report with a record for all 656 source files.

## Review rounds

- **2026-12-15T12:37+11:00, PR-A round 1 (GPT-6.2 Sol, `e0d986c75`):** three blocking findings, all documentation that did not match the code (a missing report fails the job; coverage runs only for path-selected groups; figures from a failed run are incomplete, not merely low), and one Low finding (an unquoted `$COVERAGE_DIR` splits on a space in the checkout path). All four fixed; the first also changed the Report job's condition as recorded above. Impact check of the fixes: the four Node `test` scripts are the only readers of `COVERAGE_DIR`, and each runs in its package directory under `pnpm --filter`, checked by running two suites; the Report condition is read by `test_changes_code.py`, updated to three `!inputs.draft` uses; searched `coverage.yml`, `TESTING.md` and the design for every statement about a failed or missing suite and aligned each.

- **2026-12-15T12:47+11:00, PR-A round 2 (GPT-6.2 Sol, `d6c35d2d2`):** three blocking findings and one Low. `.prettierignore` skips every `coverage` directory, so the runner in `tooling/coverage/` was never format-checked: the directory is now `tooling/test-coverage/`, and the file was formatted. The design still said the tolerate flag always exits zero, and `TESTING.md` overstated which files each runner counts: both reworded. Low: a report with no source file passed as a report; `readTotals` now treats it as missing. Impact check of the fixes: searched every tracked file for the old directory path and for `../coverage/run` (none left); `ci_paths.py`, its test, the root `coverage` script, the test's `require` and the plan files follow the rename; `readTotals` is read by `main` and the test only, and an empty report now takes the existing no-report path in the table and the exit code.

- **2026-12-15T12:55+11:00, PR-A round 3 (GPT-6.2 Sol, `be3efe85b`):** four blocking findings, all design or guide wording looser than the code, and one Low (a truncated lcov record counted as a file). This is the third round of wording drift, so the design now points to `TESTING.md` for what each runner counts instead of restating it. Code changes: an empty report is removed so its upload step finds no file, and a file counts only once its record is complete. Impact check of the fixes: `lcovTotals` and `readTotals` are read by `main`, `renderSummary` and the test only; both real collectors end every record with `end_of_record` (checked in the reports from the full run, where the record count equals the `SF` count for all five suites); the removal happens only on the no-report path, before the table is built, and the upload steps run after the command.

- **2026-12-15T13:02+11:00, PR-A round 4 (GPT-6.2 Sol, `707f38cba`):** no blocking finding. Four Low, left for PR-B so that the reviewed commit stands; they are in the open items. After the round, `main` moved and the pull request conflicted in the root `package.json`, where both sides added a script. The merge `1b7b45123` keeps both; the difference from `main` is unchanged from the reviewed commit (23 files, 1,184 added lines), and the CI script tests, tooling suite and lint checks were rerun on the merged tree.

- **2026-12-18T14:30+11:00, PR-B adversarial pass and impact check before round 1 (by the author).**
  - What the change does: reads `TEST_COVERAGE_KINDS` once; gates every measuring run on it; adds the two tier levels, their jobs and flags; gives the collector the `off` outcome and the unknown-word failure.
  - Readers of what changed, by `git grep -n "MEASURED\|measuredLevels\|LEVEL_NAMES" -- tooling`: `collect.cjs`, `run.cjs` and `vitest-projects.cjs` (changed here), and `coverage-report.cjs`, which reads the unit and other levels by name and is unaffected. Callers of the two test workflows, by `git grep -n "uses: ./.github/workflows/"`: `ci.yml`, which hands on the list, and `tier-baseline.yml`, which hands on none and so measures nothing. Readers of the shard matrix rows: `test_shard_rollups.py` and `test_ci_paths.py` (both extended) and `node-collection.cjs`, which reads `shard:` alone. Readers of artifacts: `tier_reports.py` matches `intake-shard-(pg|process)-N`, which the new `coverage-part-intake-…` names do not.
  - Tried: an unset variable, an empty-looking one, `none`, a mistyped word alone and beside real ones, mixed case and newlines; a list that is not JSON, or holds a stranger, handed to the collector; a caller that hands on no list; a tier baseline with the kind on; a report left by a switched-off kind, whole or one shard's part; every kind off; `unit` off, for the written-lines note; the inline directory names in the packages job with the kind off, which give the run an empty name; `pnpm coverage` locally, which must not try a tier.
  - Found and folded in: the collector's choice of `off` over a job's outcome was inside `main` and untested, so it is now `levelOutcome` with its own test.
  - Left: a child process a functional test starts inherits `TEST_COVERAGE_DIR`. Nothing reads it there today; the tier is off by default.
  - Checks on the working tree: `pnpm test:tooling` 57 of 57 files, 0 failed; the CI script tests OK (10 skipped); `pnpm lint:tooling`, `pnpm lint:tests`, `pnpm lint:unused`, `pnpm lint:markdown`, `pnpm format:check` and `pnpm test:obligations` passed; `openspec validate add-test-coverage --strict` valid.

- **2026-12-18T14:35+11:00, PR-B review round 1 (GPT-6.2 Sol, `59b5679d8`):** no blocking finding. Three earlier attempts returned nothing, because the reviewer stopped without reading the checkout; the fourth read it. Two Low:
  - The design said `none` switches every kind off, and `none, unit` measures unit: the design and `TESTING.md` now say `none` does so only by itself. Wording only, so there is no reader to check.
  - A report that is empty or cut short, left by a switched-off level, counts as no report, so the stray-report failure misses it. Left: it needs a damaged file from a run that was given no directory. It is in the open items.
  - The reviewer read the Actions expressions against GitHub's documented syntax and did not run them. Task 4.6 reads the first run.

- **2026-12-18T14:51+11:00, task 4.6 (PR-B):** read from CI run 50218511739 on `7b6f220d5`, with the variable unset.
  - `Changed paths` printed "Coverage is measured for: unit, other, integration (the default, TEST_COVERAGE_KINDS is not set)."
  - Every job passed. The integration shards took 208, 366, 424 and 597 seconds measured, against 192, 301, 372 and 532 in run 50212781599, which did not measure: 8 to 22 percent longer, inside the 20-minute limit. The functional shards did not measure and kept no coverage artifact.
  - Four artifacts `coverage-part-intake-integration-shard-1` to `-4` were kept, and the `Coverage` job downloaded eight in all.
  - Its summary: `Measured kinds: unit, other, integration (TEST_COVERAGE_KINDS).`, a row `intake-server | integration | passed | 656 | 62.2% (21615/34744)`, the intake server at 72.3% of lines over its levels (28.8% at the unit level alone), and `Switched off: intake-server (functional).`
  - Not shown on CI: a run with the variable set. The parser and the collector hold those cases in tests.

## First coverage run

- **2026-12-15T13:28+11:00, task 2.5 (PR-A):** read from CI run 49444196626 on the pull request's merge with `main`.
  - `Coverage / Frontend` (about 6 minutes), `Coverage / Intake packages` (about 5 minutes) and `Coverage / Report` all passed. The pull request had produced no checks at first: it conflicted with `main`, and GitHub starts no `pull_request` run for a conflicting branch.
  - Line figures: frontend 90.9% (594 files), contracts 81.4%, test-kit 91.3%, media-decoder 98.3%, intake-server 49.8% (461 files). The intake-server suite failed under coverage, as expected of some runs: the `raw-output` tests that depend on timing. The job stayed green and its summary names the suite.
  - Artifacts `coverage-frontend` (2.9 MB) and `coverage-intake` (0.35 MB) were kept.
  - Coveralls accepted all five uploads with the workflow's own token and no secret, and the Report job closed build 83697349: 64.2% for the branch, counting branches as well as lines (80,606 of 136,857 lines, 58.9%).
  - Surprise: every upload answered "No Coveralls user is connected to this repo, so Coveralls is not sending commit statuses." Until an admin signs in to Coveralls with GitHub and claims the repository, there is no status and no comment on the pull request.
  - Surprise: Coveralls counts 136,857 relevant lines, and the five reports sum to 143,373. Task 4.1 finds which lines it leaves out.
  - Surprise: the closing call answered `"jobs":0` although the build holds the uploads. Task 4.1 checks whether the flags are listed and carried forward.
  - Coveralls records the pull request's merge commit (`828ed191d`), not the branch head.

- **2026-12-15T14:14+11:00, PR-A2 round 1 (GPT-6.2 Sol, `56a2bcdc5`):** two blocking findings, two Low. The concurrency group in `coverage-main.yml` kept a run in progress but still dropped a queued run when a third push arrived, so a pull request based on that commit had no build to compare with: the group is removed, and each push has its own run. `TESTING.md` promised a report on the pull request without its two conditions (the repository claimed at Coveralls; a build for the base commit): stated. Low: the Markdown example was too broad, and the design's withdrawal step named one caller. Impact check of the fixes: `coverage-main.yml` is read only by its test, which now refuses any concurrency group; searched `TESTING.md` and the plan for "cancel", "latest" and "in progress" and aligned each statement; runs for different commits upload to different Coveralls builds, so parallel runs do not mix.

- **2026-12-15T14:20+11:00, PR-A2 round 2 (GPT-6.2 Sol, `acb789ea3`):** one blocking finding and one Low, both wording. `TESTING.md` implied that a green coverage run leaves a Coveralls build, but every Coveralls step tolerates failure: the guide now says to check Coveralls for the base commit's build. Task 4.1 still pointed at PR-A's runs, which had no base build: it now reads a pull request whose base task 6.4 confirmed. No code changed, so there is no reader to check beyond the two documents.

## Coveralls readings

- **2026-12-27, task 6.4:** the first push to `main` after PR-A2 was its own merge, `b8a6df938` (#896). In CI run 49458546450 `Coverage / Frontend`, `Coverage / Intake packages` and `Coverage / Report` passed. Coveralls build 83698637 is finished for that commit, at 64.2%.

- **2026-12-27, task 6.5:** read from #1441, a ready pull request at `684f80c3c` on base `a3371ae2f`, CI run 51683606233.
  - **Project coverage:** build 83936418 shows 92.47%, over 60,610 of 64,924 lines. Coveralls' percentage counts branches too, so it differs from the `Coverage` job's line figure.
  - **Comparison:** the base has build 83936311, at 92.47%, and Coveralls reports a change of +0.003.
  - **Carried forward:** the run uploaded only `frontend-unit` and `frontend-other` (21,199 of 21,838 lines). The build still holds every suite's lines, so the other suites came from the base.
  - A second case agrees. Run 51674020453 (#1394) uploaded nothing for the frontend because its tests failed. Its build 83935783 has 60,077 of 64,420 lines: the run's own four other suites (39,398 of 43,102) plus the frontend in the base's run (20,679 of 21,318).
  - **Comment and status:** none, on #1441 or #1394. The newest run read, 52047876995 (#1434, 2026-12-27), still answers "No Coveralls user is connected to this repo". The repository has to be claimed in its Coveralls settings.
  - Surprise: a build whose base has no build reports its whole percentage as the change. Build 83968966 says +92.5. Such bases are common, because a later push cancels an earlier run on `main`.
  - The closing call's `"jobs"`, a surprise in the first run, usually counts the flags carried forward, not the uploads: 0 when all 11 flags were uploaded, 9 for #1441 and 2 for the #1394 run above. Run 51612869060 does not fit: nine uploads, and it answered 11.

- **2026-12-27, impact check before the archive:** only plan files change. Searched the repository for `add-test-coverage`: the active readers are BI-066 and BI-067. Their links, and the statements that waited for task 4 to merge, are updated, and plain mentions that need no path. `docs/test-runners.md` already states the claim and base-build conditions, so it is unchanged.

- **2026-12-27, archive review round 1 (GPT-6.2 Sol, `6cf1c5c86`):** three blocking and one Low, all pre-existing statements that this archive made final. Fixed: BI-066 and BI-067 still waited for task 4 to merge; the design said Node packages leave out unloaded files and that the owner had enabled Coveralls; the first run's 64.2% was called a line figure. The fixes change plan text only.

- **2026-12-27, archive review round 2 (GPT-6.2 Sol, `037a9f1eb`):** five more pre-existing statements that no longer match the code, none introduced here. All fixed: this design's withdrawal and failure sections, and BI-066's coverage table, two open items and recommendation. Wording only, so there is no third round.

## Open items

- **For the repository owner:** claim the repository in its Coveralls settings. Until then no pull request gets a status or comment from Coveralls. The figures are on the `Coverage` job's summary and on coveralls.io either way, and [the runner guide](../../../../docs/test-runners.md#coverage) states the condition.
- A damaged report left by a switched-off level is not caught as a stray report (`collect.cjs`, `readPart`). Review round 1, Low; no run can leave one today.
- The functional tier has never run with measurement on in CI. It is off by default; switching `TEST_COVERAGE_KINDS` to include `functional` is the test, and can be undone the same way.
- The design's limits that still stand are in `docs/test-runners.md`.
