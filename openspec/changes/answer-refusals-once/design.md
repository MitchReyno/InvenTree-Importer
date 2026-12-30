# Design assessment

## Context and grounding

[proposal.md](proposal.md#current-behavior-and-evidence) lists the classes and handlers. Complexity: moderate. The code is small, but it decides what an operator is told about a command's outcome, so each answer that changes is listed here.

## Goals and constraints

- "Refused" means nothing was saved, whichever module found the problem.
- Never say "nothing was saved" where it isn't certain. When in doubt the answer stays 500, which the browser reads as unknown.
- Damaged stored data always reaches the log.
- A new refusal needs no edit to any handler.

## Decisions and alternatives

### One base class, keeping the two that exist

`Refusal` in `errors/refusal.ts` extends `IntakeError` with a `statusCode` and optional `details`, the extra body fields a refusal carries (`fields`, `questions`, `companies`, `step_id`, `problems`). `CaptureError`, `ProcessingError`, `InvalidAgentPage` and `CommandPayloadConflict` extend it.

Rejected: replacing both with `Refusal`. Hundreds of `fail(…)` calls use the module's own helper, whose default statuses differ (422 and 409). Rewriting them changes no answer.

### One function answers a refusal

`answerRefusals` in `api/errors.ts` builds a route module's error handler. The module supplies only what differs:

- `message(code)`: its wording.
- `recovery(code)`: which codes mean "refresh", "review" or "none".
- `wrap`: its own error around a foreign one, as today.

It answers any `Refusal`, and hands everything else to the root handler. `readModelError` becomes a call to it. Processing keeps its check for an outdated tab in front, because that answer depends on the request and not on the error.

Rejected: putting the recovery on the error. The same `revision_conflict` is worded and recovered differently by Review and Capture, and that belongs to the page the operator is on.

### The five real refusals in `execution/` become typed

`source_reserved`, `source_history_unsettled`, `original_contribution_already_approved`, `create_not_recoverable` and `deployment_binding_mismatch` are thrown as `Refusal` with status 409. `safeCodes` goes. The code stays the message, so `runner.service.ts`, which compares it, moves to `error.code` in the same PR.

### Damaged data is a fault, not a refusal

`StoredDataFault` in `errors/stored-data-fault.ts` extends `IntakeError`. It replaces the plain errors `run_authority_missing` and `original_source_authority_missing`, every `retained_preparation_corrupt`, and the codes by which Processing and Capture say that a stored record contradicts another or is gone: the `retained_…` ones, `processing_input_page_…`, `processing_media_binding_invalid`, `native_source_binding_invalid` and `noncanonical_retained_input`. `isStoredDataFault(error)` is true for it and for `DecodeError`, which `verifyBytes` and `decodeStored` throw.

`unreadable-batches.ts` leaves a batch out of a wider read for the same reasons, from a list of codes. It uses the predicate instead, and keeps only the two codes that are limits and not damage: `capture_capacity` and `processing_capacity`. PR-B names any code the predicate adds in `notes.md`.

### "Nothing was saved" is said in one place

`idempotent` runs three steps: look for an earlier send, do the work, keep the receipt. A fault in the work step means that no earlier send was found and that the caller's transaction will roll back. That is the only place where "nothing was saved" is certain, so that is where a fault becomes a refusal:

| Where the fault is found                                       | Was the command saved?                       | Answer                                                |
| -------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------- |
| In the command's work, inside `idempotent`                     | No                                           | 409 `stored_data_damaged`, logged as `request_failed` |
| In the stored receipt of an earlier send                       | Yes                                          | 500, logged                                           |
| Before the lookup, such as `startAccepted` loading the run     | Unknown: an earlier send may have been saved | 500, logged                                           |
| After the first transaction of a preparation, or in its replay | Unknown                                      | 500, logged                                           |
| In a read                                                      | Not a command                                | 500, logged                                           |

`idempotent` throws `StoredDataRefusal`, a `Refusal` whose cause is the fault. `answerRefusals` logs that one class as `request_failed` before it answers. The code is fixed, because a `DecodeError` can carry any text. The log record keeps the original code, message and stack.

The two credential commands act in the VM before they call `idempotent`, so they pass `actedBefore: true` and their faults stay as they are.

Rejected:

- **409 for every fault, as Review does now.** It is untrue in the second row of the table and may be in the third and fourth.
- **500 for every fault, as [#1214](https://github.com/MitchReyno/InvenTree-Importer/issues/1214) first said.** The browser offers a retry that can't work until the data is repaired.
- **Deciding in each route.** A handler can't tell whether the fault came before or after the lookup.

### The browser says what to do

`stored_data_damaged` gets a message: "Saved data this needs is damaged, so nothing was saved. Trying again won't help; the server's log says what is wrong." An older tab shows its general refusal, which is still true.

## State, authority and failure behavior

No state is added. These answers change:

| Request                                                     | Today                                               | After                             |
| ----------------------------------------------------------- | --------------------------------------------------- | --------------------------------- |
| A command whose work meets damaged data, on a Review route  | 409, or 500 for some checks; the 409s aren't logged | 409 `stored_data_damaged`, logged |
| The same on any other module's route                        | 500, logged                                         | 409 `stored_data_damaged`, logged |
| A resend whose stored receipt is damaged, on a Review route | 409, not logged                                     | 500, logged                       |
| A Review read that meets damaged data                       | 409, or 500 for some checks; the 409s aren't logged | 500, logged                       |
| One module's refusal raised on another's route              | 500, logged                                         | Its own status and code           |

The rows for Review hold for Processing and Capture wherever they use one of the codes above.

Every other refusal keeps its status, code, message and recovery.

## Verification strategy

- **Unit:** `Refusal`'s fields; `answerRefusals` for a refusal, a foreign error, a 4xx Fastify answers itself, and a logged `StoredDataRefusal`; `idempotent` for each of the first three rows of the first table, and with `actedBefore`.
- **Characterization, before any handler moves:** for each of the ten route modules, one refusal it knows, with its whole body. These pass on the old code and stay unchanged.
- **Integration, through the assembled app on PostgreSQL:** damage a stored plan, then approve, start and read the run. Check the status, the code, that nothing was written, and the log. Damage the receipt of a saved command and resend it. Raise a Processing refusal on a Capture route.
- **Policy:** no route module reads `error.message`, and none calls `setErrorHandler` without `answerRefusals`.

Core flows touched:

- `approval-prepare`: a damaged preparation is answered differently. PR-B extends `review/manual.integration.test.ts`.
- `apply-cancel-recover`: starting or recovering a run whose plan is damaged. PR-B extends `review/manual.functional.test.ts` if the integration case can't reach it.
- `request-logging`: one more cause of `request_failed`. PR-B extends `api/server.web-logging.integration.test.ts`.

`command-refusals` is a rule several flows share, so the archive lists it under `apply-cancel-recover`, whose tests exercise it.

## Migration, rollout and recovery

No migration, and no stored shape changes. Each PR can be reverted alone, PR-B first.

## Risks and open decisions

- **A caller of `idempotent` that commits part of its work first** would make "nothing was saved" untrue. The callers were listed on 2026-12-30: 22 calls in 16 files. All but preparation and the credential commands do their work in the one transaction. PR-B repeats the check, and `idempotent`'s comment states the rule.
- **Something outside HTTP depends on the error `idempotent` lets through.** `media/encoding.service.ts` calls it from a worker. PR-B checks each such caller, and the cause keeps the original error.
- **A read that answered 409 now answers 500.** PR-B checks how each page shows it.
- **An agent session can meet the same codes through its tools,** where a `ProcessingError` may be passed to the agent as a refusal and anything else fails the call. PR-B finds each such path before changing the class, and keeps what the agent sees or records the difference here.
