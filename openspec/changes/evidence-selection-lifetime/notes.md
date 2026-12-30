# Implementation notes

PR-A carries the selection rule and Undo. PR-Z archives the change.

## Changes to the plan

- **2026-12-30T20:05+11:00, task 1:** a move first carried the choice it moved, so that its confirmation could tell another selection apart. With that check removed the sequence test still passed, because the page is frozen while a move is sent or unconfirmed. The check is gone and DL-2 says why.

## Unexpected challenges

- **2026-12-30T20:05+11:00, task 1:** the first generator missed two broken rules put in on purpose. It had no drag of an unselected file, and rarely put a change elsewhere and a new selection inside one reload. Both are now events, and up to two can land in one gap.

## Decisions made during implementation

None beyond the design.

## Reviews

- **2026-12-30T20:10+11:00, before review round 1, impact and adversarial pass:**
  - **Writers and readers** of the selection (search: `git grep -n "selection.current\|selectedRevision\|revisionFor\|state.select" frontend/src`): `hold` is the only writer. The readers are Delete N files, the move controls, drag, the upload queue's move into a group, and Undo.
  - **Order:** the selection is settled before the read after a command, not after it. `retry` now returns after the same steps as a first send.
  - **Broken on purpose**, each rule in turn, four runs of 100 sequences each: a reload that counts for any selection, no pruning, always or never moving on, and a move that never clears are caught every time. Moving on to the answer's revision is caught three times in four. A drag at the old selection's revision, and showing an older snapshot, are caught one time in four, so each also has its own test.
  - **Tried:** Undo after the file was moved elsewhere, after the operator's own later change, and with other files selected. The second is refused too, which the design accepts.
  - Two fixtures answered a restore with an older revision than the delete before it. They now give the next one.

## Open items

None.
