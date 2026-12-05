# Change proposal

## Problem and intended outcome

PR #314 (`dedupe-contract-validation-schemas`) left six open items in its `notes.md`. Three concern contract validation cost and three concern intermittent PostgreSQL-tier failures. This change closes all six, so that the remaining slow validation work happens outside database transactions, and the known intermittent test failures stop.

## Change identity and linked items

`harden-validation-follow-ups`.

Linked BI items: None. These are follow-ups recorded in the notes of `dedupe-contract-validation-schemas`, not indexed items.

## Current behavior and evidence

These measurements were taken on 2026-12-04 on a 10-core machine at a load of about 6–9.

- **First rejection compiles inside the transaction.** `validationIssues` compiles a contract's inlined validator on that contract's first rejection. A first rejection then costs about 2.3–2.8 s for `ProcessingInputV7`, about 300 ms for `SessionEnvelope`, 100–134 ms for `SessionStageProposeArgs` and `SessionProposeArgs`, and 15 ms for `RecordObservationArgs`. In production, the agent tool handlers call it through `validated()` (`intake-server/src/agents/tools/handlers.ts`), inside the tool call's transaction. The two agent-session routes and the model-catalogue normaliser also call it, outside any transaction.
- **The rewrite serialises repeatedly.** `sharedValidationSchemas` serialises with `JSON.stringify` at every enclosing level and in every pass. One rewrite of the registry takes 330–370 ms.
- **Optimiser memory.** The previous change's differential test ran the shared and the inlined validators over 595k corpus values, and peaked at 7.5 GB RSS with V8's default flags. The production path alone, the shared validators over 675k values, peaked at 1.47 GB; with `--max-opt=1` it peaked at 1.69 GB. These are measured peaks, not a bound. Production runs the shared forms, plus an inlined form for each contract after its first rejection, which runs only on rejections, so it is not exercised at the differential test's scale. Whether a process rejecting large values often would approach the larger peak was not measured.
- **`media-executor.test.ts` fails intermittently.** Its setup calls `processMediaCommand` once and ignores the result. The local decoder dispatcher is shared by every test process on the host, so under load the call returns `false` (the dispatcher was busy and admitted nothing), or claims the command, defers it and returns `true`; `runMediaCommand` names these outcomes `busy` and `deferred`. Either leaves the version `queued`. Other test setup does the same, or asserts `true`, which a deferral also returns; this change switches 26 such calls in 13 files to wait for a decode, and two "nothing queued" checks to require `idle`.
- **The synthetic lead's identity is refused under load.** `readBatchLots` (`intake-server/src/agents/session/synthetic-lead.ts`) treats a `read_batch` that returns `ok: false` as a batch with no lots. The lead then publishes an identity without its lot's observation set, and the server correctly refuses it as `validation_failed`. A diagnostic load run recorded exactly three `read_batch` `tool_failed` (`unexpected`) events and three such refusals.
- **`header-work.test.ts` was already fixed.** Its "rotated target context fences cached connection observations" failure was fixed upstream in #316: the test now expects `unknown` until an explicit check. It passes 6/6 on this base.

## Scope and non-goals

In scope:

- A `conforms` export in `@invimport/contracts`.
- Tool argument refusals that list their issues after the call's transaction ends.
- A per-call serialisation cache in the rewrite, with byte-identical output.
- A bounded decode helper for PG/process tests.
- A synthetic lead that retries transient batch reads and fails its turn by name.
- Documentation updates.
- Closing the previous change's open items.

Not in scope:

- Changing which values any contract accepts, or the issues it reports.
- The route and catalogue callers of `validationIssues`, which run outside a transaction.
- Production decoder admission and its timeouts.
- Database pool sizes.

## Reuse and dependency assessment

No runtime dependency decision is involved. Each fix extends an existing seam:

- ajv's compiled shared validators (`validatorFor`).
- The existing `ToolRefusal` and `refusalOutput` path.
- The worker's own `runMediaCommand` outcome.
- The tool protocol's `tool_failed` and `brief_revision_unavailable` errors.

The only new code is a memoising serialiser. `JSON.stringify` has no reuse hook, and `fast-json-stable-stringify`-style packages change key order, which would change the cache keys. A small local serialiser keeps the output byte-identical.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `.openspec.yaml` declares `skip_specs: true`:

- Contract verdicts and tool refusals, including their issue lists, are unchanged.
- The decode helper is test support.
- The synthetic lead is the fixture-only session.

## Impact and dependencies

- **Affected packages:** `contracts`, and the intake-server agent tool handlers.
- **Synthetic session:** the synthetic session's Examine lead.
- **Tests:** PG/process test support and call sites.

There are no migrations, contract shape changes or new configuration. The change depends on #314 and #316 being on `interactive-app`, which they are.

## Open decisions and assumptions

None.

- **Assumption — retry policy:** three tries with a 250 ms pause match how a model would retry the lead's `tool_failed`.
- **Assumption — decode wait:** a retry may start up to 60 s after the first try while the host decoder is busy; a try already started is bounded by the worker's own decode limits, not by that window.
