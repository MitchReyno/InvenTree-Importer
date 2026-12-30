# Design assessment

## Context and grounding

Small changes to three existing owners. No new architecture.

## Goals and constraints

See the [proposal](proposal.md). A repeated command must never apply twice, a database error must still fail a read, and what sessions receive must not grow.

## Decisions and alternatives

### DL-1. A subject over its media limit becomes a blocking issue

`materialOf` turns only `MediaInputUnavailableError` with reason `capacity` into a `media_scope_limit` issue, one for each selected lot it affects, and carries on, so the lot's other problems show too. Media still being prepared, and lots that are only too much together, are told the same way, so none of them hides another. Blocking issues already stop review, preparation and approval. The subject's facts carry the marker `unavailable` in place of a media digest, so a review made while it had no media never counts as current.

### DL-2. Commands answered with a large state retain a receipt

`answeredByRead` (`intake-server/src/db/answered-by-read.ts`) runs the command, reads the state inside its transaction and retains only `{ revision }`. A replay does no work and is answered from a new read. Media edits, dismissals and instructions use it.

Rejected: raising the limit moves the problem, and retaining a compressed snapshot does too. Reading only after the commit was rejected because an edit whose result can't be read would then stay saved.

### DL-3. What a replay returns

The batch as it is by then, at the receipt's revision or later. That is what the client would read next anyway. A client that keeps a draft waiting behind the command must not take the answer's revision for it, or the draft would overwrite a change made in between. `revisionAfter` in the browser works the revision out from the request instead, for a held file selection and for the settings panel's queue. A selection older than what is on screen is refused by the delete dialog, which says how to reload it.

### DL-4. Review has no byte limit

The contract already bounds its lists (100 lots, 100 issues each, 101 instructions), and with DL-2 nothing stores it. Paging isn't needed.

## State, authority and failure behavior

| Field                                                                                           | Meaning                                                                           | Set by                                     | Cleared by | Read by                                              | Invariant                                                                   |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------ | ---------- | ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `idempotency_record.response_bytes` of `media_edit`, `operator_dismiss` and `operator_instruct` | `{ revision }` the command made (in the `media-json/1` envelope for a media edit) | The command's transaction, with its change | Never      | Nothing reads its value; its presence marks a replay | Present exactly when the change was applied; small whatever the batch holds |

A failed read inside the command rolls the change back. A replay's read takes no locks.

`media_input_capacity` and `operator_review_capacity` leave the codes that mark a batch unreadable (`processing/unreadable-batches.ts`): no read across batches can meet either now.

## Verification strategy

Each limit has a regression that failed before the fix, at the database for the first two.

Core flows touched:

- `review-lots-records`: Review opens with a lot over the limit. Evidence: `media-material.service.over-limit.integration.test.ts`.
- `approval-prepare`: that lot can't be prepared and the others can. Evidence: the same test.
- `review-dismiss-warning`: the retained answer changes. Evidence: `operator-review.integration.test.ts` and the 99-lot case in `operator-review.service.test.ts`.
- `capture-add-evidence` and `capture-remove-restore`: the retained answer of an edit changes. Evidence: `edit.service.large-batch.integration.test.ts` and `useEvidenceWorkspace.test.tsx`.

## Migration, rollout and recovery

No migration. Answers retained in the old form still count as replays, because only their presence is read.

## Risks and open decisions

None.
