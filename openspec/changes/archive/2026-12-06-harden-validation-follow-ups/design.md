# Design assessment

## Context and grounding

The existing architecture suffices. Each item is a focused change at the boundary that owns it (see [proposal](proposal.md)):

| Item | Owning code |
| --- | --- |
| Validation | `contracts/src/index.ts`, `contracts/src/validation-schemas.ts` |
| Tool refusals | `intake-server/src/agents/tools/refusal.ts`, `handlers.ts` |
| Fixture agent | `intake-server/src/agents/session/synthetic-lead.ts` |
| Test support | `intake-server/tests/support/` |

## Goals and constraints

- **Unchanged results:** every contract verdict and every tool refusal, including its issue list, stays as it is.
- **Identical rewrite:** the rewrite's output stays byte-identical.
- **Faults stay visible:** tests and the fixture agent stop mistaking a transient infrastructure fault for absence or success, and stay bounded when the fault persists.

## Decisions and alternatives

### Refusals list issues after the transaction

`conforms(name, value)` returns the shared validator's verdict. `validated()` refuses with a `ToolRefusal` whose issues are a function, and `refusalOutput` calls it before it opens its own transaction to count the pending inbox. Every `refusalOutput` call is in a `catch` that runs after the tool call's transaction has ended.

Rejected alternatives:

- **Compiling every inlined validator at start-up** would cost seconds for every process, and the health check must answer quickly.
- **Diagnosing with the shared validators** would give shorter issue lists inside `anyOf`, as #314 found.

Trade-off: a contract's first rejection still pays the compile, but no lock or idle-in-transaction timer is held while it does.

### Memoised serialisation in the rewrite

A per-call serialiser keeps each object's JSON by identity, and builds a parent's text from its children's cached text. It is used only on values `isJsonData` has accepted. It is used only on the registry's own TypeBox objects, which are ordinary data with no proxies; for those values the output equals `JSON.stringify`: own enumerable string keys in property order, and no `undefined`, functions or holes. `isJsonData` also remembers objects it found plain, which is sound because an acyclic subtree cannot hold an ancestor of the current path.

Contracts registered under two names (`RestructureResult` and `BulkEditResult`) are still counted once per name, because each name compiles separately; deduplicating them changed the output.

The caches live for one call, so a caller that mutates schemas between calls is never served stale text.

### Retrying the synthetic lead's batch read

`readBatch` tries a `tool_failed` read up to three times, 250 ms apart. `readBatchLots` starts paging over when a page token names a view no longer kept, at most three times, and throws `synthetic_batch_read_failed` on any other failure. A formed lot that the read did not return throws `synthetic_lot_version_unread` before publishing. Because the turn can now fail after it has written, the lead's checkpoint is written as each write lands, to a sibling file renamed over it, and only a missing checkpoint starts a session afresh: each recorded observation by photo version and position, the lot it joined, the photo versions examined in full, and the lots whose identity is still to publish. Every turn examines any sealed photo or notice not yet examined in full, records only items not yet recorded, forms lots for observations not yet in one, and states each pending lot's identity from all of the lot's observations no identity has cited yet, so an unpublished count is kept. Each photo's item list is kept as first read. A `tool_failed` answer to fetching a photo, recording an observation or forming a lot is tried on a later turn, and the turn fails with `synthetic_examination_incomplete` once it has published what it could, so its notices are delivered again; one to publishing an identity or estimate fails the turn at once with `synthetic_identity_refused` or `synthetic_estimate_refused` and keeps the lot pending; any other refusal is final, as before. A carried lot that has gone, or whose identity the server refuses outright, is dropped so it cannot block later lots; under `/6` the identity and its estimate are checked separately, and an identity published ahead of a failed estimate is repeated only if the lot's set version has moved on. A checkpoint written before photos were tracked counts the sealed photos as examined. Run locally, the session runner reports either as a failed turn (`agent_unknown`). In the paired VM, the guest now runs the synthetic turn through `nativeTurnOutcome`, as it runs a provider turn, so a failure is journaled as `agent_turn_failed` and sent as the final frame; before, any throw from the synthetic turn escaped the journal and left the coordinator waiting. The names show in the error and in tests, not in the failure code.

