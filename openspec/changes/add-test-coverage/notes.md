# Implementation notes

PR-A delivers the local `pnpm coverage` command, the CI coverage jobs and the Coveralls uploads. PR-B (the integration and functional tiers) and the archive remain.

## Changes to the plan

- **2026-12-15T14:07+11:00, task 6 (PR-A2):** added task 6 and PR-A2 ahead of the tier work. After PR-A merged, `main` had no build at Coveralls: the CI run for the merge commit was cancelled by the next push to `main`, and that push's own changed paths selected no coverage job. Without a build on `main`, task 4.1 cannot read a comparison with the base. `coverage-main.yml` now measures every suite on every push to `main`, uncancelled, and `ci.yml` measures pull requests only. PR-A2 also fixes review round 4's four Low findings instead of leaving them for PR-B, since it changes the same files.

- **2026-12-17T19:30+11:00:** the owner asked that coverage be collected in the standard test jobs, with no job running the tests a second time and one coverage job gathering the results. [test-coverage-obligations](../test-coverage-obligations/design.md#coverage-in-the-test-jobs) task 11 delivers that. It replaces this change's `COVERAGE_DIR` clause, `coverage.yml`'s two measuring jobs and `coverage-main.yml` (tasks 1, 2 and 6). Task 4 here is reworded to match: no coverage shards, only the variable set in the existing shards and their levels added to the table of runs.

## Unexpected challenges

- **2026-12-15T12:47+11:00, task 1 (PR-A):** `.prettierignore` has `**/coverage/**`, meant for report output, which also skipped the runner's first directory, `tooling/coverage/`. A local `prettier --check` on it reported success because the file was ignored. The runner lives in `tooling/test-coverage/` instead.

- **2026-12-15T12:16+11:00, task 1 (PR-A):** `tooling/tests/test-scripts.test.mjs` reads every quoted token that starts with `src/` or `tests/` in a test script as a test-file glob, so `--test-coverage-include='src/**'` made it import the `src` directory. The script clauses quote each glob flag whole instead, and the design says so.

- **2026-12-15T12:24+11:00, task 1 (PR-A):** Vitest's `lcov` reporter also writes an HTML report, which duplicated the `html` reporter's. The config uses `lcovonly`.

## Decisions made during implementation

- **2026-12-15T12:05+11:00, task 1 (PR-A):** A run that writes no report fails even with `--tolerate-test-failures`. Rejected: tolerating it too, which would leave a broken coverage setup green.

- **2026-12-15T12:37+11:00, task 2 (PR-A):** The Report job closes the Coveralls build whenever a coverage job was selected, whatever its result. Rejected: closing only when a job succeeded, which left a build open when the only selected job failed after some uploads.

- **2026-12-15T12:37+11:00, task 1 (PR-A):** The runner passes `COVERAGE_DIR` as `../coverage`, relative to each package directory. Rejected: the absolute path, which `sh` would split in a checkout whose path has a space.

## Review rounds

- **2026-12-15T12:37+11:00, PR-A round 1 (GPT-6.2 Sol, `e0d986c75`):** three blocking findings, all documentation that did not match the code (a missing report fails the job; coverage runs only for path-selected groups; figures from a failed run are incomplete, not merely low), and one Low finding (an unquoted `$COVERAGE_DIR` splits on a space in the checkout path). All four fixed; the first also changed the Report job's condition as recorded above. Impact check of the fixes: the four Node `test` scripts are the only readers of `COVERAGE_DIR`, and each runs in its package directory under `pnpm --filter`, checked by running two suites; the Report condition is read by `test_changes_code.py`, updated to three `!inputs.draft` uses; searched `coverage.yml`, `TESTING.md` and the design for every statement about a failed or missing suite and aligned each.

- **2026-12-15T12:47+11:00, PR-A round 2 (GPT-6.2 Sol, `d6c35d2d2`):** three blocking findings and one Low. `.prettierignore` skips every `coverage` directory, so the runner in `tooling/coverage/` was never format-checked: the directory is now `tooling/test-coverage/`, and the file was formatted. The design still said the tolerate flag always exits zero, and `TESTING.md` overstated which files each runner counts: both reworded. Low: a report with no source file passed as a report; `readTotals` now treats it as missing. Impact check of the fixes: searched every tracked file for the old directory path and for `../coverage/run` (none left); `ci_paths.py`, its test, the root `coverage` script, the test's `require` and the plan files follow the rename; `readTotals` is read by `main` and the test only, and an empty report now takes the existing no-report path in the table and the exit code.

- **2026-12-15T12:55+11:00, PR-A round 3 (GPT-6.2 Sol, `be3efe85b`):** four blocking findings, all design or guide wording looser than the code, and one Low (a truncated lcov record counted as a file). This is the third round of wording drift, so the design now points to `TESTING.md` for what each runner counts instead of restating it. Code changes: an empty report is removed so its upload step finds no file, and a file counts only once its record is complete. Impact check of the fixes: `lcovTotals` and `readTotals` are read by `main`, `renderSummary` and the test only; both real collectors end every record with `end_of_record` (checked in the reports from the full run, where the record count equals the `SF` count for all five suites); the removal happens only on the no-report path, before the table is built, and the upload steps run after the command.

- **2026-12-15T13:02+11:00, PR-A round 4 (GPT-6.2 Sol, `707f38cba`):** no blocking finding. Four Low, left for PR-B so that the reviewed commit stands; they are in the open items. After the round, `main` moved and the pull request conflicted in the root `package.json`, where both sides added a script. The merge `1b7b45123` keeps both; the difference from `main` is unchanged from the reviewed commit (23 files, 1,184 added lines), and the CI script tests, tooling suite and lint checks were rerun on the merged tree.

## First coverage run

- **2026-12-15T13:28+11:00, task 2.5 (PR-A):** read from CI run 49444196626 on the pull request's merge with `main`.
  - `Coverage / Frontend` (about 6 minutes), `Coverage / Intake packages` (about 5 minutes) and `Coverage / Report` all passed. The pull request had produced no checks at first: it conflicted with `main`, and GitHub starts no `pull_request` run for a conflicting branch.
  - Line figures: frontend 90.9% (594 files), contracts 81.4%, test-kit 91.3%, media-decoder 98.3%, intake-server 49.8% (461 files). The intake-server suite failed under coverage, as expected of some runs: the `raw-output` tests that depend on timing. The job stayed green and its summary names the suite.
  - Artifacts `coverage-frontend` (2.9 MB) and `coverage-intake` (0.35 MB) were kept.
  - Coveralls accepted all five uploads with the workflow's own token and no secret, and the Report job closed build 83697349: 64.2% of lines (80,606 of 136,857) for the branch.
  - Surprise: every upload answered "No Coveralls user is connected to this repo, so Coveralls is not sending commit statuses." Until an admin signs in to Coveralls with GitHub and claims the repository, there is no status and no comment on the pull request.
  - Surprise: Coveralls counts 136,857 relevant lines, and the five reports sum to 143,373. Task 4.1 finds which lines it leaves out.
  - Surprise: the closing call answered `"jobs":0` although the build holds the uploads. Task 4.1 checks whether the flags are listed and carried forward.
  - Coveralls records the pull request's merge commit (`828ed191d`), not the branch head.

- **2026-12-15T14:14+11:00, PR-A2 round 1 (GPT-6.2 Sol, `56a2bcdc5`):** two blocking findings, two Low. The concurrency group in `coverage-main.yml` kept a run in progress but still dropped a queued run when a third push arrived, so a pull request based on that commit had no build to compare with: the group is removed, and each push has its own run. `TESTING.md` promised a report on the pull request without its two conditions (the repository claimed at Coveralls; a build for the base commit): stated. Low: the Markdown example was too broad, and the design's withdrawal step named one caller. Impact check of the fixes: `coverage-main.yml` is read only by its test, which now refuses any concurrency group; searched `TESTING.md` and the plan for "cancel", "latest" and "in progress" and aligned each statement; runs for different commits upload to different Coveralls builds, so parallel runs do not mix.

- **2026-12-15T14:20+11:00, PR-A2 round 2 (GPT-6.2 Sol, `acb789ea3`):** one blocking finding and one Low, both wording. `TESTING.md` implied that a green coverage run leaves a Coveralls build, but every Coveralls step tolerates failure: the guide now says to check Coveralls for the base commit's build. Task 4.1 still pointed at PR-A's runs, which had no base build: it now reads a pull request whose base task 6.4 confirmed. No code changed, so there is no reader to check beyond the two documents.

## Open items

- Coveralls sends nothing to a pull request until the repository is claimed there (see the first coverage run). Its comment, its base comparison and carried-forward flags are still unread; task 4.1 reads them.
- Whether Coveralls now reports on pull requests, after the owner signed in, is unread until the next coverage run on a ready pull request. Task 4.1 reads it.
- The design's limits (Node packages count only loaded files; no HTML report for Node packages) stand and are stated in `TESTING.md`.
