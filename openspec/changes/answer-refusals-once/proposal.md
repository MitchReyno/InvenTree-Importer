# Answer every refusal in one place

## Problem and intended outcome

Each route module works out for itself whether a failed request was refused. Three things go wrong:

1. **Damaged stored data is hidden.** When Review meets it, the operator sees an ordinary refusal and the server log has nothing. Nobody learns that a stored plan or receipt no longer matches its digest.
2. **The refusal is sometimes untrue.** Resending a command that was saved, but whose stored receipt is damaged, is answered as "not accepted".
3. **Each list has to be found and extended by hand.** Code shared between modules is refused by name on one route and as `invalid_request` on another. [#1215](https://github.com/MitchReyno/InvenTree-Importer/issues/1215), [#1216](https://github.com/MitchReyno/InvenTree-Importer/issues/1216) and [#1217](https://github.com/MitchReyno/InvenTree-Importer/issues/1217) were defects of this kind.

Afterwards one class says "refused" and one function answers it. A command that meets damaged data is logged as a fault and tells the operator that this attempt saved nothing, wherever that is certain. Mitch chose this over answering with a server error on 2026-12-30, because the browser reads a server error as an unknown outcome and offers a retry that can't work.

This is the server half of [#1214](https://github.com/MitchReyno/InvenTree-Importer/issues/1214).

## Change identity and linked items

- Canonical change name: `answer-refusals-once`.
- Related changes: [`bi-056-structured-intake-logging`](../archive/2026-12-14-bi-056-structured-intake-logging/proposal.md) added `IntakeError` and the logging rule this change amends. No active change owns this area.

## Current behavior and evidence

Paths are under `intake-server/src/`. Read at `91a3b99c`.

- **Two unrelated classes mean "refused".** `CaptureError` (`capture/model.ts`) and `ProcessingError` (`processing/model.ts`) each hold a code and a status. `CommandPayloadConflict` (`db/authority.ts`) is a third, with no status.
- **Ten route modules decide which they know, with seven handlers.** `agents`, `capture`, `media`, `operator-review`, `processing` and `review` each write their own; `attention`, `header`, `inventory` and `records` share `readModelError` (`api/errors.ts`). Agents doesn't know `CaptureError`; Capture, Media, Operator Review and Review don't know `ProcessingError`. The other's refusal reaches the root handler (`api/server.ts`), which keeps its 4xx status but answers `invalid_request`, with no log record. The operator sees neither the reason nor a failure anyone can look up. `CommandPayloadConflict` has no status, so it answers 500 wherever a handler doesn't know it.
- **Two match on message text**, which the [shared guidelines](../../../CODE_GUIDELINES.md#patterns-to-avoid) forbid. Capture matches `payload_conflict`. Review matches ten codes in `safeCodes` and answers them all 409.
- **At least four of those ten are damaged or missing records, not refusals:** `retained_bytes_corrupt`, `command_authority_mismatch`, `run_authority_missing` and `original_source_authority_missing`. None reaches the log.
- **41 more places in Review do the same** with `fail('retained_preparation_corrupt', 409)`, most of them in `review/runs.service.ts`.
- **Processing and Capture do it too, in about 18 places,** with codes such as `retained_proposal_binding_invalid` and `processing_input_page_corrupt`. `processing/unreadable-batches.ts` already keeps a list of most of them, so that one damaged batch doesn't stop a read of them all.
- **Neighbouring faults already answer 500.** `loadRun` throws `operation_bytes_mismatch` and `operation_authority_missing` beside `command_authority_mismatch`, and only the last is in the list. So the same damage reads as "refused" or "unknown" depending on which check finds it.
- **`idempotent` knows whether this key was used before** (`db/authority.ts`). It checks a stored receipt before the command's work, and the caller's transaction rolls back if the work throws.
- **A key doesn't identify what the operator asked for.** Review makes a new one for each click (`frontend/src/components/review/ManualWorkspace.tsx`). So the server can say what became of this attempt, and not what an earlier click did.

## Scope and non-goals

In scope: the server's refusal classes, its route error handlers, the log record for damaged data met by a command, and the browser's message for the new code.

Out of scope:

- The browser's own lists. `DEFINITE_REFUSALS` went with [#1544](https://github.com/MitchReyno/InvenTree-Importer/pull/1544), and what it left is tracked by [#1729](https://github.com/MitchReyno/InvenTree-Importer/issues/1729) and [#1730](https://github.com/MitchReyno/InvenTree-Importer/issues/1730).
- The other plain `Error('code')` values in `execution/`, about 240. No route answers them as refusals today, so they are already logged as 500s. Only the ones Review recognises are typed.
- Repairing damaged data, or finding it before a request does.
- The credential commands. They act in the VM before they record anything, and `credentialReceipt` gives them answers of their own. Damage they meet is logged.
- Commands that keep no receipt: operator chat, agent settings, batch defaults, and previews of bulk edits and restructures. Damaged data there answers 500, which is safe.

## Reuse and dependency assessment

| Option                                          | Goal fit and strengths                                                       | Limitations and cost                                                      | Evidence, checked 2026-12-30             |
| ----------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------- |
| Extend `IntakeError`, `wrapForeign` and Fastify | Already the base of every server error, and every handler already ends in it | One new class and one function to own                                     | `errors/`, `api/errors.ts`               |
| An HTTP error package such as `@fastify/error`  | Makes error classes with a code and a status                                 | Would sit beside `IntakeError`; doesn't know our bodies, logging or rules | `errors/intake-error.ts` already does it |

Extend what is there. The custom part is policy no package can own: when "this attempt saved nothing" is true.

## Capabilities

### New capabilities

- `command-refusals`: how the intake API answers a command it refuses or can't finish because stored data is damaged.

### Modified capabilities

- `server-logging`: a refusal caused by damaged stored data is logged as `request_failed`.

## Impact and dependencies

- **Server:** `errors/`, `api/errors.ts`, `api/server.ts`, the route modules, `db/authority.ts`, `execution/authority.service.ts`, `execution/source.service.ts`, `execution/claims.service.ts`, `execution/stock-outcome.service.ts`, `review/`, `processing/`, `capture/capture.service.ts` and `records/reader.service.ts`.
- **Browser:** the message in `operator/command-failure.ts`, and the two pages with maps of their own: `components/review/ManualWorkspace.tsx` and `processing/command-refusal.ts`.
- **Contracts:** none. `ErrorDto` takes any snake_case code, so the client level stays.
- **Database:** none.

## Open decisions and assumptions

None. The one user-facing choice is recorded above.
