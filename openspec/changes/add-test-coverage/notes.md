# Implementation notes

PR-A delivers the local `pnpm coverage` command, the CI coverage jobs and the Coveralls uploads. PR-B (the integration and functional tiers) and the archive remain.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-15T12:16+11:00, task 1 (PR-A):** `tooling/tests/test-scripts.test.mjs` reads every quoted token that starts with `src/` or `tests/` in a test script as a test-file glob, so `--test-coverage-include='src/**'` made it import the `src` directory. The script clauses quote each glob flag whole instead, and the design says so.
- **2026-12-15T12:24+11:00, task 1 (PR-A):** Vitest's `lcov` reporter also writes an HTML report, which duplicated the `html` reporter's. The config uses `lcovonly`.

## Decisions made during implementation

- **2026-12-15T12:05+11:00, task 1 (PR-A):** A run that writes no report fails even with `--tolerate-test-failures`. Rejected: tolerating it too, which would leave a broken coverage setup green.

## Open items

- The Coveralls unknowns in the design's risks are unanswered until the first real runs; task 4.1 reads them.
- The design's limits (Node packages count only loaded files; no HTML report for Node packages) stand and are stated in `TESTING.md`.
