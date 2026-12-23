# Implementation and delivery tasks

## Plan context

- Change name: `bi-078-split-session-bridge-by-service` (appears in every delivering branch and commit/PR subject).
- Related changes: `bi-011-remove-unused-legacy-code` (its PR-A has merged). The turn side, which this change no longer moves, waits for `bi-077-move-agent-profiles-to-stage-inputs`, BI-011 PR-C and PR-F, `bi-034-catch-version-skew-early` PR-C1 and PR-C2 and `bi-032-name-agent-failure-causes` task 6.
- Artifacts: [proposal](proposal.md), [design](design.md); `skip_specs: true` (behaviour-preserving refactor).
- Reuse decision: move existing code into classes beside `LaneOffers` and `StartupGate`; no new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                                   | Prerequisites                                               |
| ---- | ---------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1    | Refactor         | Limits, peer bookkeeping and the status, catalogue and command services are their own modules with unit tests | None (BI-011 PR-A merged as #1144) |
| 2    | Sync and archive | Change archived                                                                           | PR-A merged                                                 |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage     | Why this boundary is sensible                                                 | Prerequisites and merge order       | Base, branch and subject                                                                                                                                              | Verification and merge gates                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | `bridge/limits.ts`, `bridge/peers.ts` and the three service units, with the TLS handler calling them                                         | Task 1                      | Code no pending change touches; can start now                                 | None                                | Base `main`; branch `refactor/bi-078-split-session-bridge-by-service-services`; subject `refactor(bi-078-split-session-bridge-by-service): give each guest service its own unit` | Fast suite, typecheck, readability lint, format check, `pnpm test:obligations`; the functional files task 1.1 derives, locally; docs check; review; green CI |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 2                      | Closes the change once all delivered work has merged                         | PR-A merged                         | Base `main`; branch `docs/bi-078-split-session-bridge-by-service-archive`; subject `docs(bi-078-split-session-bridge-by-service): sync specs and archive`                        | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                 |

## 1. Limits, peer bookkeeping and the three guest services

- PR delivery: PR-A.

- Outcome: `bridge/limits.ts` holds every allowance and `MAX_PEERS`. `bridge/peers.ts` owns `connected`, the close cleanup and `vmReachable()`. Each service module owns its peers, allowance, borrowed count, outdated mark and answers. `serviceProvider` is in `bridge/greeting.ts`. `startSessionBridge` returns the services' `providerStatus`, `modelCatalog` and `credentialCommand`.

- Scope and approach:
  - Follow the design's module table and invariants. The TLS handler keeps its inline checks and `refuseOutdatedPeer`, which calls the service's `markOutdated`.
  - Both the status and command services receive the shared observation factory.
  - The turn sets stay in the closure, and `coordinator.ts` registers their cleanup inside the same single close listener.
  - Update `intake-server/src/agents/ARCHITECTURE.md`, `worker.md` and `credentials.md` where they describe the service code, and update [#1190](https://github.com/MitchReyno/InvenTree-Importer/issues/1190) after the merge: the guest services are split; turn lanes and turn running remain in `coordinator.ts`.
  - Split the `clock-rule.json` entry as the timer audit requires.
  - Open TODOs move with their code.

- Prerequisites: none.

- Acceptance: the service functional suites pass unchanged. Each service's unit test covers its allowance, its absent answers as the design's table gives them, the outdated mark set and cleared, a peer closed mid-read, and, for status and commands, the observation factory called. `BridgePeers`'s test covers the single cleanup.

- TDD approach: characterization. Unit tests on loopback TCP with fake guests, passing on the first commit of the move; show one discriminates by changing one allowance, then restore it from a backup.

- Verification: `pnpm test:intake:unit`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`, the clock audit, `pnpm docs:check`, and the functional files task 1.1 lists, through `pnpm db:intake test:files`.

- Risks and decisions: none beyond the design's.

- [ ] 1.1 Derive the moved bodies' free variables, reassigned bindings, throws, listeners, timer calls, imports and importers, and the tests that reach (import-graph closure plus process-launch search; obligations decide registrations only) them, with the tools in the design's "Derived, not planned". Record them in `notes.md`, compare them with the design's invariants and dependency direction, and record any departure. Stop and return to design on any of the stop conditions there.

- [ ] 1.2 Move the limits and peer bookkeeping, with `peers.test.ts`.

- [ ] 1.3 Move `serviceProvider` and the three services, each with its unit test; update the docs named in the scope.

- [ ] 1.4 Check with `git diff --color-moved` that moved bodies are unchanged; run every check in the verification list and put the results on the PR.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. It declares `skip_specs: true`, so there are no delta specs to sync. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: task 1 is complete and PR-A has merged.

- Verification: `pnpm openspec:overlap --change bi-078-split-session-bridge-by-service`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 2.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 2.2 Run `pnpm openspec:overlap --change bi-078-split-session-bridge-by-service` (`skip_specs: true`: no delta specs to sync).

- [ ] 2.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
