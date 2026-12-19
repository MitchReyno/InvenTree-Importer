# Implementation notes

The plan is in review. Task 1's investigation has started; no code has changed.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-19T17:15+11:00, task 1:** The suspected cause of the \~4.5 s per turn-running case was `DROP DATABASE` waiting up to 5 s for a lingering session. Timing the drop in `operator-retirement.integration` showed 5–40 ms, so that cause is ruled out. The measured costs are instead the session tool server's `close()` (0.6–2.6 s per case) and `GET /batches/:id/processing` (0.7–1.2 s on every call for a one-lot batch). Template formation (6.8–7.1 s) is paid once per process and option key, as designed.
- **2026-12-19T17:15+11:00, task 1:** Calling `scripts/run-test-files.cjs` directly on an integration file fails at Vitest startup with `code.charCodeAt is not a function`, which hides the real error (missing test database settings). Run single PG files through `pnpm db:intake test:files <file>`, which supplies them.

## Decisions made during implementation

None.

## Plan review

### Round 1 (GPT-6.2 Sol via Codex, plan commit `8c8cf678`)

Bar: a claim the code or rules contradict; a task that would remove the last seam test, leave a process flow without a functional test, break the guard or obligations check; an inconsistency that would mislead implementation; a planning-guide violation.

Six blocking findings, all accepted and fixed:

1. Send-gate's event pairs left CI with no Deep run. Send-gate joins the Deep matrix (D7, task 8.2).
2. D7 let a Deep count drop below the approved floor on timeout. A slow job is now split or given a longer timeout; a lower count needs a new decision.
3. Task 4 moved the child cases the flow table said stayed. The table now names the one child case `stage-preparation.functional` and `record-effects.functional` each keep, and `manual.functional`'s two dispatch cases are no longer moved.
4. The design said Deep failures open issues; `deep.yml:5` says they open nothing. Task 8 adds a step that comments failures on a "Nightly Deep failures" tracking issue, triaged into known issues by the usual rules (a workflow can't set a known issue's type and Priority).
5. `stop-report` has three process cases, not two. All three are kept.
6. "Every case runs once" conflicted with removing duplicates. The rule now accepts a documented removal naming the kept case that proves the same assertion.

Impact check before round 2: searched the change for `manual.functional`, `dispatch cases`, `known-issue`, `opens nothing`, `nightly`, `two process`, `stop-report` and `runs once`. Every match now agrees with the fixes; task 2's test approach was the one sibling that still said "runs once" and was aligned. The tracking-issue step is new scope, recorded as an assumption in the proposal.

## Open items

None yet.
