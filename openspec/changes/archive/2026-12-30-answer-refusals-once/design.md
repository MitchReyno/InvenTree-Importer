# Design assessment

## Context and grounding

[proposal.md](proposal.md#current-behavior-and-evidence) lists the classes and handlers. Complexity: moderate. The code is small, but it decides what an operator is told about a command's outcome, so each answer that changes is listed here.

## Goals and constraints

- "Refused" means that this attempt saved nothing, whichever module found the problem.
- Never say more than the server knows. It knows what became of this attempt, and of an earlier send with the same key. It doesn't know what an earlier click did.
- Damaged stored data that a request meets always reaches the log.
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

`source_reserved`, `source_history_unsettled`, `original_contribution_already_approved`, `create_not_recoverable` and `deployment_binding_mismatch` are thrown as `Refusal` with status 409. `safeCodes` goes. The code stays the message, so the two places that compare it, `review/runner/runner.service.ts` and `execution/record-files/record-files-apply.service.ts`, move to `error.code` in the same PR.

### Damage is a mark on the error, not another class

An error can say that stored data is damaged: a record contradicts another, doesn't match its digest, or is gone. `isStoredDataFault(error)` in `errors/stored-data-fault.ts` is true for:

- an `IntakeError` marked `damaged`;
- a `DecodeError`, which `verifyBytes`, `decodeStored`, `validate` and the stored-record checks throw.

`failDamaged(code)`, beside `fail` in Capture's and Processing's `model.ts`, throws the module's own error with the mark. These codes use it: `retained_preparation_corrupt`, `retained_message_binding_invalid`, `retained_proposal_binding_invalid`, `retained_question_binding_invalid`, `retained_question_figure_missing`, `processing_input_page_corrupt`, `processing_input_page_missing`, `processing_media_binding_invalid`, `native_source_binding_invalid`, `noncanonical_retained_input`, and `run_authority_missing` in `approve-preparation.service.ts`. The plain errors `run_authority_missing` and `original_source_authority_missing` in `execution/` become `StoredDataDamaged`, a marked `IntakeError` with the same message.

`retained_evidence_required` is not one of them. It says that a lot has no photo, document or note yet.

A marked error keeps its class, so every `catch` that looks for `ProcessingError` or `CaptureError` works as before: `optional` in `records/reader.service.ts`, `waitingInputBlocker`, the lot claim, Match's `refused`, and the agent tools. Rejected: a class of its own. Records would then answer 500 for a whole batch because Processing has one damaged record, where today it opens without it.

`unreadable-batches.ts` uses the predicate in place of its list, and keeps the two codes that are limits and not damage: `capture_capacity` and `processing_capacity`. PR-B names any code the predicate adds in `notes.md`.

Records' `optional` absorbs a Processing record it can't read without a word today. It logs one now, once per run of failures, as the [logging spec](../../../specs/server-logging/spec.md) asks of work that goes on without something.

### A refusal speaks for this attempt only

`idempotent` looks for an earlier send with the same key, does the work, and keeps the receipt. When the work throws, no earlier send had this key, and the caller's transaction rolls back. So **this attempt saved nothing**, always. There a damaged-data fault becomes a `StoredDataRefusal`: a `Refusal` with status 409 and code `stored_data_damaged`, whose cause is the fault.

An earlier click is another matter. Review makes a new key for each one, so an approval may exist from a click whose reply was lost. The server doesn't try to prove otherwise. The answer says what is certain, and the message sends the operator to check the rest. Every other refusal already works this way.

| Where the fault is found                                   | Answer                                                |
| ---------------------------------------------------------- | ----------------------------------------------------- |
| In the command's work, inside `idempotent`                 | 409 `stored_data_damaged`, logged as `request_failed` |
| In the stored receipt of an earlier send, which was saved  | 500, logged                                           |
| Before the lookup, such as `startAccepted` loading the run | 500, logged                                           |
| In a later step of a preparation, or its replay            | 500, logged                                           |
| In a read, or a command that keeps no receipt              | 500, logged                                           |

One caller has already saved something when it reaches `idempotent`: the second call in a preparation's replay. It passes `afterEffect: true`, and its faults go through unchanged. Two credential commands have acted in the VM by then. They don't pass it, because `credentialReceipt` answers for every credential command, and gives any fault the 503 it gives now. It keeps a `StoredDataRefusal` as the cause.

A `DecodeError` in a command's work means stored data only if the command's input was checked before. Only `lockCaptureForEdit` can meet a value nothing has checked yet: it checks each edit under its lock, since some are built there. It raises an invalid one as `CaptureFailed`, which stays a logged 500. An invalid Part spec is caught there and refused. `retainCaptureContext` and `retainCorrection` check again, inside the work, values that the edit's contract or the route has already accepted.

`answerRefusals` hands a damaged-data fault to the root handler. That handler (`api/server.ts`) asks `isStoredDataFault` before it looks at the error's status, and answers 500 and logs it. Otherwise it would trust a marked error's 409 and log nothing. `answerRefusals` itself logs a `StoredDataRefusal` as `request_failed`, and a refusal whose cause is one, which is how a credential command's 503 says so. It doesn't look for a fault in other causes, because InvenTree's answer can fail the same checks. The code is fixed, because a `DecodeError` can carry any text. The log record keeps the original code, message and stack.

Rejected:

- **409 for every fault, as Review does now.** It is untrue of a resend whose first send was saved.
- **500 for every fault, as [#1214](https://github.com/MitchReyno/InvenTree-Importer/issues/1214) first said.** The browser offers a retry that can't work until the data is repaired.
- **Saying "nothing was saved", and having each command prove it.** Earlier drafts did this. Each command needed its own check for an earlier acceptance, in the right place in its lock order, and two reviews found commands where the check was wrong or impossible.

### The browser says what to do

`stored_data_damaged` gets a message in `REJECTION_MESSAGES`: "This needs saved data that can't be read, so this attempt saved nothing. Trying again won't help until it is repaired; the server's log says what is wrong. If an earlier attempt got no answer, check whether it was saved."

Review's `commandMessage` and Processing's `processingCommandRefusal` keep maps of their own, so each uses that message for this code. Otherwise Review would send the operator to "inspect current review", and Processing would end with "so nothing was changed". An older tab shows its general refusal.

Four commands keep the fixed text they show for a code they don't know: a link edit on Review's Map, a batch's instructions on Processing, an upload, and Capture's read of an existing record. None of those texts says that something was saved.

`classifyFailure` needs no change: a 409 is a definite refusal, and a resend with the same key after a lost reply settles as one, because `idempotent` serialises the sends.

## State, authority and failure behavior

No state is added. These answers change:

| Request                                                                       | Today                                                       | After                             |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------- |
| One module's refusal raised on another's route                                | Its status with code `invalid_request`, not logged          | Its own status and code           |
| `payload_conflict` on a route that doesn't know its class                     | 500, logged                                                 | 409 `payload_conflict`            |
| `deployment_binding_mismatch` outside Review                                  | 500, logged                                                 | 409 with its code, not logged     |
| A command whose work meets damaged data                                       | 409 with a code of its own, not logged; 500 for some checks | 409 `stored_data_damaged`, logged |
| A command that meets it before its work, or in the receipt of an earlier send | The same                                                    | 500, logged                       |
| A preparation's later steps and its replay                                    | The same                                                    | 500, logged                       |
| A read that meets damaged data                                                | The same                                                    | 500, logged                       |

Two assertions in `review/manual.integration.test.ts` change on purpose: the 409 for the replay of a damaged preparation, and the code of the refused approval.

Every other refusal keeps its status, code, message and recovery.

## Verification strategy

- **Unit:** `Refusal`'s fields; `answerRefusals` for a refusal, a foreign error, a 4xx Fastify answers itself, a marked error and a logged `StoredDataRefusal`; `isStoredDataFault` for each kind, with `retained_evidence_required` as a control; the root handler for a marked error with a 4xx status; `idempotent` for a fault in the receipt, in the work, and in the work with `afterEffect`.
- **Characterization, before any handler moves:** for each of the ten route modules, one refusal it knows, with its whole body. These pass on the old code and stay unchanged.
- **Integration, through the assembled app on PostgreSQL:** damage a stored preparation and approve it. Damage the receipt of a saved command and resend it. Each time check the status, the code, what was written and the log. Raise a Processing refusal on a Capture route. Open Records for a batch with a Processing record that contradicts another: it opens and logs it.
- **Frontend:** the message on Review and on Processing.
- **Policy:** no route module calls `setErrorHandler` without `answerRefusals` (PR-A), and none reads `error.message` (PR-B, once `safeCodes` has gone).

Core flows touched:

- `approval-prepare`: a damaged preparation is answered differently. PR-B extends `review/manual.integration.test.ts`.
- `apply-cancel-recover`: starting or recovering a run whose plan is damaged. PR-B extends `review/manual.functional.test.ts` if the integration case can't reach it.
- `request-logging`: one more cause of `request_failed`. PR-B extends `api/server.refusals.integration.test.ts`, which checks the record on every module's route.

`command-refusals` is a rule several flows share, so the archive lists it under `apply-cancel-recover`, whose tests exercise it.

## Migration, rollout and recovery

No migration, and no stored shape changes. Each PR can be reverted alone, PR-B first.

## Risks and open decisions

- **A new caller that has already committed or acted when it reaches `idempotent`** would say "this attempt saved nothing" untruly unless it passes `afterEffect`. On 2026-12-30 there were 22 calls in 16 files, and the one named above and the credential commands are the only ones. Fetching a datasheet asks another server between two calls, which saves nothing. One call runs outside a request: the agents' catalogue lookup (`agents/catalogue-lookup/serve.service.ts`) reads InvenTree on a timer and saves what it read through Capture's command. It logs any failure but `capture_capacity` and settles the lookup as unavailable, as it does now. The comment on `idempotent` states the rule.
- **`validate` also checks what the server is about to write or answer.** A failure there is our defect or a size limit, and would be called unreadable data. Nothing is saved and a retry can't help, so the answer is still useful, and the log names the check. Review found no operator action that reaches it. Rejected: leaving `validate` out of the predicate. Many stored values are validated directly, and a batch with one would stop being left out of wider reads.
- **A read that answered 409 now answers 500.** PR-B checks how each page shows it.
