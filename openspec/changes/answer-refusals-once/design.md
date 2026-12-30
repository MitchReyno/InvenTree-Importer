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

`source_reserved`, `source_history_unsettled`, `original_contribution_already_approved`, `create_not_recoverable` and `deployment_binding_mismatch` are thrown as `Refusal` with status 409. `safeCodes` goes. The code stays the message, so the two places that compare it, `review/runner/runner.service.ts` and `execution/record-files/record-files-apply.service.ts`, move to `error.code` in the same PR.

### Damage is a mark on the error, not another class

An error can say that stored data is damaged: a record contradicts another, doesn't match its digest, or is gone. `isStoredDataFault(error)` in `errors/stored-data-fault.ts` is true for:

- an `IntakeError` marked `damaged`;
- a `DecodeError`, which `verifyBytes`, `decodeStored` and the stored-record checks throw, except `InvalidContract`.

`failDamaged(code)`, beside each module's `fail`, throws the module's own error with the mark. These codes use it: `retained_preparation_corrupt`, `retained_message_binding_invalid`, `retained_proposal_binding_invalid`, `retained_question_binding_invalid`, `retained_question_figure_missing`, `processing_input_page_corrupt`, `processing_input_page_missing`, `processing_media_binding_invalid`, `native_source_binding_invalid`, `noncanonical_retained_input`, and `run_authority_missing` in `approve-preparation.service.ts`. The plain errors `run_authority_missing` and `original_source_authority_missing` in `execution/` become a marked `IntakeError` with the same message.

`retained_evidence_required` is not one of them. It says that a lot has no photo, document or note yet.

`InvalidContract` extends `DecodeError` in `contracts/`, and `validate` throws it. `validate` also checks what the server is about to write or answer, where a failure is our own defect or a size limit, not damaged data. A stored value that fails it is read through `decodeStored`, which PR-B makes rethrow it as a plain `DecodeError`.

A marked error keeps its class, so every `catch` that looks for `ProcessingError` or `CaptureError` works as before: `optional` in `records/reader.service.ts`, `waitingInputBlocker`, the lot claim, Match's `refused`, and the agent tools. Rejected: a class of its own. Records would then answer 500 for a whole batch because Processing has one damaged record, where today it opens without it.

`unreadable-batches.ts` uses the predicate in place of its list, and keeps the two codes that are limits and not damage: `capture_capacity` and `processing_capacity`. PR-B names any code the predicate adds in `notes.md`.

### A command says when nothing can have been saved

A damaged-data fault on a route answers 500, unless the command has shown that nothing was saved. `idempotent` passes its work a function, `unsaved()`. The command calls it once it has ruled out an earlier acceptance of what the operator asked for. A fault after that call becomes a `StoredDataRefusal`, a `Refusal` with status 409 and code `stored_data_damaged` whose cause is the fault. The caller's transaction rolls back, so nothing is saved.

A command that forgets the call answers 500, which is never untrue. That is why the command makes the call and `idempotent` doesn't assume it: approving, starting and answering a question each look for an earlier acceptance in their work.

| Command                                                                    | Calls `unsaved()`                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approve                                                                    | First, when no approval of this preparation exists. The lookup by its ID moves ahead of reading the preparation. A preparation damaged before its approval can't have been approved, and one approved at the same moment was readable |
| Start                                                                      | After taking the dispatch lock, when the run has no dispatch                                                                                                                                                                          |
| Cancel, recover, attach or stop files                                      | After the run's revision matches the one the page sent, since an earlier acceptance would have raised it. A run too damaged to read answers 500                                                                                       |
| Answer a question                                                          | After the lookup of a retained answer finds none                                                                                                                                                                                      |
| Prepare                                                                    | At the start of its first step. Nothing is ever approved or sent by preparing                                                                                                                                                         |
| Commands whose page keeps the key on resend                                | At the start, because the key lookup is then the whole question                                                                                                                                                                       |
| Credential commands, and the second `idempotent` of a preparation's replay | Never                                                                                                                                                                                                                                 |

PR-B lists every caller, with how its page makes keys, in `notes.md`, and puts each in one of these rows. A caller that fits none doesn't call it.

So a fault answers:

| Where the fault is found                                      | Answer                                                |
| ------------------------------------------------------------- | ----------------------------------------------------- |
| After `unsaved()`                                             | 409 `stored_data_damaged`, logged as `request_failed` |
| In a stored receipt, before `unsaved()`, or before the lookup | 500, logged                                           |
| In a later step of a preparation, or its replay               | 500, logged                                           |
| In a read, or a command that keeps no receipt                 | 500, logged                                           |

