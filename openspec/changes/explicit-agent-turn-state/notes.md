# Notes

## Review scope and bar

**2026-12-07T19:43+11:00.** Agreed before the next plan review round, after nine rounds on the plan.

**Scope.** The plan must handle these behaviours and event combinations:

- `AgentChild`: any order of exit, close, stdout, stderr, stdin refusal (callback and stream, either order), abort, spawn error, limit refusals, drain and reap timers and the clock; the memory exit and its drain; BI-029's recorder taps; every current user unchanged.
- The refused operator write (PR-D, Claude only): every row of the design's outcome table on host and VM, with the refusal latched once, an earlier failure or cancellation winning, and settlement following its normal rules (pending, acknowledged and withdrawn items, open questions, owed continuations).
- The synthetic lead's checkpoint: every save point, every older checkpoint shape and load-time upgrade, resume after a failure at any write, and the state `synthetic-lead-removal-and-notes` added, all with unchanged behaviour.
- Settlement: BI-029's seven paths, the failure diagnostic built once across fence replays, raw-output retention after the outcome latch, and today's lock and publication order.
- The real-VM smoke modes: each proves its barrier or limit and fails when it is removed, on its own image, with real accounts kept out.

**Non-goals.** The proposal's "Not included" list: `deliveryFailure` precedence and journal cause loss (register item 3), the coordinator's turn lifecycle, the refused-write fix for Codex and other `AgentChild` users, fixing the synthetic lead's known issues, the smoke suite in CI, and changing the VM capacity constants.

**Blocking bar.** A plan defect is blocking when, implemented as written, it gives a defect a real user or caller reaches in normal use on the deployed path, or makes a required test unable to pass or unable to tell the right implementation from a plausible wrong one. The deployed paths (`AgentChild`, the Claude adapter, settlement) take the full bar. The synthetic lead is a fixture agent and the smoke modes are opt-in qualification tooling, so for them only a defect that breaks the refactor's behaviour preservation or a required test's ability to discriminate is blocking. Anything else is recorded in the register, not fixed in the loop.

**Shared rules.** Earlier rounds kept finding cases of five classes. The design states each once, under [Rules applied throughout](design.md#rules-applied-throughout): ground each boundary in the code; a barrier test proves its barrier; settlement promises only what settlement does; failure precedence is stated, not assumed; BI-029's contract keeps one owner. A new finding that is one more case of these is fixed by applying the rule across the plan, not by patching the case.

## Open items

Recorded in [docs/KNOWN_ISSUES.md](../../../docs/KNOWN_ISSUES.md):

- KI-041 (Medium): a Codex turn loses its completed output when its CLI refuses an operator message; the fix here is Claude only.
- KI-042 (Medium): the out-of-memory kill is not exercised on the real VM.

Overlapping entries this change does not fix: KI-005 and KI-006 (intermittent tests the child and adapter checks run), and the synthetic lead's KI-001, KI-002, KI-003, KI-008, KI-009, KI-011 to KI-016 and KI-025 to KI-027, whose behaviour PR-A preserves.

The nine earlier review rounds' findings were all fixed in the plan; none was left open.
