# Implementation notes

The plan is in review. Task 1's investigation has started; no code has changed.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-19T17:15+11:00, task 1:** The suspected cause of the \~4.5 s per turn-running case was `DROP DATABASE` waiting up to 5 s for a lingering session. Timing the drop in `operator-retirement.integration` showed 5–40 ms, so that cause is ruled out. The measured costs are instead the session tool server's `close()` (0.6–2.6 s per case) and `GET /batches/:id/processing` (0.7–1.2 s on every call for a one-lot batch). Template formation (6.8–7.1 s) is paid once per process and option key, as designed.
- **2026-12-19T17:15+11:00, task 1:** Calling `scripts/run-test-files.cjs` directly on an integration file fails at Vitest startup with `code.charCodeAt is not a function`, which hides the real error (missing test database settings). Run single PG files through `pnpm db:intake test:files <file>`, which supplies them.

## Decisions made during implementation

None.

## Open items

None yet.
