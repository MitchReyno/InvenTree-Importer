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

- **2026-12-04T15:10+11:00, review round 3:** Four findings fixed after the PR opened. The `media-backfill` step-ordering test now runs under a private stand-in dispatcher that always admits, moved from `media-busy-decoder` into `tests/support/stand-in-dispatcher.ts`, and checks the decode is ready before any backfill. The two "nothing queued" checks use `expectNoQueuedMedia`, which retries only `busy` and requires `idle`. `serveGuestTurn` takes a `runSynthetic` stand-in, so a process-tier test drives a throwing synthetic turn over the real bridge and checks both the coordinator's outcome and the guest's journal; this replaces the earlier note that no such test was in proportion. The serialiser's comment now scopes it to ordinary objects.

- **2026-12-04T15:50+11:00, review round 4:** The plain-JSON check accepted a boxed primitive whose prototype was reset to `Object.prototype`; the serialiser wrote it as `{}` where `JSON.stringify` writes the primitive. It now rejects boxed primitives by probing each `valueOf`, since contracts also runs in the browser and cannot use `node:util`. The registry output stays byte-identical. The `drizzle-locks` claim test and `media-backfill`'s retained-renditions test also depended on shared admission, and now run under the private dispatcher. A PG test now checks, through the pool's checked-out count at the diagnostic compile, that a refused tool call lists its issues after its transaction; it uses `propose`, since `SessionStatusArgs` reaches no shared schema and its shared check compiles the original schema anyway.

- **2026-12-04T16:30+11:00, review round 5:** The synthetic guest test seeded a `synthetic-session/1` attempt under a `shared-vm-agent/1` runner, whose VM fence leaves the turn waiting; the fixture now takes the attempt's profile, and the test asserts the stand-in ran. Every `media-backfill` test now admits through a private dispatcher installed by its fixture, and the stand-in decodes with the requested image instead of a fixed one. The recovered-claim test's barrier wait is bounded. With a `toJSON` on `Object.prototype` or `Array.prototype`, the serialiser falls back to `JSON.stringify`, the only form that honours it.

- **2026-12-04T17:10+11:00, review round 6:** The `media-backfill` private dispatcher moved to file-level `before` and `after` hooks, so a failed fixture setup or teardown cannot leave it listening. The recovered-claim test cancels its barrier timer and always releases and drains its paused worker. Under an inherited `toJSON`, the plain-data cache is now off as well as the string cache, since a hook can change a fragment between contracts. The browser preview fixture decodes its upload with `decodeQueuedMedia` and checks it is `ready` before announcing it. The synthetic lead's comment and the design now say an identity without its observation set is refused only under `/7`; under `/6` it publishes but starts no successors.

- **2026-12-04T17:50+11:00, review round 7:** The plain-data check ignored symbol-keyed properties, but copying a schema runs a symbol getter, which could change a child after its form was cached. Symbol accessors now leave a contract out; TypeBox's symbol-keyed data is still ignored. The recovered-claim test now also races the first worker's own settlement, so an early failure ends the wait at once. The proposal's call count now matches the tree.

- **2026-12-04T18:30+11:00, review round 8:** A turn whose batch read failed after `propose_lot` committed threw before saving its checkpoint, so a restarted turn would examine and form lots again; the old `/6` path always saved its lot mapping. The lead now saves its lots, and the identities still to publish, before that read, and a later turn publishes pending identities without new examination writes, dropping each from the checkpoint once published. With no note to cite, nothing stays pending, as before. The fast test uses the `/7` builder, the only lead manifest builder in the tests; the checkpoint path is shared by `/6` and `/7`.

- **2026-12-04T19:15+11:00, review round 9:** Three gaps in the round 8 resume. A failed turn's evidence notices are redelivered, so the checkpoint now keeps the latest examined notice ids (up to 200) and skips them. An identity carried from an earlier turn whose lot has gone, or which the server now refuses, is dropped instead of failing every later turn; this turn's own lots still fail it. The `/6` path now checks its results: a refused identity or estimate fails the turn like `/7`'s, and a published identity is recorded before its estimate so a retry never repeats it. `/6` previously ignored these results. There is no `/6` lead builder in the fast tests, so the `/6` result checks rest on the PG and process tiers.

