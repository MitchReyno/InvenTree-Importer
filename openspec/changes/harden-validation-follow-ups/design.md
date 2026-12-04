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

`readBatch` tries a `tool_failed` read up to three times, 250 ms apart. `readBatchLots` starts paging over when a page token names a view no longer kept, at most three times, and throws `synthetic_batch_read_failed` on any other failure. A formed lot that the read did not return throws `synthetic_lot_version_unread` before publishing. Run locally, the session runner reports either as a failed turn (`agent_unknown`). In the paired VM, the guest now runs the synthetic turn through `nativeTurnOutcome`, as it runs a provider turn, so a failure is journaled as `agent_turn_failed` and sent as the final frame; before, any throw from the synthetic turn escaped the journal and left the coordinator waiting. The names show in the error and in tests, not in the failure code.

Rejected alternatives:

- **Leaving the observation set optional** reproduces the refusal.
- **A larger runner pool in tests** treats one cause of `tool_failed` but leaves the lead misreading any failure as an empty batch.

### Bounded decode in tests

`decodeQueuedMedia` runs `runMediaCommand` until `decoded`. It retries `busy` and `deferred` every 100 ms, and fails on `idle`, or when a retry would start more than 60 s after the first try. The 60 s limits when a try may start; a try is bounded by the worker's own decode limits.

Calls that test a particular outcome keep using `processMediaCommand` or `mediaWorkerStep` directly: the `false` (nothing queued) checks in `media.test.ts`, `drizzle-locks`, `media-admission`, `media-busy-decoder`, the step-ordering checks in `media-backfill`, and the browser fixture. The missing-image decode in `media.test.ts` and the failing-store decode in `media-renditions` use the helper, which retries admission and still lets the `interrupted` result and the injected failure through.

### Optimiser memory: measure only

The production path's measured peak (1.47 GB over 675k validations) is close to the `--max-opt=1` figure. The 7.5 GB peak was measured with the inlined and shared validators both run over the full corpus, as only the differential test does. Production compiles an inlined validator only for a contract it has rejected, and runs it only on rejections. No production flag is added; a process that rejects large values often was not measured.

## State, authority and failure behavior

There is no state, authority or migration change:

- **Refusals:** a refusal publishes nothing, as before. The issue list is built from the same rejected value, which nothing mutates after the throw.
- **Synthetic lead:** it now fails its turn visibly where it used to publish a refused identity.
- **Test helper:** it fails with the outcome it last saw.

## Verification strategy

| Check | Establishes |
| --- | --- |
| `contracts` tests, with a new `validation-conforms.test.ts` | `conforms` compiles only the shared validator; listing issues compiles the inlined one later |
| The existing differential test | Rewritten validators still agree with the inlined ones |
| Byte comparison of the rewrite output (PR evidence) | Identical shared schemas and contracts |
| `tests/synthetic-lead.test.ts` (fast tier) | Retry budget, persistent and opening failures, refused read, missing version, paging restart; fails on the old lead |
| `shared-vm-native-outcome.test.ts` (existing) | A thrown turn error maps to a journaled `agent_turn_failed`; no bridge-level synthetic test exists |
| PG tier `session-tools` and others | Tool refusals still carry issue lists |
| PG and process tiers | Media helper call sites; `header-work` passes |

## Migration, rollout and recovery

None apply. The change has no data, configuration or deployment steps, and reverting the commit restores the previous behaviour.

## Risks and open decisions

A persistently overloaded host can still exhaust the 60 s decode wait or the lead's three tries. Each then fails with a named cause instead of an unrelated assertion. No decisions remain open.