`answerRefusals` hands a marked error to the root handler, which answers it 500 and logs it whatever its status. It logs a `StoredDataRefusal` as `request_failed` before answering. The code is fixed, because a `DecodeError` can carry any text. The log record keeps the original code, message and stack.

Rejected:

- **409 for every fault, as Review does now.** It is untrue whenever an earlier send was saved.
- **500 for every fault, as [#1214](https://github.com/MitchReyno/InvenTree-Importer/issues/1214) first said.** The browser offers a retry that can't work until the data is repaired.
- **`idempotent` deciding alone.** It knows the key and not what was asked, so it would say "nothing was saved" of a preparation that was approved a click earlier.

### The browser says what to do

`stored_data_damaged` gets a message in `REJECTION_MESSAGES`: "Saved data this needs is damaged, so nothing was saved. Trying again won't help; the server's log says what is wrong." Review's `commandMessage` and Processing's `processingCommandRefusal` keep maps of their own, so each uses that message for this code. Otherwise Review would send the operator to "inspect current review", and Processing would end with "before trying again". An older tab shows its general refusal, which is still true.

`classifyFailure` needs no change: a 409 is a definite refusal, and a resend with the same key after a lost reply settles as one, because `idempotent` serialises the sends.

## State, authority and failure behavior

No state is added. These answers change:

| Request                                                                                  | Today                                                       | After                             |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------- |
| One module's refusal raised on another's route                                           | Its status with code `invalid_request`, not logged          | Its own status and code           |
| `payload_conflict` on a route that doesn't know its class                                | 500, logged                                                 | 409 `payload_conflict`            |
| A command that meets damaged data after `unsaved()`                                      | 409 with a code of its own, not logged; 500 for some checks | 409 `stored_data_damaged`, logged |
| A command that meets it before, including a resend or a second approval of a damaged run | The same                                                    | 500, logged                       |
| A preparation's later steps and its replay                                               | The same                                                    | 500, logged                       |
| A read that meets damaged data                                                           | The same                                                    | 500, logged                       |

Two assertions in `review/manual.integration.test.ts` change on purpose: the 409 for the replay of a damaged preparation, and the code of the refused approval.

Every other refusal keeps its status, code, message and recovery.

## Verification strategy

- **Unit:** `Refusal`'s fields; `answerRefusals` for a refusal, a foreign error, a 4xx Fastify answers itself, a marked error and a logged `StoredDataRefusal`; `isStoredDataFault` for each kind, with `InvalidContract` and `retained_evidence_required` as controls; `idempotent` for a fault in the receipt, before `unsaved()` and after it.
- **Characterization, before any handler moves:** for each of the ten route modules, one refusal it knows, with its whole body. These pass on the old code and stay unchanged.
- **Integration, through the assembled app on PostgreSQL:** damage a stored preparation and approve it. Approve another, damage its run, and approve again with a new key. Do the same for starting a run and answering a question. Damage the receipt of a saved command and resend it. Each time check the status, the code, what was written and the log. Raise a Processing refusal on a Capture route. Open Records for a batch with a damaged Processing record.
- **Frontend:** the message on Review and on Processing.
- **Policy:** no route module calls `setErrorHandler` without `answerRefusals` (PR-A), and none reads `error.message` (PR-B, once `safeCodes` has gone).

Core flows touched:

- `approval-prepare`: a damaged preparation is answered differently. PR-B extends `review/manual.integration.test.ts`.
- `apply-cancel-recover`: starting or recovering a run whose plan is damaged. PR-B extends `review/manual.functional.test.ts` if the integration case can't reach it.
- `request-logging`: one more cause of `request_failed`. PR-B extends `api/server.web-logging.integration.test.ts`.

`command-refusals` is a rule several flows share, so the archive lists it under `apply-cancel-recover`, whose tests exercise it.

## Migration, rollout and recovery

No migration, and no stored shape changes. Each PR can be reverted alone, PR-B first.

## Risks and open decisions

- **A command that calls `unsaved()` too early** would say "nothing was saved" of something that was. Each command with a check of its own has a test that saves it first, damages what it reads, and asks again with a new key.
- **A caller that commits or acts before `idempotent`.** On 2026-12-30 there were 22 calls in 16 files. Preparation commits between steps, the credential commands act in the VM, and fetching a datasheet asks another server between two of them. That fetch saves nothing, and its second call looks again. The rest do everything in one transaction, and none runs outside HTTP.
- **A read that answered 409 now answers 500.** PR-B checks how each page shows it.