Rejected alternatives:

- **Leaving the observation set optional** reproduces the refusal for `/7` inputs; a `/6` identity without it publishes but starts no successors.
- **A larger runner pool in tests** treats one cause of `tool_failed` but leaves the lead misreading any failure as an empty batch.

### Bounded decode in tests

`decodeQueuedMedia` runs `runMediaCommand` until `decoded`. It retries `busy` and `deferred` every 100 ms, and fails on `idle`, or when a retry would start more than 60 s after the first try. The 60 s limits when a try may start; a try is bounded by the worker's own decode limits.

Calls that test a particular outcome keep using `processMediaCommand`, `mediaWorkerStep` or `backfillRenditions` directly: `drizzle-locks`, `media-admission`, `media-busy-decoder`, `media-backfill`, and the browser fixture's periodic worker (its first decode uses the helper). Those not testing admission itself run through a private stand-in dispatcher that always admits (`tests/support/stand-in-dispatcher.ts`, whose stand-in `media-busy-decoder` also uses), so the host's shared decoder cannot change their outcomes: every `media-backfill` test, through file-level hooks, and the `drizzle-locks` claim test, through `withPrivateDispatcher`. The stand-in decodes with the image each request names, so missing-image cases still fail as on the host. The two "nothing queued" checks in `media.test.ts` use `expectNoQueuedMedia`, which retries only `busy` within the same window and requires `idle`. The missing-image decode in `media.test.ts` and the failing-store decode in `media-renditions` use the helper, which retries admission and still lets the `interrupted` result and the injected failure through.

### Optimiser memory: measure only

The production path's measured peak (1.47 GB over 675k validations) is close to the `--max-opt=1` figure. The 7.5 GB peak was measured with the inlined and shared validators both run over the full corpus, as only the differential test does. Production compiles an inlined validator only for a contract it has rejected, and runs it only on rejections. No production flag is added; a process that rejects large values often was not measured.

## State, authority and failure behavior

There is no state, authority or migration change:

- **Refusals:** a refusal publishes nothing, as before. The issue list is built from the same rejected value, which nothing mutates after the throw.
- **Synthetic lead:** it now fails its turn visibly where it used to publish an identity without its observation set: refused under `/7`, published without successors under `/6`.
- **Test helper:** it fails with the outcome it last saw.

## Verification strategy

| Check | Establishes |
| --- | --- |
| `contracts` tests, with a new `validation-conforms.test.ts` | `conforms` compiles only the shared validator; listing issues compiles the inlined one later |
| The existing differential test | Rewritten validators still agree with the inlined ones |
| Byte comparison of the rewrite output (PR evidence) | Identical shared schemas and contracts |
| `tests/synthetic-lead.test.ts` (fast tier) | Retry budget, persistent and opening failures, refused read, missing version, paging restart, resume after a failed turn; fails on the old lead |
| `tests/pg/session-tool-refusal.test.ts` (PG tier) | A rejected `propose` lists its issues while no connection is checked out of the tool server's pool |
| `contracts/tests/validation-schemas.test.ts` (inherited hook) | With a `toJSON` on `Array.prototype`, the rewrite serialises as `JSON.stringify` does |
| `contracts/tests/validation-schemas.test.ts` (boxed primitive) | A boxed primitive, which `JSON.stringify` writes as the primitive, leaves its contract out of the rewrite |
| `tests/process/shared-vm-synthetic-failure.test.ts` (process tier) | A synthetic turn throwing in the guest, over the real bridge, settles as failed and is journaled `agent_turn_failed` |
| PG tier `session-tools` and others | Tool refusals still carry issue lists |
| PG and process tiers | Media helper call sites; `header-work` passes |

## Migration, rollout and recovery

None apply. The change has no data, configuration or deployment steps, and reverting the commit restores the previous behaviour.

## Risks and open decisions

A persistently overloaded host can still exhaust the 60 s decode wait or the lead's three tries. Each then fails with a named cause instead of an unrelated assertion. No decisions remain open.
