# Implementation and delivery tasks

## Plan context

- Change name: `bi-078-split-session-bridge-by-service` (appears in every delivering branch and commit/PR subject).
- Related changes: `bi-077-move-agent-profiles-to-stage-inputs` (before PR-C) and `bi-011-remove-unused-legacy-code` PR-C and PR-F (before PR-B; its PR-A has merged), `bi-034-catch-version-skew-early` PR-C1 and PR-C2 and `bi-032-name-agent-failure-causes` task 6 (whichever lands second rebases), `bi-036-prepared-vm-guests` (builds on the turn-lane unit).
- Artifacts: [proposal](proposal.md), [design](design.md); `skip_specs: true` (behaviour-preserving refactor).
- Reuse decision: move existing code into classes beside `LaneOffers` and `StartupGate`; no new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                                   | Prerequisites                                               |
| ---- | ---------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1    | Refactor         | Limits, peer bookkeeping and the status, catalogue and command services are their own modules with unit tests | None (BI-011 PR-A merged as #1144) |
| 2    | Refactor         | Greeting dispatch and turn lanes are their own modules with unit tests (pending Mitch's decision on the smaller option) | Task 1; BI-011 PR-C and PR-F and BI-077's bridge retirement PR merged                         |
| 3    | Refactor         | One-turn running is its own module (pending the same decision)                            | Task 2; BI-077's bridge retirement PR and BI-011 PR-F merged                       |
| 4    | Sync and archive | Change archived                                                                           | Every other PR merged                                       |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage     | Why this boundary is sensible                                                 | Prerequisites and merge order       | Base, branch and subject                                                                                                                                              | Verification and merge gates                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | `bridge/limits.ts`, `bridge/peers.ts` and the three service units, with the TLS handler calling them                                         | Task 1                      | Code no pending change touches; can start now                                 | None                                | Base `main`; branch `refactor/bi-078-split-session-bridge-by-service-services`; subject `refactor(bi-078-split-session-bridge-by-service): give each guest service its own unit` | Fast suite, typecheck, readability lint, format check, `pnpm test:obligations`; the policy, status, catalogue and credential command functional files locally; review; green CI |
| PR-B   | Greeting dispatch, `bridge/lane-routing.ts` and `bridge/turn-lanes.ts`                                                                          | Task 2                      | Turn admission and lanes, once BI-011 has removed the plain lane and moved the lane constant | PR-A merged; BI-011 PR-C and PR-F and BI-077's bridge retirement PR merged | Base `main`; branch `refactor/bi-078-split-session-bridge-by-service-lanes`; subject `refactor(bi-078-split-session-bridge-by-service): move greeting classification and turn lanes out of the closure` | As PR-A, plus the lane, lane-sequence, deadlines, turn-capacity, stale-slots and cancellation functional files locally |
| PR-C   | `bridge/turn-run.ts`, the slim composition, docs                                                                          | Task 3                      | One turn's code, after BI-077's bridge retirement PR changes the synthetic tool path                        | PR-B merged; BI-077's bridge retirement PR merged          | Base `main`; branch `refactor/bi-078-split-session-bridge-by-service-turns`; subject `refactor(bi-078-split-session-bridge-by-service): run one turn in its own unit` | As PR-A, plus the functional files task 3.1 derives (after BI-077 they include `shared-vm-ask-resume`, which replaces the synthetic-failure scenario; it runs on a paired VM through BI-077's smoke mode, and the PR reports it as skipped, not passed, when no paired VM is available); docs check |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 4                      | Closes the change once all delivered work has merged                         | Every other bundle merged           | Base `main`; branch `docs/bi-078-split-session-bridge-by-service-archive`; subject `docs(bi-078-split-session-bridge-by-service): sync specs and archive`                        | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                 |

## 1. Limits, peer bookkeeping and the three guest services

- PR delivery: PR-A.

- Outcome: `bridge/limits.ts` holds every allowance and `MAX_PEERS`. `bridge/peers.ts` owns `connected`, the close cleanup and `vmReachable()`. Each service module owns its peers, allowance, borrowed count, outdated mark and answers. `serviceProvider` is in `bridge/greeting.ts`. `startSessionBridge` returns the services' `providerStatus`, `modelCatalog` and `credentialCommand`.

- Scope and approach:
  - Follow the design's module table and invariants. The TLS handler keeps its inline checks and `refuseOutdatedPeer`, which calls the service's `markOutdated`.
  - Both the status and command services receive the shared observation factory.
  - The turn sets still in the closure register their cleanup from `coordinator.ts` until PR-B, inside the same single close listener.
  - Split the `clock-rule.json` entry as the timer audit requires.
  - Open TODOs move with their code.

- Prerequisites: none.

- Acceptance: the service functional suites pass unchanged. Each service's unit test covers its allowance, its absent answers as the design's table gives them, the outdated mark set and cleared, a peer closed mid-read, and, for status and commands, the observation factory called. `BridgePeers`'s test covers the single cleanup.

- TDD approach: characterization. Unit tests on loopback TCP with fake guests, passing on the first commit of the move; show one discriminates by changing one allowance, then restore it from a backup.

- Verification: `pnpm test:intake:unit`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`, the clock audit, and the functional files task 1.1 lists, through `pnpm db:intake test:files`.

- Risks and decisions: none beyond the design's.

- [ ] 1.1 Derive the moved bodies' free variables, reassigned bindings, throws, listeners, timer calls, imports and importers, and the tests that reach (import-graph closure plus process-launch search; obligations decide registrations only) them, with the tools in the design's "Derived, not planned". Record them in `notes.md`, compare them with the design's invariants and dependency direction, and record any departure. Stop and return to design on any of the stop conditions there.

- [ ] 1.2 Move the limits and peer bookkeeping, with `peers.test.ts`.

- [ ] 1.3 Move `serviceProvider` and the three services, each with its unit test.

- [ ] 1.4 Check with `git diff --color-moved` that moved bodies are unchanged except where the design exempts them; run every check in the verification list and put the results on the PR.

## 2. Greeting dispatch and turn lanes

- PR delivery: PR-B. Subject to Mitch's decision on the smaller option (design, Alternatives).

- Outcome: `classifyGreeting` decides only the service-or-turn branch. `TurnLanes.admitTurn` runs the turn steps in today's order with the waiter snapshotted before the greeting is read. `bridge/turn-lanes.ts` owns the turn state the design lists. Shared pure route helpers move to `bridge/lane-routing.ts`.

- Scope and approach:
  - Follow the design's invariants: greeting order and reservation, and reassigned bindings. `vmMemory` and `loggedCapacity` are written directly by `TurnLanes`.
  - `noteOutdatedLane` moves unchanged.
  - Register no obligation a new file does not owe.

- Prerequisites: task 1; BI-011 PR-C and PR-F and BI-077's bridge retirement PR merged.

- Acceptance:
  - Every refusal, its precedence and the reservation a refused greeting holds are unchanged.
  - The capacity sequence 1, 3, 1 from `coordinator.turn-capacity` still holds.
  - The design's PR-B unit tests pass.

- TDD approach: characterization. Write the dispatch and refusal tables from the derivation of today's handler, then move.

- Verification: as task 1, with the lane and turn-capacity functional files task 2.1 lists.

- Risks and decisions: if BI-034 PR-C1 or PR-C2 is in progress, let it merge first.

- [ ] 2.1 Confirm the prerequisites have merged. Derive the moved bodies' free variables, reassigned bindings, throws, listeners, timer calls, imports and importers, and the tests that reach (import-graph closure plus process-launch search; obligations decide registrations only) them, with the tools in the design's "Derived, not planned". Record them in `notes.md`, compare them with the design's invariants and dependency direction, and record any departure. Stop and return to design on any of the stop conditions there.

- [ ] 2.2 Write the dispatch and refusal tables; move the dispatch.

- [ ] 2.3 Move the turn lanes and write `turn-lanes.test.ts`.

- [ ] 2.4 Run every check in the verification list and put the results on the PR.

## 3. One turn

- PR delivery: PR-C. Subject to Mitch's decision on the smaller option.

- Outcome: `bridge/turn-run.ts` runs one turn and backs the `driver`. `coordinator.ts` keeps pairing, the TLS server, composition and the returned object.

- Scope and approach:
  - Make a verbatim move of `runTurn` and the driver.
  - Update `intake-server/src/agents/ARCHITECTURE.md`, `worker.md` and `credentials.md` where they describe the coordinator, and `docs/tech-debt.md`'s entry.

- Prerequisites: task 2; BI-077's bridge retirement PR and BI-011 PR-F merged; BI-034 PR-C2 and BI-032 task 6 merged or not started.

- Acceptance: every functional file task 3.1 lists passes unchanged, including both `shared-vm-raw-output` files. Task 3.1 marks which files need a paired VM; any that skip are reported as skipped, with the smoke run that qualifies them if Mitch requires one.

- TDD approach: characterization; the functional files are the evidence, and written composition code gets a unit test.

- Verification: as task 1, plus `pnpm docs:check`.

- Risks and decisions: none beyond the design's.

- [ ] 3.1 Confirm the prerequisites. Derive the moved bodies' free variables, reassigned bindings, throws, listeners, timer calls, imports and importers, and the tests that reach (import-graph closure plus process-launch search; obligations decide registrations only) them, with the tools in the design's "Derived, not planned". Record them in `notes.md`, compare them with the design's invariants and dependency direction, and record any departure. Stop and return to design on any of the stop conditions there.

- [ ] 3.2 Move `runTurn` and the driver; update the docs named in the scope.

- [ ] 3.3 Run every check in the verification list and put the results on the PR.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. It declares `skip_specs: true`, so there are no delta specs to sync. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-078-split-session-bridge-by-service`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 4.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 4.2 Run `pnpm openspec:overlap --change bi-078-split-session-bridge-by-service` (`skip_specs: true`: no delta specs to sync).

- [ ] 4.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
