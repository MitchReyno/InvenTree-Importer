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
| 1    | Refactor         | Peer bookkeeping and the status, catalogue and command services are their own modules with unit tests | None (BI-011 PR-A merged as #1144) |
| 2    | Refactor         | Greeting classification and turn lanes are their own modules with unit tests              | Task 1; BI-011 PR-C and PR-F and BI-077's bridge PR merged                         |
| 3    | Refactor         | One-turn running is its own module; `startSessionBridge` only composes                    | Task 2; BI-077's bridge PR merged                                        |
| 4    | Sync and archive | Change archived                                                                           | Every other PR merged                                       |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage     | Why this boundary is sensible                                                 | Prerequisites and merge order       | Base, branch and subject                                                                                                                                              | Verification and merge gates                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | `bridge/peers.ts` and the three service units, with the TLS handler calling them                                         | Task 1                      | Code no pending change touches; can start now                                 | None                                | Base `main`; branch `refactor/bi-078-split-session-bridge-by-service-services`; subject `refactor(bi-078-split-session-bridge-by-service): give each guest service its own unit` | Fast suite, typecheck, readability lint, format check, `pnpm test:obligations`; the policy, status, catalogue and credential command functional files locally; review; green CI |
| PR-B   | `bridge/greeting.ts` and `bridge/turn-lanes.ts`                                                                          | Task 2                      | Turn admission and lanes, once BI-011 has removed the plain lane and moved the lane constant | PR-A merged; BI-011 PR-C and PR-F and BI-077's bridge PR merged | Base `main`; branch `refactor/bi-078-split-session-bridge-by-service-lanes`; subject `refactor(bi-078-split-session-bridge-by-service): move greeting classification and turn lanes out of the closure` | As PR-A, plus the lane, lane-sequence, deadlines, turn-capacity, stale-slots and cancellation functional files locally |
| PR-C   | `bridge/turn-run.ts`, the slim composition, docs                                                                          | Task 3                      | One turn's code, after BI-077's bridge PR changes the synthetic tool path                        | PR-B merged; BI-077's bridge PR merged          | Base `main`; branch `refactor/bi-078-split-session-bridge-by-service-turns`; subject `refactor(bi-078-split-session-bridge-by-service): run one turn in its own unit` | As PR-A, plus the turn-end, raw-output, deliveries, tool-images and synthetic-failure functional files locally; docs check |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 4                      | Closes the change once all delivered work has merged                         | Every other bundle merged           | Base `main`; branch `docs/bi-078-split-session-bridge-by-service-archive`; subject `docs(bi-078-split-session-bridge-by-service): sync specs and archive`                        | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                 |

## 1. Peer bookkeeping and one unit per guest service

- PR delivery: PR-A.

- Outcome: `bridge/peers.ts` owns `connected`, `MAX_PEERS`, the close cleanup and `vmReachable()`. `bridge/status-service.ts`, `bridge/catalog-service.ts` and `bridge/command-service.ts` each own their peers, allowance, borrowed count, outdated mark and answers. `startSessionBridge` returns their `providerStatus`, `modelCatalog` and `credentialCommand`.

- Scope and approach: as the design's module table and "Shared state crosses units only through named methods". Each service keeps its own admission rule. The TLS handler keeps its inline checks and `refuseOutdatedPeer`, which now calls the service's `markOutdated`. Move the pure `serviceProvider` into `bridge/greeting.ts` first (design C). Split `intake-server/clock-rule.json`'s `coordinator.ts` socket-timeout entry as the design's E says. Pass the coordinator's `closing.signal` and `catalogTiming` to the services. The turn sets still in the closure (`turnSockets`, `admittedTurns`, `idle`) register their cleanup with `BridgePeers` from `coordinator.ts` until PR-B moves them, so the close order stays today's. `TODO(#476)`, `TODO(#1002)` and `TODO(#999)` move with their code.

- Prerequisites: none; BI-011 PR-A has merged (#1144).

- Acceptance: the service functional files pass unchanged; each service's unit test covers its allowance, the absent answers exactly as the design's failure-contract table gives them per service (the catalogue answers `unavailable`, not `service_unavailable`, and tests the VM with `connected.size`), the outdated mark set and cleared, and a peer closed mid-read; `peers.test.ts` covers close cleanup order.

- TDD approach: characterization. Unit tests on loopback TCP with fake guests speaking `Frames`, written against the moved code's interface and passing on the first commit of the move. Show one discriminates by changing one allowance, restoring from a backup.

- Verification: `pnpm test:intake:unit`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`; `pnpm db:intake test:files` on `src/agents/shared-vm/shared-vm-policy.functional.test.ts`, `shared-vm-provider-status`, `shared-vm-claude-catalog`, `model-catalog`, `shared-vm-credential-command` and `credential-process` functional files and `src/agents/provider-status.service.functional.test.ts`.

- Risks and decisions: none beyond the design's.

- [ ] 1.1 Re-measure the closure's service code against the design's table.

- [ ] 1.2 Move peer bookkeeping and write `peers.test.ts`.

- [ ] 1.3 Move the status, catalogue and command services, each with its unit test.

- [ ] 1.4 Check with `git diff --color-moved` that moved bodies are unchanged and every TODO kept its ID; run every check in the verification list and put the results on the PR.

## 2. Greeting classification and turn lanes

- PR delivery: PR-B.

- Outcome: `bridge/greeting.ts` classifies a first frame as today's code does; `bridge/turn-lanes.ts` owns the front server, offers, launches, the idle pool, lanes, the startup gate, probes, reap proofs, the outdated-lane report and the VM memory report.

- Scope and approach: as the design's module table; `noteOutdatedLane` moves unchanged; `TODO(#806)` and `TODO(#1000)` move with their code.

- Prerequisites: task 1; BI-011 PR-C (lane family rule) and PR-F (plain provider route) and BI-077's bridge PR merged.

- Acceptance: every refusal code and admission outcome unchanged; `greeting.test.ts` and `turn-lanes.test.ts` cover a turn connection admitted only from its own offer, an outdated lane offer reported, a waiter that leaves, an offer limit, and `turnCapacity()` following the latest admitted greeting.

- TDD approach: characterization. Write `greeting.test.ts` first as a table of greetings with hand-written expected outcomes, each refusal beside an accepted control; it passes before and after the move. Turn-lane tests over loopback TCP with a fake relay offer and fake guest.

- Verification: as task 1, plus `shared-vm-lanes`, `shared-vm-lane-sequence`, `coordinator.deadlines`, `coordinator.turn-capacity`, `concurrent-relay-turns`, `shared-vm-terminal`, `stale-slots` and `tests/agents/shared-vm-cancellation` functional files.

- Risks and decisions: if BI-034 PR-C1 or PR-C2 is in progress, let it merge first. Move the shared route helpers into `bridge/routes.ts` before their consumers (design C), and add a `testedBy` entry for `turn-lanes.ts`.

- [ ] 2.1 Confirm BI-011 PR-C and PR-F have merged and re-measure the greeting dispatch and lane code.

- [ ] 2.2 Write `greeting.test.ts` on today's code; move the classification.

- [ ] 2.3 Move the turn lanes and write `turn-lanes.test.ts`.

- [ ] 2.4 Run every check in the verification list and put the results on the PR.

## 3. One turn

- PR delivery: PR-C.

- Outcome: `bridge/turn-run.ts` runs one turn and backs the `driver`; `coordinator.ts` keeps pairing, the TLS server, composition and the returned object.

- Scope and approach: verbatim move of `runTurn` and the driver; `TODO(#441)` moves with its code. Update `intake-server/src/agents/ARCHITECTURE.md` (it names `confirmReaped` in `shared-vm/coordinator.ts`), `worker.md` and `credentials.md` where they describe the coordinator, and `docs/tech-debt.md`'s "Most-changed large files" entry.

- Prerequisites: task 2; BI-077's bridge PR merged.

- Acceptance: every functional file in the design's "One turn" row passes unchanged.

- TDD approach: characterization; the functional files are the evidence, and any written composition code gets a unit test.

- Verification: as task 1, plus `shared-vm-turn-end`, `shared-vm-raw-output`, `shared-vm-deliveries`, `shared-vm-tool-images`, `shared-vm-synthetic-failure`, `stage-profile-vm` and `tests/agents/shared-vm-tools` functional files; `pnpm docs:check`. Add the `testedBy` entry for `turn-run.ts` (design, verification).

- Risks and decisions: none beyond the design's.

- [ ] 3.1 Confirm BI-077's bridge PR has merged, and BI-032 task 6 if it is in progress; move `runTurn` and the driver into `turn-run.ts`.

- [ ] 3.2 Update the docs named in the scope and run `pnpm docs:check`.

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
