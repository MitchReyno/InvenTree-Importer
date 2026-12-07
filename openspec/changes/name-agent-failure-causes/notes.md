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

**Open items.** Out-of-bar cases the plan leaves open, registered in [docs/KNOWN_ISSUES.md](../../../docs/KNOWN_ISSUES.md): KI-032, KI-033, KI-034, KI-035. Overlapping entries: KI-005 and KI-006 (intermittent memory-kill test failures in `agent-child.test.ts` and `session-effort.test.ts`, which PR-B's adapter tests extend) and KI-007 (an intermittent catalogue test, unrelated to this change's code).
