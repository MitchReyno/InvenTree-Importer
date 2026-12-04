# Implementation notes

The six open items of `dedupe-contract-validation-schemas` are addressed in one PR, PR-A.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-04T13:16+11:00, task 2:** Keeping the eligible contracts in a `Set` dropped one shared schema, because `BulkEditResult` and `RestructureResult` name the same schema object, and each name had been counted. Counting still walks the list; the `Set` is used only for membership.
- **2026-12-04T13:24+11:00, task 4:** The diagnostic load run's three `read_batch` `tool_failed` events matched its three identity refusals one for one. That pins the refusal on the lead reading a failed call as an empty batch, rather than on the server's read path.

- **2026-12-04T13:38+11:00, review round 1:** The plain-JSON check counted an array's own keys, so `Object.assign(Array(1), { extra: 0 })` passed, and the memoised serialiser would write it as `[]` where `JSON.stringify` writes `[null]`. Arrays must now hold exactly their indices on `Array.prototype`. No registered contract was affected; the rewrite output is unchanged.

- **2026-12-04T14:05+11:00, review round 2:** In the paired VM, a throw from the synthetic turn escaped `journalTurn`, so the coordinator saw a disconnect and kept the slot. This predates the change (`synthetic_identity_refused` already threw), but the change adds two throws, so the guest now maps synthetic failures through `nativeTurnOutcome`, as for provider turns. No fast test drives a synthetic turn over the bridge; building a valid `/6` input for one was out of proportion here, so the mapping rests on the existing `nativeTurnOutcome` tests.
- **2026-12-04T14:05+11:00, PG tier:** The first full PG run failed 35 tests because another session's image rebuild removed the untagged decoder image the run pinned, so every decode ended `interrupted`. The images were rebuilt; `build-media-probe.cjs` tags the decoder image so it is retained.

## Decisions made during implementation

- **2026-12-04T13:20+11:00, task 1:** The issue list is deferred with a function on `ToolRefusal`, not a separate contract-refusal class. Every catch site already passes through `refusalOutput`, so one resolution point covers them all.
- **2026-12-04T13:10+11:00, task 3:** No production V8 flag is added. The production path peaked at 1.47 GB, close to the 1.69 GB measured with `--max-opt=1`. The 7.5 GB peak was measured with inlined and shared validators both run over the full corpus, as only the differential test does; a process that rejects large values often was not measured.

## Open items

- **2026-12-04T14:30+11:00, review round 3:** Left for a decision, not fixed here. The step-ordering test in `media-backfill.test.ts` and the two "nothing queued" checks in `media.test.ts` can still meet a busy shared decoder. No guest-level test drives a failing synthetic turn over the VM bridge. The serialiser would differ from `JSON.stringify` for a proxy exposing `toJSON` through a `get` trap, which no registered contract is.
- **2026-12-04T13:38+11:00, task 3:** Peak memory of a long-running process that rejects large contract values often, so that both validator forms stay hot, was not measured. Not tracked elsewhere.
