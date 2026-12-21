# Implementation and delivery tasks

## Plan context

- Change name: `bi-078-split-session-bridge-by-service` (appears in every delivering branch and commit/PR subject).
- Related changes: `bi-077-move-agent-profiles-to-stage-inputs` and `bi-011-remove-unused-legacy-code` (land first), `bi-034-catch-version-skew-early` PR-C and `bi-032-name-agent-failure-causes` task 6 (whichever lands second rebases), `bi-036-prepared-vm-guests` (builds on the turn-lane unit).
- Artifacts: [proposal](proposal.md), [design](design.md); `skip_specs: true` (behaviour-preserving refactor).
- Reuse decision: move existing code into classes beside `LaneOffers` and `StartupGate`; no new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                                   | Prerequisites                                               |
| ---- | ---------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1    | Refactor         | Greeting classification and peer bookkeeping are their own modules with unit tests       | BI-077 merged; BI-011's guest-protocol item merged          |
| 2    | Refactor         | Status, catalogue and command services are their own modules with unit tests             | Task 1                                                      |
| 3    | Refactor         | Turn lanes and one-turn running are their own modules; `startSessionBridge` only composes | Task 2; BI-011's outdated VM image guards merged, or see 3's risks |
| 4    | Sync and archive | Change archived                                                                           | Every other PR merged                                       |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage     | Why this boundary is sensible                                                 | Prerequisites and merge order       | Base, branch and subject                                                                                                                                              | Verification and merge gates                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | `bridge/greeting.ts` and `bridge/peers.ts`, with the TLS handler calling them                                            | Task 1                      | The shared entry every later unit plugs into; small and pure-first           | Task 1's prerequisites              | Base `main`; branch `refactor/bi-078-split-session-bridge-by-service-admission`; subject `refactor(bi-078-split-session-bridge-by-service): classify guest greetings in one place` | Fast suite, typecheck, readability lint, format check, `pnpm test:obligations`; the policy, lanes and service functional files locally; review; green CI   |
| PR-B   | The three service units                                                                                                   | Task 2                      | Each service is independent of turns; reviewed as three moves                 | PR-A merged                         | Base `main`; branch `refactor/bi-078-split-session-bridge-by-service-services`; subject `refactor(bi-078-split-session-bridge-by-service): give each guest service its own unit`   | As PR-A, plus the status, catalogue and credential command functional files locally                                                                         |
| PR-C   | Turn lanes, one-turn running, docs                                                                                       | Task 3                      | The largest move, reviewed on its own once the services are out of the way   | PR-B merged                         | Base `main`; branch `refactor/bi-078-split-session-bridge-by-service-turns`; subject `refactor(bi-078-split-session-bridge-by-service): move turn lanes out of the bridge closure` | As PR-A, plus the lane, lane-sequence, deadlines, turn-capacity, turn-end, raw-output, stale-slots and cancellation functional files locally; docs check |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 4                      | Closes the change once all delivered work has merged                         | Every other bundle merged           | Base `main`; branch `docs/bi-078-split-session-bridge-by-service-archive`; subject `docs(bi-078-split-session-bridge-by-service): sync specs and archive`                        | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                 |

## 1. Greeting classification and peer bookkeeping

- PR delivery: PR-A.

- Outcome: `bridge/greeting.ts` classifies a first frame as today's code does; `bridge/peers.ts` owns `connected`, `MAX_PEERS`, the close cleanup and `vmReachable()`. The TLS handler in `coordinator.ts` calls them in today's order.

- Scope and approach: as the design's module table and "Shared state crosses units only through named methods" describe. Move bodies verbatim; the close listener calls each unit's `forget(socket)` in today's order.

- Prerequisites: BI-077 merged; BI-011's guest-protocol item (one rule per protocol family) merged, so the legacy lists are not moved.

- Acceptance: every refusal code and admission outcome unchanged; existing functional files pass unchanged.

- TDD approach: characterization. Write `greeting.test.ts` against today's behaviour first, as a table of greetings with hand-written expected outcomes, each refusal beside an accepted control; it passes before and after the move. Show one row discriminates by temporarily swapping two checks, restoring from a backup.

