# Design assessment

## Context and grounding

One hook, `frontend/src/media/useEvidenceWorkspace.ts`, owns the selection. The server already refuses a command at an old revision, so the browser only has to send the right one. The difficulty is the order of events: a command and a read each take time, and the operator can act while a read runs.

## Goals and constraints

The rule, from [the proposal](proposal.md): each selection belongs to the read or command it started from, and nothing else may change its revision.

## Decisions and alternatives

### DL-1. A selection is one value that one function writes

The files, their revision and the choice they come from are one value. `hold` alone writes it, keeps only files that are in the batch, and sets the draft mark. A choice is new each time the operator changes which files are selected, and each time a move starts on other files.

Rejected: keeping the three in separate state, as today. Review rounds 1 to 3 of `large-batch-limits` each found a path that wrote one and not another.

### DL-2. What may change it

| Event                                                                    | Files                    | Revision                  |
| ------------------------------------------------------------------------ | ------------------------ | ------------------------- |
| The operator selects, with nothing selected                              | the chosen files         | the revision on screen    |
| The operator changes a selection                                         | the chosen files         | kept                      |
| A snapshot is shown                                                      | those still in the batch | kept                      |
| Any change but a move is confirmed, sent at the selection's own revision | without removed files    | the one that command made |
| The same, sent at another revision                                       | without removed files    | kept                      |
| A move is confirmed                                                      | none                     | none                      |
| A reload started on this choice finishes                                 | those still in the batch | the reload's              |
| A reload started on another choice finishes                              | those still in the batch | kept                      |

A selection is cleared when its move is confirmed, before the read that follows, so files chosen during that read are a new selection. Nothing can be selected while a move is being sent or is unconfirmed, so what a confirmed move clears is always what it moved.

Trade-off: if the operator changes the selection while a reload runs, the reload doesn't count for it. A later command may then be refused, and the operator reloads again. The alternative is to act on files the operator chose before seeing the change.

### DL-3. An older snapshot is never shown over a newer one

`adopt` ignores a snapshot older than the accepted one. A reload can overlap a delete, and its answer must not take the page, and with it the selection, back.

### DL-4. Undo is sent at the revision its move made

The toast keeps `revisionAfter` of the revision the move was sent at. Any change since to the batch's media, someone else's or the operator's own, makes the server refuse Undo as a conflict. The page says so without naming who made it. Those still in the batch stay selected, as they do after any refused move. The message says how to move files back without saying what is selected, which can change while it shows.

Rejected: sending Undo at the revision on screen if the files are still where the move put them. It survives an unrelated change, but it overwrites someone who moved a file away and back on purpose.

Only saved media edits, uploads and fetched datasheets change this revision (`advanceMediaRevision` in `intake-server/src/media/batches.service.ts`). Agents publishing, decoding, lot edits and batch settings don't.

If the files are already back where Undo would put them, nothing is sent.

Rejected for this change: refusing only when one of the moved files was itself moved or deleted, or its old group is gone. The server would have to compare each file's latest move with the revision this one made, which needs a new contract field and a request that skips the usual revision check. [#1689](https://github.com/MitchReyno/InvenTree-Importer/issues/1689) tracks it.

Undo of a move isn't offered while files are selected, because it would replace that selection.

### DL-5. A message belongs to the command or reload it is about

The workspace has one place for its own messages. A command, reload or Refresh clears it when it starts, and the hook alone writes it. The failed read of an older one can't replace what a newer one shows, or any refusal. A command's own failure is always shown: a refused Undo takes the place at once, and every other failure uses the retained command's own message.

### DL-6. A command finishes when it is confirmed, not when the page has read again

The read after a saved command isn't waited for. The caller shows the command's toast and closes its dialog straight away. Nothing the operator starts during that read can be closed or replaced by the older command, and a saved delete can't be sent twice. If the read fails, DL-5 says so.

## State, authority and failure behavior

Nothing is persisted. The state lives while the workspace is open.

| Field                 | Meaning                                                          | Set by                  | Cleared by                | Read by                              | Invariant                                    |
| --------------------- | ---------------------------------------------------------------- | ----------------------- | ------------------------- | ------------------------------------ | -------------------------------------------- |
| `selection`           | the files selected, their revision and their choice              | `hold`                  | `hold` with no file left  | every selection command, `reconcile` | every file is in the accepted snapshot       |
| `retained`            | the request awaiting an answer, and its own words for a conflict | `send`                  | its answer, or Discard    | `confirmed`                          | it matches the retained command's payload    |
| `reporting`           | the latest command or read to start                              | its start               | any message shown at once | its failed read                      | an older read never replaces a newer message |
| toast `undo.revision` | the revision the move made                                       | the move's confirmation | the toast closing         | Undo                                 | no later change is included                  |

A lost answer keeps the request, and an exact retry settles the selection as the first answer would have.

## Verification strategy

- `useEvidenceWorkspace.sequence.test.tsx`: random sequences, whose seed a failure prints, against a simulated server. Events are select, delete, move, drag, Undo, upload, read, reload, retry, discard and changes elsewhere, with lost requests and answers. A second event can land before the server handles a request, before its answer arrives, before a read and before the read's answer. The test keeps its own account of what the operator saw. It checks that no command lands over another change, that none is refused when nothing changed, that every command the page allows is sent, that a retry repeats its request, and that no failed command goes unreported. Two scripted overlaps with random details reach cases that random steps seldom do.
- `useEvidenceWorkspace.test.tsx`: one regression for each case above.
- `MediaWorkspace.groups.test.tsx`: the toast's Undo sends the move's revision, and waits while files are selected.

Core flows touched: None. The commands sent and their handling are unchanged.

## Migration, rollout and recovery

None. A tab opened before the deploy behaves as it did.

## Risks and open decisions

- Undo is refused after any other saved media change in the few seconds the toast shows, the operator's own included: [#1689](https://github.com/MitchReyno/InvenTree-Importer/issues/1689).
