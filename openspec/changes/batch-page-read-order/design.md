# Design assessment

## Context and grounding

`Batch.tsx` holds an **accepted** batch, which every edit names, apart from the cached Capture read. The issues come from four places deciding on their own what a different revision means. Complexity: low in code, moderate in event order.

## Goals and constraints

- Unsaved input is never lost, and an edit never names a revision whose values its form didn't show.
- A real change by another client is still announced wherever it is held back.
- A read that fails still says so.

## Decisions and alternatives

### One rule for the four issues

`batchStanding` in `capture/batch-standing.ts` takes the revisions the page has seen and what it is doing, and answers four questions: adopt the newer batch, show it, read Capture for it, or say it is held back. It is pure, so its cases are unit tested. #1413 has its own cause and its own fix.

Rejected: a patch per banner. Each would again compare revisions without knowing of the others' reads.

### When a newer batch is adopted

On every tab but Changes, once nothing is unsaved and no command is unanswered. Changes keeps what is being approved.

### Processing shows the newest batch even over a draft

Processing is where agents change the batch while the operator types. It shows the newest lots, and the draft keeps the accepted revision: the forms get the accepted batch, everything else the shown one. Rejected: holding the page back with a banner. Its only way on would be to discard the draft.

The newest batch waits for the review of it while that is being read, so the two change together.

### Processing isn't remounted when it follows

A remount would drop an open drawer and the key of a command still to be retried. Processing is keyed by the revision last saved or loaded here, not the one shown. `ReadingEdit` was the only form there that copied the batch's values when it mounted. It now follows new readings while untouched, as an old value saved at the new revision would overwrite the new one. Question forms start empty, and the Records fields it shares already follow in Review.

### Commands say when they are unanswered

`CommandTrackContext` counts commands from sending to answer. `ManualWorkspace` counts until its list is read again, so the page isn't remounted before the list shows what the command made. An unanswered command explains only a change first read since it was sent. A change already announced stays announced, so a banner's button can't vanish because pressing it saved a field. The default runs the command alone, so components outside a batch need no provider.

### Keep the newest when a reply is late

Every accepted value goes through one function, which never puts an older revision over a newer one in the cache or on the page.

## State

Nothing is persisted. State held by the mounted page:

| Field             | Meaning                                          | Set                                | Cleared                   | Read by            | Invariant                                          |
| ----------------- | ------------------------------------------------ | ---------------------------------- | ------------------------- | ------------------ | -------------------------------------------------- |
| `accepted.batch`  | The batch every edit names                       | First read, save, reload, adoption | Page unmount              | Edits, forms, rule | Its revision never goes back                       |
| `accepted.loaded` | The revision last saved or loaded here           | First read, save, reload           | Page unmount              | Processing's key   | Adoption leaves it alone                           |
| `captureAskedFor` | The newer revision Capture was read again for    | When the rule asks for the read    | Replaced by a later one   | Rule               | At most one read for each revision                 |
| In-flight count   | Commands sent and unanswered                     | A command is sent                  | It is answered or refused | Automatic reload   | Zero once every command settled, failures included |
| `sentAt`          | The newest revision read when the first was sent | The count leaves zero              | The count returns to zero | Rule               | Set exactly while the count isn't zero             |

## Risks

- **A review that stays behind is waited for quietly.** Every change sends a hint that has both read again, and without live updates the review is polled. A read that fails is still announced.
- **A draft on Processing can be on values the page no longer shows.** The server refuses its save, as it did before, and the draft stays. #1307 covers what follows.

## Verification strategy

- `batch-standing.test.ts`: each case of the rule.
- `Batch.order.test.tsx`: each issue in one fixed order, on a simulated server that cites the intake server for what it models.
- `Batch.order.sequence.test.tsx`: random orders of new lots, saves, hints, late and failed reads, lost connections, tab changes and remounts.
- Core flows: None. The change alters what the page shows between reads, not what any flow sends or stores.