- Verification: `pnpm test:intake:unit`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`; `pnpm db:intake test:files` on `src/agents/shared-vm/shared-vm-policy.functional.test.ts`, `shared-vm-lanes.functional.test.ts` and `shared-vm-provider-status.functional.test.ts`.

- Risks and decisions: if BI-034 PR-C is in progress, let it merge first and classify its capability map here.

- [ ] 1.1 Confirm BI-077 and BI-011's guest-protocol item have merged and list what of the greeting dispatch remains.

- [ ] 1.2 Write `greeting.test.ts` and `peers.test.ts` against today's behaviour, run them on the unchanged code.

- [ ] 1.3 Move the classification and bookkeeping into `bridge/greeting.ts` and `bridge/peers.ts`; run the unit tests and the named functional files.

- [ ] 1.4 Check with `git diff --color-moved` that moved bodies are unchanged and every TODO kept its ID; run every check in the verification list and put the results on the PR.

## 2. One unit per guest service

- PR delivery: PR-B.

- Outcome: `bridge/status-service.ts`, `bridge/catalog-service.ts` and `bridge/command-service.ts`, each owning its peers, allowance, borrowed count, outdated mark and answers; `startSessionBridge` returns their `providerStatus`, `modelCatalog` and `credentialCommand`.

- Scope and approach: each service keeps its own admission rule (design: "Services keep their own admission rules"). `TODO(#476)`, `TODO(#1002)` and `TODO(#999)` move with their code.

- Prerequisites: task 1.

- Acceptance: the service functional files pass unchanged; each service's unit test covers its allowance, the absent answers (`guest_outdated`, `vm_unreachable`, `service_unavailable`), the outdated mark set and cleared, and a peer closed mid-read.

- TDD approach: characterization unit tests on loopback TCP with fake guests speaking `Frames`, written against the moved code's interface and passing on the first commit of the move.

- Verification: as task 1, plus `shared-vm-claude-catalog`, `model-catalog`, `shared-vm-credential-command` and `credential-process` functional files and `src/agents/provider-status.service.functional.test.ts`.

- Risks and decisions: none beyond the design's.

- [ ] 2.1 Move the status service and write its unit test.

- [ ] 2.2 Move the catalogue service and write its unit test.

- [ ] 2.3 Move the command service and write its unit test.

- [ ] 2.4 Run every check in the verification list and put the results on the PR.

## 3. Turn lanes and one turn

- PR delivery: PR-C.

- Outcome: `bridge/turn-lanes.ts` owns the front server, offers, launches, the idle pool, lanes, the startup gate, probes, reap proofs and the VM memory report; `bridge/turn-run.ts` runs one turn; `coordinator.ts` keeps pairing, the TLS server, composition and the returned object.

- Scope and approach: as the design's module table; `TODO(#806)`, `TODO(#1000)` and `TODO(#441)` move with their code. Update `intake-server/src/agents/ARCHITECTURE.md` (it names `confirmReaped` in `shared-vm/coordinator.ts`), `worker.md` and `credentials.md` where they describe the coordinator, and add this change to `docs/tech-debt.md`'s churn hot-spot item.

- Prerequisites: task 2. BI-011's outdated VM image guards merged; if not, move `noteOutdatedLane` unchanged and leave its deletion to BI-011.

- Acceptance: every functional file in the design's turn rows passes unchanged; `turn-lanes.test.ts` covers a turn connection admitted only from its own offer, a waiter that leaves, an offer limit, and `turnCapacity()` following the latest admitted greeting.

- TDD approach: characterization unit tests over loopback TCP with a fake relay offer and fake guest, written first against the interface and passing on the first commit of the move.

- Verification: as task 1, plus `shared-vm-lane-sequence`, `coordinator.deadlines`, `coordinator.turn-capacity`, `shared-vm-turn-end`, `shared-vm-raw-output`, `concurrent-relay-turns`, `shared-vm-terminal`, `stale-slots` and `tests/agents/shared-vm-cancellation` functional files; `pnpm docs:check`.

- Risks and decisions: BI-032 task 6 changes probe decoding; whichever lands second rebases.

- [ ] 3.1 Move the turn lanes and write `turn-lanes.test.ts`.

- [ ] 3.2 Move `runTurn` and the driver into `turn-run.ts`.

- [ ] 3.3 Update the docs named in the scope and run `pnpm docs:check`.

- [ ] 3.4 Run every check in the verification list and put the results on the PR.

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
