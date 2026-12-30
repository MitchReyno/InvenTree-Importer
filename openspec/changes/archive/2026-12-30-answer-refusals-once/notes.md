# Implementation notes

## Task 1: answer every refusal in one place

### The inventory, again

On `ba5c8ef4` there are still ten route modules with seven handlers, and four classes. The five `execution/` codes have nine throw sites. Three places read them: Review's handler, `runner.service.ts` and `record-files-apply.service.ts`.

### Departures

- **`readModelError` is gone.** The design kept it as a call to `answerRefusals`. Its four callers now call `answerRefusals` themselves, which reads the same and leaves one name.
- **`safeCodes` is now `DAMAGED_CODES`,** since damage is all it still names. Task 2 removes it.
- **One table replaces ten characterization tests.** `api/server.refusals.integration.test.ts` raises nine refusals on one route of each module and compares the whole body. On the old handlers, every refusal a module already knew matched. The rest failed as the design says: `invalid_request` where a class was unknown, and 500 for `payload_conflict`.
- **A refusal's details now travel with it.** A handler used to drop `fields`, `questions`, `companies` or `step_id` from another module's refusal. `ErrorDto` already allows them on any route.
- **A 503 refusal on an unfamiliar route was a logged 500,** because the root handler trusts only a 4xx. It is now answered 503, as on the routes that knew it.

### Impact check before the first review

- Every reader of the five codes, of the four classes and of `error.message` in `execution/`, `review/` and `workers/` was opened. Only the two named in the design compared a moved code, and both now compare `error.code`.
- The browser treats `invalid_request` as saying nothing of an earlier send. No code newly shows through before a command's lookup: `invalid_id` and `idempotency_key_required` were already known on every route that raises them.
- No refusal's details hold more than its own route already published.
- Operator Review's routes had no integration test of their own. They have one now, and the gap entry is gone.

### Review round 1, on `44e42442`

An independent reviewer found no wrong answer in the code, two blocking findings and five smaller ones. All are fixed.

- **No test failed when the five `execution/` refusals went back to plain errors,** because tests matched the message. The unit tests now check the status and code. A policy test covers all nine throw sites, a Review route answers a real one, and the runner has a case for a source another run took.
- **A changed answer was missing from the design's table.** `deployment_binding_mismatch` was a plain error, so routes outside Review answered it as a logged 500. It is now a 409 with its name, unlogged. That is intended: it says this deployment isn't the one the run was approved for, and database guards make it practically unreachable.
- The guides said every other error is a logged 500, but a request that Fastify rejects keeps its 4xx. The policy test for handlers now also refuses a second handler in a module.

## Task 2: log damaged data, and refuse this attempt

### Callers of `idempotent`

