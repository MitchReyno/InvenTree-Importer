# Implementation notes

PR-A carries the selection rule and Undo. PR-Z archives the change.

## Changes to the plan

- **2026-12-30T20:05+11:00, task 1:** a move first carried the choice it moved, so that its confirmation could tell another selection apart. With that check removed the sequence test still passed, because the page is frozen while a move is sent or unconfirmed. The check is gone and DL-2 says why.

## Unexpected challenges

- **2026-12-30T20:05+11:00, task 1:** the first generator missed two broken rules put in on purpose. It had no drag of an unselected file, and rarely put a change elsewhere and a new selection inside one reload. Both are now events, and up to two can land in one gap.

## Decisions made during implementation

- **2026-12-30T20:55+11:00, task 1:** the coordinating agent asked whether Undo could be refused only when a moved file or its old group had changed. That needs a new contract field, so the strict rule ships and the narrower one is #1689. A refused Undo now says why in its own words, also when the refusal comes from a retry.

## Reviews

- **2026-12-30T20:10+11:00, before review round 1, impact and adversarial pass:**
  - **Writers and readers** of the selection (search: `git grep -n "selection.current\|selectedRevision\|revisionFor\|state.select" frontend/src`): `hold` is the only writer. The readers are Delete N files, the move controls, drag, the upload queue's move into a group, and Undo.
  - **Order:** the selection is settled before the read after a command, not after it. `retry` now returns after the same steps as a first send.
  - **Broken on purpose**, each rule in turn, four runs of 100 sequences each: a reload that counts for any selection, no pruning, always or never moving on, and a move that never clears are caught every time. Moving on to the answer's revision is caught three times in four. A drag at the old selection's revision, and showing an older snapshot, are caught one time in four, so each also has its own test.
  - **Tried:** Undo after the file was moved elsewhere, after the operator's own later change, and with other files selected. The second is refused too, which the design accepts.
  - Two fixtures answered a restore with an older revision than the delete before it. They now give the next one.

- **2026-12-30T20:45+11:00, review round 1 (`c8b5fee3c`):** nothing met the bar. Three smaller findings are answered.
  - Pre-existing, from #206: Undo sends nothing when someone has already moved the files back. That is what Undo is for, so the requirement now says it.
  - Introduced: the simulated server moved files it no longer had, and a retry whose first send was lost could have changed its key unseen. Both are now checked.

- **2026-12-30T21:00+11:00, before review round 2, impact and adversarial pass:**
  - **Readers** of a refusal (search: `git grep -n "failureNow\|UNDO_REFUSED\|unconfirmedUndo" frontend/src/components/media`): the toast's Undo, and the retry and discard buttons, which each clear the mark. Only a revision conflict gets the new message; any other refusal keeps its own.
  - **Tried:** Undo refused at once, and lost and then refused on retry; both have a test. Followed in the code: lost and then saved, and lost and then discarded before another command is refused. Neither shows the message.
  - A run of 1,000 sequences found that the test, unlike the app, moved an upload someone had already placed. The test now matches `MediaWorkspace.tsx`.

## Open items

- [#1689](https://github.com/MitchReyno/InvenTree-Importer/issues/1689) (Low, Introduced): an unrelated media edit since the move refuses Undo too. Left because it is rare, nothing is lost, and the fix needs a contract field.
