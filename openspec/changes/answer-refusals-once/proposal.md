# Answer every refusal in one place

## Problem and intended outcome

Each route module works out for itself whether a failed request was refused. Three things go wrong:

1. **Damaged stored data is hidden.** When Review meets it, the operator sees an ordinary refusal and the server log has nothing. Nobody learns that a stored plan or receipt no longer matches its digest.
2. **The refusal is sometimes untrue.** Resending a command that was saved, but whose stored receipt is damaged, is answered as "not accepted".
3. **Each list has to be found and extended by hand.** Code shared between modules is refused on one route and a server fault on another. [#1215](https://github.com/MitchReyno/InvenTree-Importer/issues/1215), [#1216](https://github.com/MitchReyno/InvenTree-Importer/issues/1216) and [#1217](https://github.com/MitchReyno/InvenTree-Importer/issues/1217) were defects of this kind.

Afterwards one class says "refused" and one function answers it. A command that meets damaged data is logged as a fault and tells the operator nothing was saved, but only where that is certain. Mitch chose this over answering with a server error on 2026-12-30, because the browser reads a server error as an unknown outcome and offers a retry that can't work.

This is the server half of [#1214](https://github.com/MitchReyno/InvenTree-Importer/issues/1214).

## Change identity and linked items

- Canonical change name: `answer-refusals-once`.
- Related changes: [`bi-056-structured-intake-logging`](../archive/2026-12-14-bi-056-structured-intake-logging/proposal.md) added `IntakeError` and the logging rule this change amends. No active change owns this area.

## Current behavior and evidence

Paths are under `intake-server/src/`. Read at `91a3b99c`.

- **Two unrelated classes mean "refused".** `CaptureError` (`capture/model.ts`) and `ProcessingError` (`processing/model.ts`) each hold a code and a status. `CommandPayloadConflict` (`db/authority.ts`) is a third, with no status.
- **Eight handlers decide which they know.** `agents`, `capture`, `media`, `operator-review`, `processing` and `review` each write their own; `attention`, `header`, `inventory` and `records` share `readModelError` (`api/errors.ts`). Agents doesn't know `CaptureError`; Capture, Media, Operator Review and Review don't know `ProcessingError`. Each of those answers 500 for the other's refusal.
- **Two match on message text**, which the [shared guidelines](../../../CODE_GUIDELINES.md#patterns-to-avoid) forbid. Capture matches `payload_conflict`. Review matches ten codes in `safeCodes` and answers them all 409.
- **At least four of those ten are damaged or missing records, not refusals:** `retained_bytes_corrupt`, `command_authority_mismatch`, `run_authority_missing` and `original_source_authority_missing`. None reaches the log.
- **42 more places in Review do the same** with `fail('retained_preparation_corrupt', 409)`, most of them in `review/runs.service.ts`.
- **Processing and Capture do it too, in about 18 places,** with codes such as `retained_proposal_binding_invalid` and `processing_input_page_corrupt`. `processing/unreadable-batches.ts` already keeps a list of most of them, so that one damaged batch doesn't stop a read of them all.
- **Neighbouring faults already answer 500.** `loadRun` throws `operation_bytes_mismatch` and `operation_authority_missing` beside `command_authority_mismatch`, and only the last is in the list. So the same damage reads as "refused" or "unknown" depending on which check finds it.
- **`idempotent` is the only place that knows whether a command was sent before** (`db/authority.ts`). It checks a stored receipt before the command's work, and the caller's transaction rolls back if the work throws.

## Scope and non-goals

In scope: the server's refusal classes, its route error handlers, the log record for damaged data met by a command, and one message in the browser for the new code.

Out of scope:

- The browser's own lists. `DEFINITE_REFUSALS` went with [#1544](https://github.com/MitchReyno/InvenTree-Importer/pull/1544), and the rest stay under [#1214](https://github.com/MitchReyno/InvenTree-Importer/issues/1214).
- The other plain `Error('code')` values in `execution/`, about 240. No route answers them as refusals today, so they are already logged as 500s. Only the ones Review recognises are typed.
- Repairing damaged data, or finding it before a request does.
- `credential-failure.ts` and the credential commands, which act in the VM before they record anything.

## Reuse and dependency assessment

| Option                                          | Goal fit and strengths                                                       | Limitations and cost                                                      | Evidence, checked 2026-12-30             |
| ----------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------- |
| Extend `IntakeError`, `wrapForeign` and Fastify | Already the base of every server error, and every handler already ends in it | One new class and one function to own                                     | `errors/`, `api/errors.ts`               |
| An HTTP error package such as `@fastify/error`  | Makes error classes with a code and a status                                 | Would sit beside `IntakeError`; doesn't know our bodies, logging or rules | `errors/intake-error.ts` already does it |

Extend what is there. The custom part is policy no package can own: when "nothing was saved" is true.

## Capabilities

### New capabilities

- `command-refusals`: how the intake API answers a command it refuses or can't finish because stored data is damaged.

### Modified capabilities

- `server-logging`: a refusal caused by damaged stored data is logged as `request_failed`.

## Impact and dependencies

- **Server:** `errors/`, `api/errors.ts`, the route modules, `db/authority.ts`, `execution/authority.service.ts`, `execution/source.service.ts`, `execution/claims.service.ts`, `execution/stock-outcome.service.ts`, `review/`, `processing/` and `capture/capture.service.ts`.
- **Browser:** one entry in `REJECTION_MESSAGES`.
- **Contracts:** none. `ErrorDto` takes any snake_case code, so the client level stays.
- **Database:** none.

## Open decisions and assumptions

None. The one user-facing choice is recorded above.
