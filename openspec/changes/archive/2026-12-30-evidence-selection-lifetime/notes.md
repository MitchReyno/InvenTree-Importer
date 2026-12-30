# Implementation notes

PR-A carries the selection rule and Undo. PR-Z archives the change.

## Changes to the plan

- **2026-12-30T19:45+11:00, task 1:** a move first carried the choice it moved, so that its confirmation could tell another selection apart. With that check removed the sequence test still passed, because the page is frozen while a move is sent or unconfirmed. The check is gone and DL-2 says why.

## Unexpected challenges

- **2026-12-30T19:45+11:00, task 1:** the first generator missed two broken rules put in on purpose. It had no drag of an unselected file, and rarely put a change elsewhere and a new selection inside one reload. Both are now events, and up to two can land in one gap.

## Decisions made during implementation

- **2026-12-30T20:10+11:00, task 1:** the coordinating agent asked whether Undo could be refused only when a moved file or its old group had changed. That needs a new contract field, so the strict rule ships and the narrower one is #1689. A refused Undo now says why in its own words, also when the refusal comes from a retry.

## Reviews

- **2026-12-30T20:12+11:00, before review round 1, impact and adversarial pass:**
  - **Writers and readers** of the selection (search: `git grep -n "selection.current\|selectedRevision\|revisionFor\|state.select" frontend/src`): `hold` is the only writer. The readers are Delete N files, the move controls, drag, the upload queue's move into a group, and Undo.
  - **Order:** the selection is settled before the read after a command, not after it. `retry` now returns after the same steps as a first send.
  - **Broken on purpose**, each rule in turn, four runs of 100 sequences each: a reload that counts for any selection, no pruning, always or never moving on, and a move that never clears are caught every time. Moving on to the answer's revision is caught three times in four. A drag at the old selection's revision, and showing an older snapshot, are caught one time in four, so each also has its own test.
  - **Tried:** Undo after the file was moved elsewhere, after the operator's own later change, and with other files selected. The second is refused too, which the design accepts.
  - Two fixtures answered a restore with an older revision than the delete before it. They now give the next one.

- **2026-12-30T20:23+11:00, review round 1 (`c8b5fee3c`):** nothing met the bar. Three smaller findings are answered.
  - Pre-existing, from #206: Undo sends nothing when someone has already moved the files back. That is what Undo is for, so the requirement now says it.
  - Introduced: the simulated server moved files it no longer had, and a retry whose first send was lost could have changed its key unseen. Both are now checked.

- **2026-12-30T20:23+11:00, before review round 2, impact and adversarial pass:**
  - **Readers** of a refusal (search: `git grep -n "failureNow\|UNDO_REFUSED\|unconfirmedUndo" frontend/src/components/media`): the toast's Undo, and the retry and discard buttons, which each clear the mark. Only a revision conflict gets the new message; any other refusal keeps its own.
  - **Tried:** Undo refused at once, and lost and then refused on retry; both have a test. Followed in the code: lost and then saved, and lost and then discarded before another command is refused. Neither shows the message.
  - A run of 1,000 sequences found that the test, unlike the app, moved an upload someone had already placed. The test now matches `MediaWorkspace.tsx`.

- **2026-12-30T20:35+11:00, review round 2 (`52fa4f20d`), all Introduced:** nothing met the bar. Four smaller findings are fixed.
  - Two had one cause: the message for a refused Undo, and a reload's clearing of messages, could land on another request. The words for a conflict now travel with the request they belong to, in `retained`, and a reload clears messages when it starts. `MediaWorkspace.tsx` no longer keeps a mark of its own.
  - The message told the operator to reload a selection that was empty when the file had been deleted.
  - The simulated server started at a revision the real one can't have, and refused a removed file with the wrong code. Round 1 had found faults of the same kind, so every behaviour of it was then compared with the server.