There are still 22 calls in 16 files, two of them wrappers (`captureService`'s `command` and `idempotentMedia`). Every one runs in its caller's transaction, which a throw rolls back.

| Caller                                                                       | Before the call                                                                                               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| The credential commands that check and hold a key, and that finish a command | The VM has acted. `credentialReceipt` answers any fault 503, as before                                        |
| `releaseCredential`                                                          | Nothing. `credentialReceipt` answers any fault 503, as before                                                 |
| The second call in a preparation's replay                                    | The preparation was saved. `afterEffect`                                                                      |
| Approve, start, recover, attach files                                        | An access check, which saves nothing                                                                          |
| Batch creation, settings and reading an existing record, through Capture     | A read of InvenTree                                                                                           |
| The agents' catalogue lookup, through Capture, on a timer                    | A read of InvenTree. It logs any failure                                                                      |
| Fetching a datasheet                                                         | The first call saves nothing, then the file is fetched and kept by its digest. The second call saves the item |
| Uploading a file                                                             | The file is kept by its digest, which names no item until the command saves one                               |
| Every other command                                                          | Nothing                                                                                                       |

### Departures

- **Only Records logs what it absorbs.** The plan named three places. Match's `refused` never sees damage: `reserveProcessingMedia` raises refusals with no mark, and its `DecodeError`s pass through. `waitingInputBlocker` leaves a contradicting record to sealing, where the claim fails on the same check and logs it.
- **Records logs a limit too,** such as `processing_capacity`, because it leaves the same part out.
- **The predicate adds four codes to what leaves a batch out of wider reads:** `processing_input_page_corrupt`, `processing_input_page_missing`, `run_authority_missing` and `original_source_authority_missing`.
- **Three more assertions changed than the design named.** A preparation's tree and the Review workspace answer 500 for a damaged preparation, and a sealed brief whose page is gone answers 500.
- **An unknown run is still 404.** Its lookup comes before anything that needs its records.

### How the pages show a read that answers 500

Each page shows what it showed for the 409, with two exceptions, both better for a fault:

- `useUploadQueue` marks a file "not added" when the media read answers 4xx. A 500 pauses the queue instead.
- `useBatchRecords` takes any 409 from the look for existing values as a changed revision, and reads Records again. A 500 is shown as a failure.

### Impact check before the first review

- Every `catch` that looks for `ProcessingError`, `CaptureError` or `DecodeError` was opened. The mark keeps each class, so none changes. The agents' tools still pass a marked `CaptureError` to an agent as a refusal, as before.
- A resend whose receipt is damaged, a start, a second approval with a new key and a read were tried on a real database with one damaged preparation. Only the attempts that saved nothing are refused.
- `idempotent`'s callers were searched for one that catches a failure and still commits. There is none.

### Review round 1, on `c5e84ff8`

An independent reviewer reported two blocking findings and five smaller ones.

- **Not a defect: a record later found gone.** The reviewer read `loadRun` as refusing a run whose reused record an inspection no longer finds. It checks only the record's identity. A test now approves and applies such a run, loses the record and reads the run again.
- **`Fixes #1214` would have dropped two known defects of the browser half.** They are pre-existing and now have issues of their own: #1729 and #1730.
- **A credential command's damaged receipt never reached the log.** Its 503 now says so in its cause, and `answerRefusals` logs it. With that, `afterEffect` changed nothing for the credential commands, so they no longer pass it.
- **The Records test used a limit, not damage.** There are now cases for a record that contradicts another, one of them on PostgreSQL. A record that fails its digest fails the whole read, as before, so the spec now names only the first kind. Leaving that out too was tried and undone: preparing a batch reads Records through the same helper, and would have gone on for a failed digest too.
- **Three rules had no test:** `afterEffect` in the preparation's replay, a start in sign-in mode with a damaged run, and a damage code thrown as an ordinary refusal. Each has one, and undoing the first and last fails it.
- Three claims in these documents were wrong and are corrected.

### Review round 2, on `c100b0bf`

The same reviewer found one blocking problem and four smaller ones, all in the fixes of round 1.

- **An InvenTree answer that can't be read was logged as a failed request.** `answerRefusals` looked for a `DecodeError` in any refusal's cause, and `captureRead` keeps one there. The credential commands now say it outright, and no other cause is read.
- **The policy test missed a damage code thrown in one place,** because it took its list from those same calls. The list is now written out.
- The logging spec, `observations.md` and the guide now name the credential commands.

Impact check before round 3: the refusals in `src` that keep a cause were searched for again. Only `credentialReceipt` puts a `StoredDataRefusal` there.

### Review round 3 and the first full CI run, on `168f2696`

The reviewer found nothing. CI's PostgreSQL tier failed one test, and rightly: **an invalid edit was answered as damaged stored data.** `lockCaptureForEdit` checks an edit's contract inside the command's work, and `validate` throws a `DecodeError` for bad input too. The routes check the same contract first, so only an edit the server builds could reach it. It is a `CaptureFailed` now, a logged 500 as before.

Impact check before round 4:

- Every `validate` and `strictJson` in the intake server that a command's work can reach was opened. `lockCaptureForEdit` was the only one that could meet a value nothing had checked. `retainCaptureContext` and `retainCorrection` check again what the edit's contract or the route has accepted, and an invalid Part spec is caught and refused. Every other input check runs before `idempotent`. A default read from InvenTree is checked inside the work, against the limit its read had already applied.
- Nothing catches the `DecodeError` this check used to throw. The only other `instanceof DecodeError` is in `digest.ts`, around its own parsing.

### Review round 4, on `d96229b2`

No wrong answer was found, after tracing the checks inside a command's work by the kind of value they read. The label texts in `operator-review` and some list limits in the session brief and input were not traced one by one. The sentences above first said that no other input was checked there, which was wrong, and are corrected. The guide now covers limits on what a command builds.

### Delivery

Task 2 merged as [#1728](https://github.com/MitchReyno/InvenTree-Importer/pull/1728) and closed #1214. Its coverage check failed and was judged as no real gap: the PostgreSQL tests run the new logic, and the other lines only changed the helper they throw with.

## Task 3: sync specs and archive

- **Impact and adversarial pass before review:** each synced requirement and scenario was compared with the merged code. No other active change edits these requirements, and no active link names the old path.
- **Review round 1, on `63d16f34`:** one scenario said that a reused key answers `payload_conflict` on any route that takes one. A chat message takes its key in the body and answers `idempotency_conflict`, so the scenario now names commands that keep a receipt. The formatter had also trimmed the spaces from a code span in an unrelated scenario of `server-logging`. It would do so again, so the scenario now says in words that the password stands between other words. The register lists `command-refusals` under `approval-prepare` too, whose tests prove most of it.

## Open items

- [#1729](https://github.com/MitchReyno/InvenTree-Importer/issues/1729) (Medium, Pre-existing): a chat message the server refused shows as unconfirmed.
- [#1730](https://github.com/MitchReyno/InvenTree-Importer/issues/1730) (Medium, Pre-existing): an upload's unknown outcome is lost when its resend is refused before the server looks for it.