- **2026-12-05T09:30+11:00, review round 10:** The checkpoint recorded every notice as examined, though an opening turn examines only sealed photos; it now records only notices whose photo the turn fetched and examined. A carried identity was dropped on any failed publication; a `tool_failed` reply may pass, so it now keeps the identity pending and fails the turn, and only a gone lot or an outright refusal drops it. Mitch approved four more review rounds after round 10.

- **2026-12-05T10:20+11:00, review round 11:** Rounds 8–11 each found edge cases in the lead's resume state, which tracked turns, notices and identities separately. The state is now per observation instead: each item read is checkpointed as it is recorded, keyed by photo version and position, with the lot it joined and whether an identity has cited it; photos count as examined only once every item is placed. This covers a Start-fresh attempt sealing a photo that had no notice, a failed observation write between successful ones, and a later photo without a count erasing an unpublished one. Behaviour on a turn that does not fail is unchanged.

- **2026-12-05T11:10+11:00, review round 12:** A server failure that left a notice's photo unexamined let the turn succeed, so the notice was acknowledged and lost; such a turn now publishes what it can and then fails with `synthetic_examination_incomplete`, so its notices come again. Each photo's item list is checkpointed as first read, so a note edited before a retry cannot shift item positions. A `/6` identity published ahead of a failed estimate is recorded with its lot's set version, so a lot that gained observations meanwhile has its identity stated again. Accepted without a change: a checkpoint written before this change counts the replacement attempt's sealed photos as examined, which can skip a photo first sealed by Start fresh; the tools do not report which photos already have observations, and only local `synthetic-session/1` sessions hold such checkpoints.

- **2026-12-05T11:40+11:00, review round 13:** An opening turn ignored evidence notices, so one whose first batch read failed left a notice for a photo outside the sealed set to be acknowledged unexamined on retry; every turn now takes notices, deduplicated against sealed photos by version. Mitch kept the retries for this change: a `tool_failed` reply does not prove a write rolled back (a lost `COMMIT` response returns it too), so retrying one, as rounds 10–12 made the lead do, can duplicate an observation, lot or proposal, against "never blindly replay unknown writes"; the tools take no operation id to reconcile with. Real agents that retry after `tool_failed` share the gap, so it is an open item.

- **2026-12-05T12:20+11:00, review round 14:** The checkpoint was overwritten in place and any read error started afresh, so an interrupted write could replay confirmed work; it is now written to a sibling and renamed, and only `ENOENT` starts afresh. Left for a follow-up PR at Mitch's request: a `stale` `propose_lot` reply marks its observations unformed instead of re-reading and re-planning, and an `ok`, `suggested` reply for an operator-edited lot is treated as confirmed membership.

## Decisions made during implementation

- **2026-12-04T13:20+11:00, task 1:** The issue list is deferred with a function on `ToolRefusal`, not a separate contract-refusal class. Every catch site already passes through `refusalOutput`, so one resolution point covers them all.
- **2026-12-04T13:10+11:00, task 3:** No production V8 flag is added. The production path peaked at 1.47 GB, close to the 1.69 GB measured with `--max-opt=1`. The 7.5 GB peak was measured with inlined and shared validators both run over the full corpus, as only the differential test does; a process that rejects large values often was not measured.

## Open items

- A `stale` `propose_lot` reply marks its observations unformed for good; the lead should re-read the batch and re-plan within a bounded budget. Found in review round 14; Mitch asked for it in a follow-up PR.
- An `ok`, `suggested: true` `propose_lot` reply for an operator-edited lot adds no memberships, but the lead treats the observations as placed and queues an identity, which `/7` then refuses. Found in review round 14; follow-up PR.

- Agent write tools (`record_observation`, `propose_lot`, `propose`) take no caller-supplied operation id, so a write whose `COMMIT` response was lost returns `tool_failed` and a retry can duplicate it. Add an operation id the server deduplicates on, and have the synthetic lead pass one.

- **2026-12-04T13:38+11:00, task 3:** Peak memory of a long-running process that rejects large contract values often, so that both validator forms stay hot, was not measured. Not tracked elsewhere.

## Archive

2026-12-06T19:15+1100 — Archived; the change has no delta specs. Merged as #318. The CI and merge checkboxes are now checked. The two round-14 findings and the write-tool operation id above stay open.
