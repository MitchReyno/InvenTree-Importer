# Implementation and delivery tasks

## Plan context

- Change name: `bi-080-split-session-turn-and-worker-start` (appears in every delivering branch and commit/PR subject).
- Related changes: `bi-031-explicit-agent-turn-state` PR-D and PR-E (land first), `bi-077-move-agent-profiles-to-stage-inputs` (before task 3), `bi-054-read-config-at-the-edges` (separate), `bi-028-push-agent-activity-live`, `bi-072-notify-sessions-of-overrides` and `revalidate-stale-lots-in-session` (whichever lands second rebases).
- Artifacts: [proposal](proposal.md), [design](design.md); `skip_specs: true` (behaviour-preserving refactor).
- Reuse decision: named steps over BI-031's settlement module; a pure config parse; no new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                         | Prerequisites                          |
| ---- | ---------------- | --------------------------------------------------------------- | -------------------------------------- |
| 1    | Refactor         | The claim is its own step with a typed outcome                  | BI-031 PR-D and PR-E, and BI-077, merged |
| 2    | Refactor         | Controls, send gate, drive and settle are named steps; `TurnProgress` | Task 1                          |
| 3    | Refactor         | `readSessionWorkerConfig` and `main` as ordered phases          | BI-077 merged (independent of 1 and 2) |
| 4    | Sync and archive | Change archived                                                 | Every other PR merged                  |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                              | Prerequisites and merge order    | Base, branch and subject                                                                                                                                   | Verification and merge gates                                                                                                               |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | The turn's steps                                                                                                          | Tasks 1 and 2           | One function's split, reviewed against one set of PG tests                | BI-031 PR-D and PR-E, and BI-077, merged | Base `main`; branch `refactor/bi-080-split-session-turn-and-worker-start-turn`; subject `refactor(bi-080-split-session-turn-and-worker-start): run a session turn as named steps` | Fast suite, typecheck, readability lint, format check, `pnpm test:obligations`; the turn's integration and functional files locally; review; green CI |
| PR-B   | Worker configuration and startup phases                                                                                   | Task 3                  | Independent file and tests; can land before or after PR-A                 | BI-077 merged                    | Base `main`; branch `refactor/bi-080-split-session-turn-and-worker-start-worker`; subject `refactor(bi-080-split-session-turn-and-worker-start): start the session worker in named phases` | As PR-A, plus the worker's functional files locally and `pnpm docs:check`                                                                  |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 4                  | Closes the change once all delivered work has merged                      | Every other bundle merged        | Base `main`; branch `docs/bi-080-split-session-turn-and-worker-start-archive`; subject `docs(bi-080-split-session-turn-and-worker-start): sync specs and archive` | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge               |

## 1. The claim step

- PR delivery: PR-A.

- Outcome: `turn/turn-claim.ts` holds the claim transaction and the bounded slot wait, returning `ClaimedTurn` or a `ClaimOutcome`; `runSessionTurn` maps outcomes as today.

- Scope and approach: verbatim move of the claim closure and wait loop (design, "The turn's steps"); the fence check stays the transaction's first statement.

- Prerequisites: BI-031 PR-D and PR-E, and BI-077, merged.

- Acceptance: the claim and send-gate tests in the design pass unchanged.

- TDD approach: characterization. A unit test of the outcome mapping with a fake pool, written first against today's function; show it discriminates by swapping two outcomes, restoring from a backup.

- Verification: `pnpm test:intake:unit`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`; `pnpm db:intake test:files` on `src/agents/session/session-runner.service.send-gate.integration.test.ts`, `session-continuation.integration.test.ts`, `examine-lead.integration.test.ts` and `src/agents/supervisor-fence.service.integration.test.ts`.

- Risks and decisions: none beyond the design's.

- [ ] 1.1 Confirm BI-031 PR-D and PR-E, and BI-077, have merged; re-measure `runSessionTurn` and update the design's step table if the stages moved.

- [ ] 1.2 Write the outcome-mapping unit test on today's code.

- [ ] 1.3 Move the claim; run the tests above.

## 2. Controls, send gate, drive and settle

- PR delivery: PR-A.

- Outcome: `turn-controls.ts`, `turn-send-gate.ts`, `turn-drive.ts` and `turn-settle.ts` as the design describes; `TurnProgress` replaces the shared `let` bindings; `runSessionTurn` reads as the sequence of steps.

- Scope and approach: verbatim moves; `TODO(#516)` moves with the send gate. Update `intake-server/src/agents/ARCHITECTURE.md` (state machine), `agents/session/README.md` and `docs/tech-debt.md` item 2.

- Prerequisites: task 1.

- Acceptance: every drive and settlement test in the design passes unchanged; the teardown unit test covers each exit path.

- TDD approach: characterization unit tests for teardown and `TurnEnd` inputs with the manual clock, written first.

- Verification: as task 1, plus `startup-timeouts.integration.test.ts`, `session-runner.service.raw-output.integration.test.ts`, `session-runner.service.unknown-input.integration.test.ts`, `src/agents/session-failures.integration.test.ts`, `sessions.service.functional.test.ts` and `src/agents/concurrent-relay-turns.functional.test.ts`; `pnpm docs:check`.

- Risks and decisions: check each `TurnProgress` field's readers against the design's table.

- [ ] 2.1 Write the teardown and turn-end unit tests on today's code.

- [ ] 2.2 Introduce `TurnProgress` and move controls, send gate, drive and settle.

- [ ] 2.3 Update the docs named in the scope.

- [ ] 2.4 Run every check in the verification list and put the results on the PR.

## 3. Worker configuration and startup phases

- PR delivery: PR-B.

- Outcome: `agents/session/worker-config.ts` with `readSessionWorkerConfig(env)` and its unit test; `main` calls the design's phases in today's order with a `WorkerResources` object for shutdown.

- Scope and approach: as the design's worker section. Update `agents/worker.md` if it names moved code.

- Prerequisites: BI-077 merged.

- Acceptance: the worker functional tests pass unchanged; `worker-config.test.ts` covers each setting's default, each refusal and a valid control.

- TDD approach: write `worker-config.test.ts` against today's parsing (by calling the extracted parse with the same inputs `main` uses) before moving the phases.

- Verification: as task 1, plus `tests/agents/session-worker.functional.test.ts`, `session-worker-main.media-removal.functional.test.ts`, `src/agents/stale-slots.functional.test.ts`, `src/agents/step-instructions.functional.test.ts`; `pnpm docs:check`.

- Risks and decisions: startup order is a safety property; review compares the phase order with today's.

- [ ] 3.1 Confirm BI-077 has merged and list `main`'s environment reads.

- [ ] 3.2 Extract `readSessionWorkerConfig` with its unit test.

- [ ] 3.3 Move the startup phases and the shutdown into named functions.

- [ ] 3.4 Run every check in the verification list and put the results on the PR.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. It declares `skip_specs: true`, so there are no delta specs to sync. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-080-split-session-turn-and-worker-start`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 4.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 4.2 Run `pnpm openspec:overlap --change bi-080-split-session-turn-and-worker-start` (`skip_specs: true`: no delta specs to sync).

- [ ] 4.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
