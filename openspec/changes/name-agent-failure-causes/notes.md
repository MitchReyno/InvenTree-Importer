# Notes

## 2026-12-07T19:40+11:00 — Review scope and bar

**Scope.** How an agent turn's failure is decided, carried and described:

- the precedence of provider result, child failure and delivery failure (inbox read or refused write) in both session adapters, in every ordering of those events with stop, teardown, cancellation and a memory kill;
- a VM turn's outcome, provider error and cause through the worker frame, final frame, probe answer, command replay and journal detail record, across guest and coordinator versions, with BI-029's raw-output trailer kept separate;
- journal detail publication and every crash or fault point in it;
- the category and guidance of each failure code, and the two typed no-connection failures;
- the development decoder's summary line.

**Non-goals.** `AgentChild`'s own failure rules and the runner's settlement overrides (BI-031); raw-output capture, redaction and storage (BI-029); which states resume after a VM crash; new categories or codes; rewriting stored failures; the BI-034 overlap on "A turn without a free VM connection goes back to the queue".

**Blocking bar.** A plan defect that, implemented as written, gives a defect a real operator or caller reaches in normal use on the deployed path (host sessions, VM tool and subscription turns, the journal probe, mixed guest and coordinator versions during an upgrade), or that makes a required test unable to pass or unable to tell the right implementation from a plausible wrong one. The development decoder summary and test fixtures get a lower bar: only a defect that misleads a developer about the stop reason, or a test that can't fail, blocks.

