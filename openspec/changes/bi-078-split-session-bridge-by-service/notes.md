# Implementation notes

Planning only; no PR has been delivered yet.

## Changes to the plan

- **2026-12-22T23:39+11:00, planning:** Reordered the PRs after Mitch's decisions on BI-011. PR-A is now peers and the three services, which no pending change touches. PR-B (greeting and turn lanes) waits for BI-011 PR-C and PR-F; PR-C (one turn) waits for BI-077. `noteOutdatedLane` and `refuseOutdatedPeer` now move instead of being expected deleted. Updated the proposal, design, tasks, README and `.openspec.yaml`.
- **2026-12-23T00:03+11:00, review round 1:** Added the design's "Moved-code contracts" (inputs and shared state, failure contract, dependency direction, order, registries) for every unit. Corrected the absent-service answers per service, the timers claim, BI-077's role (its bridge PR before PR-B and PR-C), BI-034 (PR-C1 and PR-C2) and BI-032 task 6 (`readProbeAnswer`, inside PR-C's `runTurn`). Added `testedBy` entries for `turn-run.ts` and `turn-lanes.ts`. Size stays L.
- **2026-12-23T00:29+11:00, review round 2 (partial) and Mitch's decisions, superseded by the next entry:** BI-077 now retires the synthetic bridge, so PR-B and PR-C wait for its bridge retirement PR. That PR removes the synthetic path in `runTurn`, the guest's synthetic turn and the `none none plain` relay lane. `classifyGreeting` now only picks the path. The turn checks move unchanged into `TurnLanes.admitTurn`, keeping today's refusal order (design D). The inputs table gains `statusTiming`, `turnTiming`, `options.selectVersion`, `options.beginObservation` for commands, `options.protectedHosts` and `protocol`.
- **2026-12-23T00:29+11:00, review round 2:** Changed the plan's form. Two rounds found the same class: line-by-line inventories of what a moved body needs miss entries. The design now keeps only decisions (owners, dependency direction, state ownership, invariants, known traps). Each PR's first task derives the inventories with tools and states when the PR stops. Changes:
  - limits are their own module from PR-A (B1);
  - greeting dispatch is separated from turn admission, with the waiter snapshot kept (B2);
  - the owner writes the reassigned memory bindings directly (B3);
  - both services receive the observation factory (B4);
  - unowed `testedBy` registrations are removed, and the helper is now `lane-routing.ts` (B5);
  - the close-cleanup invariant is restated (N1);
  - both `shared-vm-raw-output` files and the extra core flows are named (N3);
  - sequencing reconciled (N9).
  - Recorded a smaller option, PR-A only, as recommended and open for Mitch.
- **2026-12-23T01:02+11:00, planning:** Mitch chose the smaller option (2026-12-23): PR-A only (limits, peers and the three guest services). Removed tasks 2 and 3 and PR-B and PR-C; task 1 takes the docs and tech-debt updates; size M. Turn lanes and turn running are deferred until BI-034 PR-C2 and BI-077's bridge retirement PR land.

## Unexpected challenges

None.

## Decisions made during implementation

None yet. Mitch decided (2026-12-22) that priority is Medium, and (2026-12-23) that the change splits only the three guest services.

## Open items

None.

## Pre-review adversarial pass

- **2026-12-22T23:39+11:00, planning, on main `765e9c8a` merged:**
  - Re-measured `coordinator.ts` after #1144: 1,922 lines; the closure spans 252–1761, with 28 maps and sets and 38 top-level bindings. Updated every cited line, including the TODO lines and the greeting dispatch, close listener, service and turn ranges.
  - Checked every moved symbol and every named functional test file exists. `markOutdated`, `classifyGreeting` and the `bridge/` files are new names this plan introduces.
  - Checked that each PR stands alone. Before PR-B, the turn sets still in the closure register their own cleanup with `BridgePeers`, so close order is unchanged. Recorded this in task 1.
  - Fixed one artifact disagreement: the proposal still said unit tests run over loopback TLS, while the design says plain TCP.
- **2026-12-23T00:03+11:00, after review round 1, aimed at inputs, failures, dependencies and order:**
  - Re-read every `admit*` body. `socket.setTimeout(0)` is not the first statement: it follows the provider check, capacity refusal and set additions. Corrected design D to keep the whole statement order, so a refused admission still leaves the greeting timeout armed.
  - Found `serviceProvider`, a pure helper used by all three services and by `refuseOutdatedPeer`. Left in the coordinator, it would make PR-A's services import upward. It now moves first into `bridge/greeting.ts` (design C, task 1).
  - Found `options.commandAvailable`, called at the end of command admission. Added it to the command row of design A.
  - Checked that `refuseOutdatedPeer` writes each service's outdated mark only through `markOutdated`, and that the catalogue answer reads `connected.size`, not `vmReachable()`.
- **2026-12-23T00:29+11:00, after round 2's partial findings:**
  - Re-traced every refusal in the handler and `boundLane` in order, with the state each leaves (design D).
  - Found `runner_lane_outdated`, which `boundLane` throws and the refusal lists had left out. Added.
  - Found that the command service also calls `options.beginObservation` (687). Added to its row.
  - Checked that a wrong-protocol turn greeting at full capacity is refused for capacity, and added that case to the planned tests.
- **2026-12-23T00:29+11:00, adversarial pass against the invariants:**
  - Greeting order: the peer key, not only the waiter, is read before the await and used at admission. Added to the invariant.
  - Close cleanup: the deletions are synchronous on disjoint sets, so their order commutes. The single registration is the invariant.
  - Limits: `MAX_TURN_PEERS` depends on `MAX_SESSION_SLOTS`, and `slots.service.ts` imports nothing from `shared-vm`, so `limits.ts` forms no cycle.
  - Smaller option: PR-A alone touches neither the reservation nor the reassigned bindings.

## Review rounds

- **2026-12-23T00:03+11:00, round 1, Codex, on `2bf05460`:** 10 blocking and 5 non-blocking findings across the four changes. This change's:
  - **Finding 1 (blocking, valid):** the absent-service answers differ per service. Fixed in design B, with a table per service.
  - **Finding 11 (non-blocking, valid):** the five native socket timeouts and their `clock-rule.json` entry. Fixed in design E and tasks 1.3 and 2.3.
  - **Finding 15 (non-blocking, valid):** BI-077, BI-034 and BI-032 overlaps and the `testedBy` entries. Fixed.
  - Rejected: none.
- **2026-12-23T00:29+11:00, round 2 (partial), Codex, on `06dc1937`:** relayed by the coordinator.
  - **Turn admission order (valid).** The handler checks `turnSockets.size` and reserves the turn place before the capability and protocol checks (`coordinator.ts:362–415`), so a pure classifier must not run those first. Fixed in design D, B and task 2.
  - **Missing inputs (valid).** Fixed in design A.
  - The full round is still running.
- **2026-12-23T00:29+11:00, round 2, Codex, on `06dc1937`:** this change's findings: B1, B2, B3, B4 and B5 (blocking), and N1, N2, N3 and N9 (non-blocking). All verified against the code and all valid.
  - B5 was checked against `obligations.cjs`'s duplicate and unowed rules and `triggers.cjs`'s `routes.ts` rule.
  - N2's remaining inputs are now derived by PR task, not listed.
  - Rejected: none.
- **2026-12-23T00:42+11:00, round 3, Codex, on `d6c5e63f`:** this change's findings: N1, N3 and N4 (non-blocking). All valid. Rejected: none.
  - N1: reaching tests now come from the runtime import graph's closure over test entry points plus a search for process launches. The obligations checker decides registrations only.
  - N3: the design's alternatives list the exact edits that apply the smaller option. Not applied; the scope is still Mitch's decision.
  - N4: PR-C's gate takes its functional files from task 3.1, and names BI-077's ask-resume scenario in place of the synthetic-failure one.
  - Pre-review pass: checked each "every", "all" and "always" sentence in the invariants against `coordinator.ts`. The close listener at 321–335 makes 13 deletions, not every per-socket record: the weak collections and `routeAdmissions` stay, and `transports` has its own listener at 1157. The invariant now names exactly what the listener clears. "Every refusal" became "each greeting refusal". `close()` at 1751–1758 does destroy every transport, as written.
- **2026-12-23T00:51+11:00, round 4, Codex, on `77cb484b`:** this change's findings: B2 and B3 (blocking), N1 and N3 (non-blocking), and the deletion count. All valid. Rejected: none.
  - B2: the failure contract now keeps each refusal at the same logical check, in the same order relative to state changes, reaching the handler's `catch`; inline throws may move with their checks. Today's inline turn refusals are at `coordinator.ts` 363–413.
  - B3: the smaller-option instructions now cover every file: goals, the coordinator's ownership, the intended outcome, BI-036's bullet, task 1's cleanup wording and the stale prerequisites. To check them I applied them to a scratch copy, read each result file whole, and kept the patch outside the repository for Mitch's decision. It is not applied.
  - N1: PR-C reports a paired-VM scenario such as `shared-vm-ask-resume` as skipped when no paired VM is available, and task 3.1 marks which files need one.
  - The close listener makes 13 deletions (321–335), not 14; corrected in the round 3 entry.
  - N3: review entries now carry timestamps.
  - Pre-review pass: read the patched files for contradictions between the decision and the remaining text (the coordinator's ownership, the close-cleanup turn sets, the failure contract's inline throws, the detached callbacks and task 1's cleanup). Each now matches.
- **2026-12-23T00:57+11:00, round 5, Codex, on `5a56af4f`:** no branch finding for this change except N3 (timestamps); the smaller-option patch had B1 (blocking), N4, N5 and N6. All valid. Rejected: none.
  - The branch shared N4, N5 and N6, so they are fixed here first. `vmMemory` is turn state, read by `noteMemory` and `turnCapacity()` (`coordinator.ts` 306, 485–492, 1750). The three allowances are equal but counted differently (128–135, 528–529, 542, 554–555). The closure creates about thirty collections, not 28 (the earlier entry's 28 stands corrected).
  - B1: the branch's detached-callbacks invariant was accurate for the four callbacks the worker detaches (`session-worker-main.ts` 280, 417, 465–471). It now also covers `providerStatus` and `modelCatalog`, which PR-A moves onto services: the worker calls them through the bridge object (434, 299), and a functional test detaches `providerStatus`. The patch states the same.
  - N3: the two partial round 2 entries now carry timestamps; the claim that timestamps match commits is dropped.
  - Pre-review pass: regenerated the smaller-option patch against the new head and checked it in a scratch worktree (strict validation, Prettier, docs check, `git apply --check`).
- **2026-12-23T01:02+11:00, round 6, Codex, on `f2bc91d8`:** B1, N1, N3 (wording), all valid and fixed: `vmMemory`'s readers, the callbacks' description, `refuseOutdatedPeer`'s update. Rejected: none. Impact check: wording only.