- **2026-12-30T20:35+11:00, before review round 3, impact and adversarial pass:**
  - **Simulated server**, each against its source in `intake-server/src/media`: the first revision (`schema.ts`), one more for each edit and upload (`edit.service.ts`, `media.service.ts`), the revision check before any other (`batches.service.ts`), unknown and then removed files refused (`edit.service.ts`, `removal/`), restore only of a removed file and back into its group, what a snapshot lists (`projection.ts`), and what a replay returns (`db/answered-by-read.ts`). Groups are never retired in it, so a restore to a retired group isn't covered.
  - **What else a finished command or read writes** (search: `git grep -n "setError(\|setToast(" frontend/src/media frontend/src/components/media/MediaWorkspace.tsx`): a failed read after a save still replaces an earlier message, which is right, since it is newer.
  - **Tried** in the running app with two pages: move a file, add a group in the other page, then Undo. It is refused with its message, and the file stays selected in its new group.

- **2026-12-30T21:00+11:00, review round 3 (`3da92f654`), all Introduced:** nothing met the bar, but two kinds of small finding came back, so the loop stopped and the coordinating agent agreed how to go on.
  - A failed reload could replace a newer refusal. DL-5 now states the rule for every message, on the condition that a failed command is never left unreported.
  - The sequence offered Undo where the page wouldn't, and the new Undo tests started at a revision the server can't have. Both are fixed. Older fixtures stay with #1683. A fixture fault that doesn't change what a test proves is from here on recorded and not reviewed again.

- **2026-12-30T21:00+11:00, before review round 4, impact and adversarial pass:**
  - **Every writer of the message** (search: `git grep -n "setError\|setErrorText\|report(" frontend/src/media/useEvidenceWorkspace.ts frontend/src/components/media/MediaWorkspace.tsx`): the failed reads after a save, a crop and a reload give way to anything newer. A refused Undo, a check before sending and a failed Refresh are shown at once.
  - **Broken on purpose** again, three runs of 60 sequences each: losing a refusal, a reload that counts for any selection, moving on to the answer's revision, and a drag at the old selection's revision are caught every time. A reload that always reports is caught two times in three, and has its own test. A refusal that gives way can't be reached in the page, which refuses a reload while a command is out, so a hook test covers it.
  - The first mount of a cold run could take longer than `waitFor`'s default second, which failed a run now and then. It now waits up to ten. The count went from 100 to 60 to stay within the file's time budget.

- **2026-12-30T21:03+11:00, review round 4 (`11a71a5fc`), both Introduced:** nothing blocking.
  - A failed Refresh could still replace a newer refusal, because the page wrote the message itself. The round 3 search listed it as shown at once, which was wrong. Refresh is now a hook command under DL-5, and the hook no longer offers a way to write the message.
  - The refusal said the files were still selected, which a reload could make untrue while it showed. It now says what to do whatever is selected.
  - Recorded, not reviewed again: the model offers Undo before the toast's read ends, one crop names a version the fixture lacks, and some confirmed moves leave the file ungrouped. None changes what its test proves.

- **2026-12-30T21:03+11:00, before review round 5, impact and adversarial pass:**
  - **Every writer of the message** (search: `git grep -n "setErrorText\|setError(\|report(" frontend/src/media/useEvidenceWorkspace.ts`): four failed reads, all through `startReporting`; a refused Undo and two checks before sending, at once. Nothing outside the hook writes it.
  - **Every caller of `refresh`** (search: `git grep -n "refresh\b" frontend/src/components/media/MediaWorkspace.tsx`): the two in the upload queue handle their own failure and stay silent here. Refresh now also clears an old message when it starts, as a reload does.

- **2026-12-30T21:20+11:00, review round 5 (`c4561028f`):** nothing blocking.
  - Pre-existing, from #206: after a delete was saved, its dialog's Delete could be pressed again while the page read the batch, and the second request was refused as a conflict. Reproduced and fixed here. Round 6 replaced that fix with DL-6.
  - Introduced: the sequence test couldn't see a command that silently does nothing. It now checks that every command the page allows is sent.
  - Recorded, not reviewed again: the restored file in the removal tests keeps an attachment choice the server would have cleared. Those tests don't read it.

