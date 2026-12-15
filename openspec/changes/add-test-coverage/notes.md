# Implementation notes

PR-A delivers the local `pnpm coverage` command, the CI coverage jobs and the Coveralls uploads. PR-B (the integration and functional tiers) and the archive remain.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-15T13:10+11:00, task 1 (PR-A):** `.prettierignore` has `**/coverage/**`, meant for report output, which also skipped the runner's first directory, `tooling/coverage/`. A local `prettier --check` on it reported success because the file was ignored. The runner lives in `tooling/test-coverage/` instead.

- **2026-12-15T12:16+11:00, task 1 (PR-A):** `tooling/tests/test-scripts.test.mjs` reads every quoted token that starts with `src/` or `tests/` in a test script as a test-file glob, so `--test-coverage-include='src/**'` made it import the `src` directory. The script clauses quote each glob flag whole instead, and the design says so.
- **2026-12-15T12:24+11:00, task 1 (PR-A):** Vitest's `lcov` reporter also writes an HTML report, which duplicated the `html` reporter's. The config uses `lcovonly`.

## Decisions made during implementation

- **2026-12-15T12:05+11:00, task 1 (PR-A):** A run that writes no report fails even with `--tolerate-test-failures`. Rejected: tolerating it too, which would leave a broken coverage setup green.

- **2026-12-15T12:52+11:00, task 2 (PR-A):** The Report job closes the Coveralls build whenever a coverage job was selected, whatever its result. Rejected: closing only when a job succeeded, which left a build open when the only selected job failed after some uploads.
- **2026-12-15T12:52+11:00, task 1 (PR-A):** The runner passes `COVERAGE_DIR` as `../coverage`, relative to each package directory. Rejected: the absolute path, which `sh` would split in a checkout whose path has a space.

## Review rounds

- **2026-12-15T12:52+11:00, PR-A round 1 (GPT-6.2 Sol, `e0d986c75`):** three blocking findings, all documentation that did not match the code (a missing report fails the job; coverage runs only for path-selected groups; figures from a failed run are incomplete, not merely low), and one Low finding (an unquoted `$COVERAGE_DIR` splits on a space in the checkout path). All four fixed; the first also changed the Report job's condition as recorded above. Impact check of the fixes: the four Node `test` scripts are the only readers of `COVERAGE_DIR`, and each runs in its package directory under `pnpm --filter`, checked by running two suites; the Report condition is read by `test_changes_code.py`, updated to three `!inputs.draft` uses; searched `coverage.yml`, `TESTING.md` and the design for every statement about a failed or missing suite and aligned each.

- **2026-12-15T13:10+11:00, PR-A round 2 (GPT-6.2 Sol, `d6c35d2d2`):** three blocking findings and one Low. `.prettierignore` skips every `coverage` directory, so the runner in `tooling/coverage/` was never format-checked: the directory is now `tooling/test-coverage/`, and the file was formatted. The design still said the tolerate flag always exits zero, and `TESTING.md` overstated which files each runner counts: both reworded. Low: a report with no source file passed as a report; `readTotals` now treats it as missing. Impact check of the fixes: searched every tracked file for the old directory path and for `../coverage/run` (none left); `ci_paths.py`, its test, the root `coverage` script, the test's `require` and the plan files follow the rename; `readTotals` is read by `main` and the test only, and an empty report now takes the existing no-report path in the table and the exit code.

- **2026-12-15T13:28+11:00, PR-A round 3 (GPT-6.2 Sol, `be3efe85b`):** four blocking findings, all design or guide wording looser than the code, and one Low (a truncated lcov record counted as a file). This is the third round of wording drift, so the design now points to `TESTING.md` for what each runner counts instead of restating it. Code changes: an empty report is removed so its upload step finds no file, and a file counts only once its record is complete. Impact check of the fixes: `lcovTotals` and `readTotals` are read by `main`, `renderSummary` and the test only; both real collectors end every record with `end_of_record` (checked in the reports from the full run, where the record count equals the `SF` count for all five suites); the removal happens only on the no-report path, before the table is built, and the upload steps run after the command.

## Open items

- The Coveralls unknowns in the design's risks are unanswered until the first real runs; task 4.1 reads them.
- The design's limits (Node packages count only loaded files; no HTML report for Node packages) stand and are stated in `TESTING.md`.
