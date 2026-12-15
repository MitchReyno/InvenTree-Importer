# Implementation notes

PR-A delivers the local `pnpm coverage` command, the CI coverage jobs and the Coveralls uploads. PR-B (the integration and functional tiers) and the archive remain.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-15T12:16+11:00, task 1 (PR-A):** `tooling/tests/test-scripts.test.mjs` reads every quoted token that starts with `src/` or `tests/` in a test script as a test-file glob, so `--test-coverage-include='src/**'` made it import the `src` directory. The script clauses quote each glob flag whole instead, and the design says so.
- **2026-12-15T12:24+11:00, task 1 (PR-A):** Vitest's `lcov` reporter also writes an HTML report, which duplicated the `html` reporter's. The config uses `lcovonly`.

## Decisions made during implementation

- **2026-12-15T12:05+11:00, task 1 (PR-A):** A run that writes no report fails even with `--tolerate-test-failures`. Rejected: tolerating it too, which would leave a broken coverage setup green.

- **2026-12-15T12:52+11:00, task 2 (PR-A):** The Report job closes the Coveralls build whenever a coverage job was selected, whatever its result. Rejected: closing only when a job succeeded, which left a build open when the only selected job failed after some uploads.
- **2026-12-15T12:52+11:00, task 1 (PR-A):** The runner passes `COVERAGE_DIR` as `../coverage`, relative to each package directory. Rejected: the absolute path, which `sh` would split in a checkout whose path has a space.

## Review rounds

- **2026-12-15T12:52+11:00, PR-A round 1 (GPT-6.2 Sol, `e0d986c75`):** three blocking findings, all documentation that did not match the code (a missing report fails the job; coverage runs only for path-selected groups; figures from a failed run are incomplete, not merely low), and one Low finding (an unquoted `$COVERAGE_DIR` splits on a space in the checkout path). All four fixed; the first also changed the Report job's condition as recorded above. Impact check of the fixes: the four Node `test` scripts are the only readers of `COVERAGE_DIR`, and each runs in its package directory under `pnpm --filter`, checked by running two suites; the Report condition is read by `test_changes_code.py`, updated to three `!inputs.draft` uses; searched `coverage.yml`, `TESTING.md` and the design for every statement about a failed or missing suite and aligned each.

## Open items

- The Coveralls unknowns in the design's risks are unanswered until the first real runs; task 4.1 reads them.
- The design's limits (Node packages count only loaded files; no HTML report for Node packages) stand and are stated in `TESTING.md`.