**Shared classes of finding.** Rounds 1 to 9 kept hitting six classes; the design states each once as a rule under [Plan-wide rules](design.md#plan-wide-rules): unchanged-result claims not checked in every ordering (rounds 2, 6, 8); stale samples of a recorded failure (rounds 7, 8); recovery promised from unconfirmed effects (rounds 4, 6, 7); mixed-version claims not split by hop (rounds 7, 8, 9); tests asserting fields or literals the spec or merge order doesn't fix (rounds 6, 8, 9); a contradicted main-spec requirement without a delta (round 6).

**Open items.** Out-of-bar cases the plan leaves open, registered in [docs/KNOWN_ISSUES.md](../../../docs/KNOWN_ISSUES.md): KI-032, KI-033, KI-034, KI-035, KI-043 (added in scoped round 1). Overlapping entries: KI-005 and KI-006 (intermittent memory-kill test failures in `agent-child.test.ts` and `session-effort.test.ts`, which PR-B's adapter tests extend) and KI-007 (an intermittent catalogue test, unrelated to this change's code).

## 2026-12-07T19:50+11:00 — Scoped review round 1 (at 990860ab)

Seven blocking findings and one Low. All held against the code; none was rejected.

| # | Finding | Decision |
| --- | --- | --- |
| 1 | A VM turn's failed host inbox read never reaches the precedence function: the coordinator throws before replying (`coordinator.ts:955–960`), closes the connection, and the guest skips its outcome line (`guest-turn.ts:188`, `journal.ts:68–69`) | Inbox arbitration limited to host sessions in the spec, design and tasks; the VM gap registered as KI-043 rather than adding a versioned reply across both relay paths. The scenario "Reading the inbox fails while the CLI is killed for memory" was a VM scenario that only held at adapter level, so it is removed; the adapter test stays as a row-8 guard |
| 2 | The worker frame emits `cause: 'agent_unknown'` on `resume_unavailable` and the final frame none (`worker-outcome.ts:15–33`, `native-outcome.ts:34–35`) | `turnEndOf` gives an unavailable resume no cause; the worker encoder keeps the legacy cause as an explicit exception; characterization per hop |
| 3 | The provider-first ordering is already green on HEAD (`session-adapters.ts:316–321, 614–617`) | It becomes a characterization test; the spec scenario says "as before"; the RED gates are the orderings that do change |
| 4 | The memory test's non-memory contrast expects `provider_network` for a wrapped `agent_process_failed` (`session-failures.test.ts:180–184`) | Memory assertions unchanged; the contrast moves into the category table expecting `interrupted` |
| 5 | `shared-vm-native-outcome` tests assert the string return and callbacks PR-C removes | Those tests are migrated to assert the returned `TurnEnd`; task 4's characterization uses per-hop bindings so only they are rebound |
| 6 | Missing detail was both logged (spec) and silent (design, tasks) | Split: absent is silent, present but invalid logs the event |
| 7 | The no-trailer replay test didn't require a negotiated replay | The journal-hit branch suppresses capture whatever cutoff arrives; the test replays in a negotiated envelope with a live cutoff |
| Low | KI-032 and KI-035 marked Planned without a fixing task | Both marked Open |

### Rule 5 sweep

Every task step that says a test stays unchanged, or is RED before the change, checked against the existing test file and today's code:

- Task 1, "the memory test is unchanged": did not hold (finding 4); fixed. PG tiers `pg/startup-timeouts`, `pg/turn-capacity`, `pg/session-failures` and the process `sessions` tests: none asserts a category for the five remapped codes (search: `agent_output_capacity|agent_frame_capacity|agent_process_failed|agent_input_closed|agent_delivery_failed` and `provider_network` under `intake-server/tests` and `frontend/src`); holds. Frontend fixtures use `provider_network` only with `agent_turn_failed`; "frontend tests run unchanged" holds. The RED for the five remaps and the VM causes holds against `failure-model.ts:12–46, 204–215`.
- Task 2, RED "failing with `agent_unknown`": holds; both sites throw an untyped `paired_guest_unavailable` and no test asserts that message. Busy-route and no-relay tests unchanged: holds.
- Task 3, RED cases: provider-first did not hold (finding 3); the before-poll child failure is not forced today, so it is now a regression guard, with the in-flight case as the RED gate. Holding RED: Claude success then a held inbox read rejected in the drain; success then refusal after a late inbox failure; the in-flight child failure; the stop-wins write (unit and process tier). Characterization, passing today: the buffered-success delivery-first case, the later refusal without delivery failure, the queued refusal with a refused write, the Codex start-reply cases, the Codex steer cases, the Codex held read during teardown (`session-adapters.ts:590–623` breaks before the flag is read), the external cancellation. "Existing adapter tests unchanged" held except the `memoryKillOr` unit test, which imports the function the change removes; now stated as moved to row 8. The `deliveryLoop` unit test at `session-effort.test.ts:321` holds while recording stays in the adapters' callbacks.
- Task 4, "pass unchanged after task 5, apart from imports": did not hold for direct calls to functions the codec replaces; now per-hop bindings rebound in task 5. Its resume case was wrong (finding 2); fixed.
- Task 5, existing tests unchanged apart from imports: held for `shared-vm-worker-outcome`, `shared-vm-tool-client` and `shared-vm-journal` (their functions keep their signatures), not for `shared-vm-native-outcome` (finding 5); fixed.
- Task 6, RED: holds; today the probe branch reads only `terminalOutcome` (`coordinator.ts:1220`), replay frames carry no detail (`guest-turn.ts:164`) and `journalTurnEnd` doesn't exist. The missing-detail case was inconsistent (finding 6); fixed.
- Task 7, RED against the fixed summary text: holds (`media-main.ts:48`).

### Pre-review impact check

- Readers of the changed rules: the spec's precedence requirement and its scenarios, the design's Accepted and Risks bullets, task 3's TDD list and the PR-B row; all updated to host inbox reads. The VM side's readers (`coordinator.ts` `nextDelivery`, the guest journal abort check) are unchanged and named in KI-043.
- Siblings, found with `grep -n inbox` and `grep -n resume_unavailable` and `grep -n "capture_ms\|no cutoff"` over the change's Markdown: every inbox match now says host or is a test description of a host adapter; every `resume_unavailable` match agrees with the per-hop frames; every replay-trailer match says the journal-hit branch suppresses capture.
- Moved: the `memoryKillOr` test moves to row 8; the non-memory category contrast moves to the category table; nothing runs in a different order.
- Set and cleared: no persisted state changes; the journal detail record's lifecycle is unchanged.

### Open items

KI-032, KI-033, KI-034, KI-035 and KI-043 in `docs/KNOWN_ISSUES.md`.