- **2026-12-30T21:20+11:00, before review round 6, impact and adversarial pass:**
  - **Other controls that could send again during the read after a save** (search: `git grep -n "state.send(\|state.edit(\|state.move(\|restore(" frontend/src/components/media/MediaWorkspace.tsx`): the saved snapshot is shown before that read, so a moved file is in its group, a restored file has left Deleted files, and each editor closes before the read starts. Only the delete dialog kept its old files.
  - **Broken on purpose:** a delete of several files that does nothing, as in #1678, now fails the sequence test.

- **2026-12-30T21:44+11:00, review round 6 (`b0bc55f61`):** nothing blocking.
  - Pre-existing, from #206: an earlier delete, still reading the batch, could close a newer delete's dialog. It has the same cause as the repeated delete of round 5: a command finished only after its read. DL-6 removes that wait for every caller, so round 5's flag is gone.
  - Introduced: the sequence test could ask for an upload's move, or another command during an upload, that the page wouldn't send, and so fail at random. It now takes no other command while an upload is placed, as `blocked` does.
  - Recorded, not reviewed again: the removal tests start from files with no original version. The new test doesn't read them.

- **2026-12-30T21:44+11:00, before review round 7, impact and adversarial pass:**
  - **Every caller that acts after a command** (search: `git grep -n "await state\.\|await restore(\|state.retry()" frontend/src/components/media/MediaWorkspace.tsx`): delete, move, Undo, Restore, Retry and an upload's placement. Each uses the saved answer, which is shown before it continues, and none reads what the later read brings. The next upload reads the batch for itself.
  - **The crop dialog** still waits for its read, and stays busy and open until then, so nothing can overlap it.
  - **Longer runs** found one more fault in the test's own account, after 456 sequences: it kept a deleted file selected until the step ended, though the page drops it at once. Fixed, and 1,800 further sequences pass.
  - **Broken on purpose:** each of eight rules, waiting for the read included, fails a fixed test every time. Of the seven that were also run against the sequence test, it caught three in every one of three runs and two in some. It missed the other two, which only their fixed tests cover.

- **2026-12-30T21:52+11:00, review round 7 (`e55ccba21`), both Introduced and in tests only:** nothing blocking.
  - The test of Undo's revision could press Undo before the newer revision was on screen, and so prove less than it says. It now waits for the group the other operator added.
  - Recorded, not reviewed again: the sequence sends a delete of several files at an old revision, which the dialog stops first. The hook has no such check of its own, so sending it is what shows that an old revision is kept and refused.

- **2026-12-30T21:52+11:00, before review round 8, impact and adversarial pass:** a change to one test. With Undo sent at the revision on screen instead, that test now fails. No other test presses Undo expecting a newer revision on screen (search: `git grep -n "name: 'Undo'" frontend/src/components/media/MediaWorkspace.groups.test.tsx`).

- **2026-12-30T22:38+11:00, review round 8 (`cb0173375`) and delivery:** no findings. PR-A merged as [#1688](https://github.com/MitchReyno/InvenTree-Importer/pull/1688) and closed #1675, #1678 and #1679.

- **2026-12-30T22:42+11:00, archive (PR-Z):**
  - **Impact and adversarial pass before review:** each synced requirement and scenario was compared with the merged code. No other active change edits these requirements, and no active link names the old path.
  - **Review:** nothing blocking. Round 1 (`1cfa309b3`) asked for #1683 to be called Pre-existing here. Round 2 (`5a39fb230`) asked for this record. Both are done.

## Open items

- [#1689](https://github.com/MitchReyno/InvenTree-Importer/issues/1689) (Low, Introduced): an unrelated media edit since the move refuses Undo too. Left because it is rare, nothing is lost, and the fix needs a contract field.
- [#1683](https://github.com/MitchReyno/InvenTree-Importer/issues/1683) (Low, tests only, Pre-existing, introduced by `large-batch-limits`): older regressions that start from states the server can't have. The fixture notes of rounds 4 to 7 above are more of the same kind.
