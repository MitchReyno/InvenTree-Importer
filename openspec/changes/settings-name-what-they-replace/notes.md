# Implementation notes

## Departures, surprises and open items

- 2027-01-02T11:38+11:00, task 1: the server composes the whole settings from what is saved and the edit, then runs its existing complete-state code. The purchase order hook composes them too before the lock, and reads nothing from InvenTree for a save that will be refused.

- 2027-01-02T11:38+11:00, task 1: a draft whose kind a save changes is now refused as `setting_changed` while it is in use, because its base can't match. `reference_draft_kind_changed` still covers a retired one.

- 2027-01-02T11:38+11:00, task 1: the main spec's "without silent rebasing" and "stays at its own save's revision" still hold, since the batch revision check stays. The delta only adds requirements.

- 2027-01-02T12:20+11:00, task 4: `base` and `kept` live in the settings form with the values, not in a ref beside it, so Discard and following reset all three at once.

- 2027-01-02T12:20+11:00, task 4: the stock defaults are sent only when one of them changed. Each save used to send all of them, so a title could be refused for a default somebody else saved.

- 2027-01-02T12:20+11:00, task 4: a logo chosen while Keep was reading counted as allowed by that press. The seeded test's model showed it. Keep now compares the chosen logo too.

- 2027-01-02T13:05+11:00, task 4: an edit put back while its save's answer was lost is an edit of its own, because the save may have landed. The page already did this. The seeded test first took it for an edit nobody made, so its model now follows it until the save is answered.

- 2027-01-02T14:09+11:00, task 4: the seeded test found an edit dropped when Keep was pressed again after a refusal. What a permission remembered as the earlier value was the operator's own, for fields not in conflict. `Introduced`, and fixed here.

- 2027-01-02T14:09+11:00, task 4: a second logo, chosen while the first was unconfirmed, was dropped unsent if the first was then refused. `Pre-existing`, from #87. The seeded test found it ([#1929](https://github.com/MitchReyno/InvenTree-Importer/issues/1929)), and it is fixed here.

- 2027-01-02T14:09+11:00, task 4: the seeded test opens every fourth seed with one of two exact orders, because random events almost never reach a logo chosen in Keep's read or one uploaded while text is composed. CI's count runs both.

- 2027-01-02T14:18+11:00, task 4: with a logo waiting, unticking No supplier on a kept supplier counted as putting it back, so the supplier went and the logo with it. `Introduced`, and fixed here. The seeded test found it. `logoWaitsFor` is now the one rule for a waiting logo, and both `mergeSaved` and `afterChange` use it.

- 2027-01-02T14:18+11:00, task 4: the seeded test ran with time moving by itself, so a seed could give another result on a slower machine. Only its events move time now. Two of its failures were its own: it typed after its last round, and it forgot an uploaded logo when a later one was refused.

- 2027-01-02T15:05+11:00, plan: split into two PRs. The design said one was needed, because two would mean reading both shapes. That was wrong: the page can send the new shape first, with the values its save was going to replace anyway, and change its own logic afterwards.

- 2027-01-02T15:05+11:00, plan: #1913 moved to #1925, because it is small and High. Its first review found that reading before the upload let the upload go by itself after access returned. `Introduced` there, and fixed before it merged. Any save that reads first needs the same check.

- 2027-01-02T15:05+11:00, task 1: the rule moved to `contracts/src/replaced-value.ts`, which knows nothing about settings. Behaviour is the same. PR-A holds only what the server asks, whether a save may replace what is saved. How a form's value stands and what a permission allows come with the page, their only caller.

- 2027-01-02T15:30+11:00, task 1.5: a save works out what it replaces as it is sent, from the batch at the queue's revision (`standsOn`). A settings draft can wait behind another save, so what it was queued from can be out of date. A retry repeats the change kept with its key.

- 2027-01-02T15:30+11:00, task 1.5: Keep reads the review before the batch when instructions were changed here. Instructions saved between the two reads are then refused.

- 2027-01-02T15:30+11:00, task 1.5: text composed while newer instructions arrived was queued over the newer ones, because it had no draft yet. Newer text now waits for composing to end. `Pre-existing`, and newly important because the text now says what it replaces.

- 2027-01-02T15:30+11:00, task 1.5: [#1935](https://github.com/MitchReyno/InvenTree-Importer/issues/1935), [#1930](https://github.com/MitchReyno/InvenTree-Importer/issues/1930) (both introduced by #1925) and #1929 (`Pre-existing`, from #87) have their `TODO` markers here. `Pre-existing` for this change.

- 2027-01-02T17:50+11:00, plan: `valueStanding` and `permissionStanding` are a pull request of their own, from `main`, because `edit-saved-values-one-way` needs `valueStanding` before PR-B is ready. `permissionStanding` goes with it, to keep the rule in one place.

- 2027-01-02T17:54+11:00, plan: the page's work is split again. PR-B is now the merge alone, and the page is PR-C.

- 2027-01-02T17:54+11:00, task 3: random forms put through the merge found one fault. With no order saved before, accepting one of the order's choices took the whole saved order as `base`, a refused choice included, so the next comparison saw no conflict. `Introduced`, and fixed here.

- 2027-01-02T18:32+11:00, task 4: once #1961 put a permission back when its logo was gone, the page had to ask at that moment. A supplier kept only for a logo now follows what is saved when the logo is refused. That needs its own save to be refused first, because settings go before the logo.

- 2027-01-02T18:32+11:00, task 4: **Keep my edits** shows that it is reading, and keeps focus. A failed read still shows nothing. `Pre-existing`.

### For other forms that want this rule

Harder than planned:

- **Comparing is the easy part. What counts as one value is hard.** A supplier, No supplier and the new record it names have to be decided together. Most faults found here came from comparing one part with the wrong thing. Decide the units first, and compare each with what that unit was taken from.
- **When a permission ends.** It needs the draft it covers and the value from before it. Without the second, putting a draft back sends the old value over the newer one.
- **A change the value doesn't show yet**, such as a file still uploading. It has to count as an edit everywhere the value is compared, hence `pending`.
- **An edit made between the page's own calls.** Keep reads twice and then writes. Only a seeded test that puts events between those calls found those faults.
- **A lost reply.** Until it is answered, the saved value may be either one, so a put-back is an edit of its own.

What wouldn't suit every form:

- **Merging two edits of one record field by field.** It suits a record nobody else uses yet. A form whose fields depend on each other, such as a quantity and its unit, should treat them as one value.

- **Values instead of versions.** It is right where a saved value means the same whoever wrote it. It can't tell that something was approved, counted or sent in between. A form that must notice that needs the version as well.

- **Following newer values while open.** It suits a form that saves by itself. One with its own Save button may need to show what changed first.

- **Exact text.** A quantity that can be written as 1 or 1.0 needs its own `same`, used on both the page and the server.

- 2027-01-02T21:24+11:00, task 4: an unconfirmed upload used to replace a conflict in the queue, so dropping it lost the conflict. The queue now keeps both, and works out which the operator decides first.

- 2027-01-02T21:24+11:00, task 4: #1925's test of a photo added elsewhere expected a press of Keep. The upload now sends itself again, so it expects none.

- 2027-01-02T21:24+11:00, task 4: the seeded test drops logos too, and checks that Keep waits exactly while one is on its way. In the first 1,400 seeds it failed at three, all its own: it took an upload from a form since reloaded for one of the new form's.

- 2027-01-02T22:14+11:00, task 4: a conflict over the supplier names both. It can come at the revision the page already has, once a permission has ended, so it compares whenever the batch read is not older than the page. It appears once the newer batch is read, which live updates and the poll do without a press.

- 2027-01-02T22:14+11:00, task 4: broke 28 rules of the queue and the panel in turn. Three had no test that failed: dropping a send on its way, a logo that got no answer while Keep reads, and the field after a logo is dropped. Each has one now.

## Review rounds

- 2027-01-02T14:09+11:00, round 1, `gpt-6.3-astra` on 235b05e9a: 3 blocking, 3 not. All fixed.
  - `Pre-existing`, blocking: a logo chosen in Keep's read replaced another client's under the same supplier name. A waiting logo is now a change to that field.
  - `Introduced`, blocking: when both clients first turned on a purchase order, its other two choices were merged as if nobody had made them. Each part is now compared as it was given.
  - `Pre-existing`, blocking: a logo uploaded while instructions were composed stayed unsaved. Both are now sent when composing ends.
  - `Introduced`: the server took a new record the settings start using without its base. It now refuses it, as it did for one they stop using.
  - The seeded test didn't follow the logo. It does now, with its own revision.
  - The design said an instruction retry gives its first answer. It gives the review as it is by then.
- Two of these and the seeded test's fault share one rule: compare each part of a setting with what that part came from, and give back only what was in conflict. `mergeSaved` and `mergedRecord` are the only places that merge. `afterSave` goes through them. `putBack`, `withLogo` and `afterChange` take whole settings, so the rule doesn't reach them.
- 2027-01-02T15:05+11:00: from the next round on, a fresh Claude Opus 5.6 reviews instead of `gpt-6.3-astra`.
- 2027-01-02T15:48+11:00, impact check before PR-A's first round. Searched for every other use of `batch_settings`, the instructions route and `revision_conflict`. Only the Records fixture still reads the edit unchanged, for its stock defaults. A 412 is already a conflict on every page. Tried to break it with a lost reply then Retry, a draft waiting behind another save, a review older than this page's own save, and text composed over a newer save.
  - Found: nothing checked that an edit is based on what Keep read, or on what the panel followed. Both have tests now, and each fails without its line.
- 2027-01-02T16:07+11:00, PR-A round 1, a fresh Claude Opus 5.6 on d164a65e8: 2 blocking, 4 not.
  - `Introduced`, blocking: instructions seen while text was typed over them were never followed after that text went, so old ones stayed on the page as saved. The panel marked each version as followed even when it couldn't show it. It now keeps no mark. It follows a review at least as new as its own last save, whenever nothing is typed or unconfirmed.
  - `Introduced`, blocking: **Keep my edits** pressed twice could change what a lost save replaced, so its retry was another request. A second press is ignored, and a save is kept whole with its key.
  - `Introduced`, found while fixing that: the read after a refused stock default could also change a later save whose answer was lost. Keeping the save whole covers it.
  - `Introduced`: two comments said only that the queue freezes a payload, and one fixture was misformatted. Both fixed.
  - `Pre-existing`: after Keep, a setting put back to its first value can be taken for no change. PR-C fixes it with #1694, because its queue holds no saved values.
  - `Introduced`, accepted in the design's risks: Processing and the evidence groups can only discard after a conflict.
- 2027-01-02T16:25+11:00, impact check before round 2. Listed again everything that sets `standsOn`, `stockBase` or a lane's saved value. Only settings and the logo add to a payload as they send, and both are now kept by key. An instruction's base can't move while its answer is missing. Tried a review from before this page's own save, a second Keep, and a refusal's read that answers after a later save was lost.
  - Found: a first fix for the instructions let that older review replace text just saved here. The rule above has no such case, and a test covers it.
- 2027-01-02T16:55+11:00, PR-A round 2, a fresh Claude Opus 5.6 on f28f9bed0: 1 blocking, 1 not.
  - `Introduced`, blocking: kept instructions put back before they were sent went over the newer ones, because Keep moved the value that a put-back is compared with. What Keep read is now held apart, and ends when the draft is put back, saved or discarded.
  - `Introduced`: the tests' stand-in for the server took stock defaults without comparing their base. It now compares them as the server does.
- 2027-01-02T16:55+11:00, rule shared by both rounds: **Keep changes only what the next new request replaces.** Twice it moved a value that something else read too, a retry and then a put-back. Listed every reader since. `standsOn` and `keptOver` are read only when a request is first sent, and the request is then kept by its key. Keep no longer touches the queue's saved values.
- 2027-01-02T17:40+11:00, PR-A round 3, a fresh Claude Opus 5.6 on 491b63f4f: nothing blocking, 5 smaller.
  - `Pre-existing`, left for PR-C under #1676: instructions put back while the conflict waits, or while Keep reads, are still sent over the newer ones by Keep. The queue keeps any draft during a conflict. PR-C needs a regression for both moments.
  - `Introduced`, all fixed: two guides named the wrong scope or owner, the tests' stand-in for the server gave unchanged records a new version, and some panel tests showed a review at a revision the page would never pass.
- 2027-01-02T17:58+11:00, impact check before PR-B's first round. Nothing imports the merge yet, and the two new functions in contracts change nothing for the server. Tried to break the merge with 20,000 random sets of forms: nothing edited here is lost, nothing in conflict moves, what isn't edited follows, and a permission ends when its draft is put back or a later value is saved.
  - Found: the purchase order fault above. Six rules also had no test that failed without them, and have one now.
- 2027-01-02T18:06+11:00, round 1 on 52732cb5e, a fresh Claude Opus 5.6: nothing wrong in normal use, and a test gap that had to be closed. All findings are `Introduced`.
  - The tests missed six ways to break them, mostly a caller's own comparison being ignored. Covered now.
  - The comments didn't say what a change still on its way, a looser comparison or an unanswered save means. They do now.
  - A permission given while only an upload waits has a draft equal to its earlier value, so it lasted after that upload failed. Left for PR-B at first.
- 2027-01-02T18:06+11:00, impact check before round 2: only comments and tests changed. Nothing calls either function yet, and the server's comparison is as it was. Broke the functions in 13 ways, and a test failed each time.
- 2027-01-02T18:14+11:00, round 2 on 45350c165, a fresh Claude Opus 5.6: nothing blocking, 4 smaller. All `Introduced`, and fixed.
  - The permission above is now put back once nothing waits, by asking that before whether it lasts.
  - Two more faults in `valueStanding` passed the tests, both with a change on its way. The comment on a permission didn't explain its three results. Round 1's entry claimed too much.
- 2027-01-02T18:14+11:00, impact check before round 3: asking in the other order changes an answer only when a permission's draft equals its earlier value. Nothing calls it yet. Broke the functions in 16 ways, and a test failed each time.
- 2027-01-02T18:23+11:00, round 3 on 58e13f84b, a fresh Claude Opus 5.6: nothing blocking, 3 smaller, all `Introduced`. Three rounds in a row found a combination with no test. PR-B replaces the single cases with a table of every combination, each also with a change on its way and with a caller's own comparison.
  - For PR-C: a finished upload has to join its supplier before the permission is asked about again.
- 2027-01-02T18:20+11:00, PR-B round 1, a fresh Claude Opus 5.6 on 55d54b9ca: 1 blocking, 3 not. All `Introduced`, and fixed.
  - Blocking: a supplier replaced here by one that a Part names hid another client's edit to the replaced one, and the next save dropped it. Only the record chosen now was compared. Both are now, while the saved settings still use the first.
  - A permission that covered a waiting logo didn't end fully when the supplier changed again, so the logo could go over another client's without being asked about.
  - Putting back which order is used took the order's other choices as seen, as in the fault found before this round. One helper now does both.
  - A test comment hid that Lots without a number was never in conflict in the tests.
- 2027-01-02T18:20+11:00, impact check before PR-B round 2. The random forms had passed because none held a record that only a Part names, or a logo. With both added, 20,000 pass.
  - Found: a first fix also asked when both clients had replaced the supplier alike. And once a logo failed, a permission with nothing left unsaved stayed, so the next edit of that supplier would have been refused. Both fixed.
- 2027-01-02T19:18+11:00, PR-B round 2, a fresh Claude Opus 5.6 on b65dd0fc1: 1 blocking, 3 not. All `Introduced`, and fixed.
  - Blocking: a confirmed save of another setting ended a supplier's permission while its logo waited, and took the other client's logo as seen. The logo then replaced it without being asked about again.
  - In the same way, a supplier followed a rename while its logo waited.
  - A replaced new record could be held as it was typed, not as it was saved, after a permission ended.
  - The design's state table was behind the code.
- 2027-01-02T19:18+11:00, rule shared by both rounds: **a supplier whose logo waits has an unsaved change, whoever asks.** Each fault was a step that compared it without knowing. Three ways were weighed: pass the logo to every step, as before; refuse every save while one waits; or hold it in the form's state. The last was chosen, because a step can't leave it out. It wasn't enough alone: the supplier must also wait for its logo before it is sent.
- 2027-01-02T19:18+11:00, impact check before PR-B round 3. Nothing imports the merge yet. Searched for every call that compares a supplier (`valueStanding`, `permissionStanding`, `sameUnit`, `comparing`, `mergedRecord`): each now asks the form's state. The random forms never saved anything or joined a logo, which hid these faults, so a seeded test of two clients now runs the merge in order.
  - Found by it: a supplier changed while its logo waited kept the other client's logo as if the operator had chosen it.
  - Found by the random forms in the fix for that: a logo the operator had removed came back. A permission now holds the form as the operator had it.
  - 16,000 seeds and 20,000 random forms pass. Each rule was broken in turn, and a test failed each time.
- 2027-01-02T19:40+11:00, PR-B round 3, a fresh Claude Opus 5.6 on 4645134e5: blocking, one cause reached in three ways, and three smaller. All `Introduced`.
  - Blocking: after **Keep my edits** with a logo waiting, the permission wasn't brought up to date when the upload failed or joined. A later edit could then remove another client's logo, undo the operator's own removal, or bring an older logo back.
  - The seeded test fails at seed 27701, so the entry above is true only for the seeds it ran. CI's seeds didn't reach it, and the test never changed the supplier's choice.
  - A comment on records no setting uses claimed too much.
  - For PR-C: follow the saved values whenever nothing is unsaved, at the same revision too, and keep a second logo chosen while the first is unconfirmed.
- 2027-01-02T20:02+11:00, design changed after three rounds with one cause. **An upload and a permission never overlap.** Three ways were weighed: keep the logo out of a permission's life, as now; keep patching how a permission follows a logo; or give the logo a server setting of its own. The first removes the class, and the merge lost a field, two helpers and every special case for a logo. Keep now waits for an upload, which has a time limit, and the operator can drop it.
  - A photo added elsewhere no longer needs Keep before the logo goes. That changes one regression from #1925 in PR-C.
- 2027-01-02T20:11+11:00, own pass before PR-B round 4. The random orders now have uploads that fail, hang, lose their answer, are retried or are dropped, and a supplier switched to No supplier and back. The random forms also confirm a save of only part of what changed. They found three more faults, none about logos. All `Introduced`, and fixed with a regression each:
  - Once a permission had ended, `base` was older than the batch. A save of No supplier alone then took another client's edit to that supplier as seen, and the next save replaced it. A confirmed save now settles only what it sent.
  - A kept supplier under another name forgot that both sides had agreed about No supplier, so turning it on again was taken for no change.
  - Both clients picked one new supplier that a Part names, and the other renamed it. Keep undid the rename, though nothing was typed here.
- 2027-01-02T20:11+11:00, rule behind those three: **`base` says what was seen, part by part.** Each moved or held a whole supplier where only part of it was seen or settled. Searched for every step that sets `base` (`withUnit`, `withChoice`, `withRecord`, `withSent`, `withPermissionEnded`, `putBack`, `afterInstructions`). Only a save moves part of a setting, and a choice both sides made is settled before its record is compared. Nothing imports the merge yet. Each rule was broken in turn, and a unit test failed each time.
- 2027-01-02T20:11+11:00, for other forms: a change that arrives by itself, such as an upload, must not land inside a permission. `edit-saved-values-one-way` plans pending uploads, and can take either the wait or the time limit from here.
- 2027-01-02T20:39+11:00, PR-B round 4, a fresh Claude Opus 5.6 on 4980af491: 1 blocking, 4 not. All `Introduced`, and fixed. None is about a logo and a permission.
  - Blocking: a new supplier was replaced, kept, and picked again before that save was answered. The confirmed save then took another client's edit to it as seen, because a dropped record counted as settled.
  - Two rules had no test that failed without them, and the seeded test allowed fields nobody typed in. It also cited the wrong server function.
  - Nothing said that the page sends only the records its settings use.
- 2027-01-02T20:57+11:00, own pass before PR-B round 5. The seeded test never had a supplier that a Part keeps, which is where the blocking fault was. It has now, with another supplier to pick, and reaches that fault by itself. It then found two more, both `Introduced` and fixed with a regression each:
  - A kept supplier replaced by the saved one, then picked again, was still taken over the other client's name, because nothing used it at the moment the permission ended.
  - Keep on a replaced supplier showed it as saved but remembered it as first seen, so picking it again made another client's logo look chosen here.
- 2027-01-02T20:57+11:00, the same rule as before round 4, **`base` says what was seen, part by part**, now for a record that no setting uses. Listed every step that changes one: `withSent`, `withOtherRecords`, `withPermissionEnded`, `afterChange` and `putBack`. Each now leaves it alone while a permission names it, or moves both copies together. The rule is tested directly, in random order, and not only by these cases.
- 2027-01-02T21:19+11:00, impact check before PR-B round 5. Only the two test files import the merge. Tried random orders with a supplier that a Part keeps, one that is brought back after the batch lost it, and choices turned back while a save is unanswered. 150,000 new seeds and the random forms pass. Seven more failures on the way were the test's own model, each about what counts as seen. Broke each of 29 rules in turn, and a unit test failed each time. One needed a new test.
- 2027-01-02T21:20+11:00, PR-B round 5, a fresh Claude Opus 5.6 on f9cd32d3c: 1 blocking, 3 not. All `Introduced`, and fixed.
  - Blocking: after Keep over another client's choice of supplier, a further edit sent only the new supplier's record. A Part kept that record, so the server took the edit, and the form then moved to the other client's supplier without asking.
  - A record the form never had was taken as unchanged when both clients had chosen it, though it held another client's values.
  - A supplier retired by this page's own save, and picked before the answer, was asked about with no other client.
  - Two arguments had no test that failed without them.
- 2027-01-02T21:56+11:00, design changed after rounds 4 and 5 with one cause: **a choice and its details were treated as one setting, but were sent and checked as two.** Three ways were weighed: the server refuses an edit to a record its settings wouldn't use; more cases in the merge; or no merge of two clients' edits to one new supplier. The first was chosen, because the server then asks whenever the two halves disagree.
  - For `edit-saved-values-one-way` and the record pickers: a picked record and its details need one comparison, or a rule that refuses the details once the choice has moved. Treating them as one only on the page isn't enough.
- 2027-01-02T21:56+11:00, search for every sender of such an edit. No client sends one in normal use.
  - Batch settings is the only page with this edit. It sends only records its form uses, and a changed batch is refused by revision first. A page already open does the same and treats the refusal as the conflict it knows, so the client level stays.
  - Retry repeats a request with its key, and gets its first answer or the same checks.
  - Agents have no such edit, and Batch defaults has a route of its own. The purchase order hook asks the same function and leaves the refusal to the save.
  - Two PostgreSQL tests saved a new supplier that nothing used. They now choose it.
- 2027-01-02T21:56+11:00, own pass before PR-B round 6. The seeded test now fails if a supplier with unsaved edits ever goes by itself, starts some runs from the blocking order, and mixes other events into half of its openings. It fails at once without the server's rule. Broke each new rule in turn, and a unit test failed each time.
- 2027-01-02T23:29+11:00, correction to the entry above. What ran was 100,000 random orders of two clients, 20,000 of one client alone and 20,000 random forms, and 37 deliberate faults. The impact record of c398886c8 overstated two of these counts. "A unit test failed each time" was also too broad: round 6 found two rules with no test that failed without them.
- 2027-01-02T23:29+11:00, c398886c8, 1a8a7953d and the page's e765e30d6 were written after a context reset without reading the guides again. Checked against them since: a cast that hid an unchecked shape and some long comments, all gone with the code removed below. The rest of e765e30d6 is checked with PR-C.
- 2027-01-02T23:29+11:00, PR-B round 6, a fresh Claude Opus 5.6 on 1a8a7953d: 1 blocking, 2 not. All `Introduced`.
  - Blocking, rare: a kept choice of supplier was changed to the one another client had chosen, before its save was answered. That supplier's `base` then went back to what was first seen of it, while the form still showed what Keep had read. The next Keep put an old description back, though nobody had typed it.
  - Two rules had no test that failed without them. Both have one now.
  - A supplier brought back by both clients was kept whole, which the design didn't say.
- 2027-01-02T23:29+11:00, design changed after rounds 4, 5 and 6 with one cause, **`base` says what was seen, part by part**. Three ways were weighed: patch this order too; hold what was seen of each detail apart; or compare, send and keep a supplier whole. The last was chosen, and the merging is gone. Nobody is asked more often, because main asks about every conflict, and main's Keep already replaces the whole supplier. The question now says what would be replaced.
  - Left: [#2002](https://github.com/MitchReyno/InvenTree-Importer/issues/2002), Low. `Pre-existing`: Keep on main saves the whole form, this supplier included.
  - For other forms: give a picked record and its details one comparison, and don't merge inside it.
- 2027-01-02T23:54+11:00, own pass before PR-B round 7. Searched for every reader of a record's two copies (`withUnit`, `withRecord`, `withOtherRecords`, `withPermissionEnded`, `withSavedAccepted`, `withoutRetired`, `afterSave`, `putBack`, `withLogo`). The random orders now have two new suppliers, and check after every step that the form differs from `base` only where something was entered. On the code before this change, 283 of 3,000 orders fail. On the final code, none of 100,000 does, nor 20,000 of one client alone, nor 20,000 random forms. 58 deliberate faults each fail a unit test.
  - Found, `Introduced`, the same rule as before: a supplier was replaced and saved while its logo uploaded, and then picked again. The logo then went over one another client had set meanwhile, unasked. `withLogo` was the one step that changed a record nothing chooses. One helper now says which records are held, for every step.
  - Found: several rules without a test, which have one now, and some checks that did nothing, which are gone.
  - `settingsEdit` is also what the page on main sends. It now names the choice beside an edited record, which the server compares and finds unchanged. One PostgreSQL test expected only the record to be named, and now checks both forms.
- 2027-01-03T00:54+11:00, PR-B round 7, a fresh Claude Opus 5.6 on df3bdb668: nothing blocking, 3 smaller. All `Introduced`, and fixed.
  - Both clients first turned on a purchase order, and another Receiving was saved after Keep. The next Keep put the old one back. Putting only part of an order back left the same gap.
  - Two conditions in `settingsEdit` had no test that failed without them, and the random orders had no order or location.
- 2027-01-03T00:54+11:00, design changed again, with the same cause as rounds 4 to 6. **Each setting is compared, kept and sent exactly as the server compares it, never in parts.** The order was the last one still split. The design lists every setting against the server's comparison, and a unit test holds the two lists together. #2002 now covers the order, `Pre-existing` for the same reason.
- 2027-01-03T00:54+11:00, own pass before PR-B round 8. Searched for every step that sets either copy, and for every caller of `settingsEdit`. The random orders now have an order, two new locations, and a supplier put back at any time. On the final code, none of 70,000 of two clients fails, nor 20,000 of one alone, nor 20,000 random forms. 65 deliberate faults each fail a test.
  - Found, `Introduced`: putting an order back also reset every record that no setting used, one whose save was on its way included. Its old text then looked like an edit made here. Putting back now moves only the settings it is given.
  - Found by a PostgreSQL test: a first simplification of `settingsEdit` sent nothing for a form that names a record it doesn't hold, which the server must refuse. It is as it was, and both conditions have a test.
  - A contracts test still expected an edited record without its choice. It has failed since df3bdb668, whose checks ran only one contracts file.
- 2027-01-03T00:54+11:00: df3bdb668 was pushed, the wip branch 18e0c11e8 was committed, and this work was begun, without reading the guides again after a context reset. All were read before this commit, and the work checked against them.
- 2027-01-03T01:14+11:00, task 4.8: merged the whole-order rule here. The panel's one line for the order's new unit was edited before the guides were read again after another context reset. All were read before this commit, and the line checked against them.
  - Found in the impact check, `Introduced`: an order that couldn't be turned off went back whole, and a Receiving chosen since was lost. Only which order and on or off go back now, as on main.
- 2027-01-03T01:36+11:00, PR-B round 8, a fresh Claude Opus 5.6 on 2853d1e55: nothing wrong found. Two guards, in `putBack` and `settingsEdit`, had no test that failed without them. The page can't reach either. Both have one now, added with PR-C.
- 2027-01-03T01:36+11:00, task 4.8: the question covers the purchase order. Keep compares it again after its read, and asks again about anything it didn't name. A test of the whole app holds its batch as the real page does, which the panel's own tests had missed. The random orders check that everything Keep replaces in a supplier or order was named first.
  - Their first three failures were the model's own. It took an answer to one save for the end of another's edit, and forgot what an earlier press had named.
  - Seven faults put into the question or its second check each fail the random orders. Every fourth seed now opens with a change made in Keep's read, because CI's count rarely reached one otherwise.
- 2027-01-03T01:46+11:00: the two guards' tests, the random orders' openings and the two entries above were written before the guides were read again after a context reset. All were read before this commit. One nested ternary broke them, and is gone.
- 2027-01-03T01:46+11:00, `Pre-existing`, from #1778: [#2016](https://github.com/MitchReyno/InvenTree-Importer/issues/2016), Medium. A test's database can't be dropped while its last session sleeps. It failed one of PR-B's CI jobs. Its `TODO` is added here.
- 2027-01-03T02:02+11:00, task 4.8: asking again hid a guard from its test, `Introduced`. A logo chosen in Keep's read still stopped Keep, but the two tests of it passed without that check. They now answer the refusal's read first, and one fails without it.
- 2027-01-03T02:02+11:00, `Pre-existing`: an app test typed a title key by key and expected one save of it. On a runner ten times slower than usual, the first key was saved alone. The title now goes in as one change.
- 2027-01-03T02:11+11:00, PR-B: CI runs 200 random orders, not 400. The file was over its time budget there, `Introduced`, because CI takes about twice as long as the machine it was timed on. 200 orders alone catch 43 of 65 deliberate faults, where 400 catch 45. The unit tests catch all of them.
- 2027-01-03T02:25+11:00, PR-B round 9, a fresh Claude Opus 5.6 on b22466c05: nothing blocking, 3 smaller, all `Introduced`. Two are settled here. Deep keeps its 4,000 orders, and every opening now gets every kind of event, where the seed alone used to decide both. 21,000 new orders pass.
- 2027-01-03T02:25+11:00, task 4.8: CI runs 8 of the panel's random orders, not 14, for the same reason as the merge's. They still hold every opening and every event.
- 2027-01-03T02:25+11:00: 91b1139da was written and pushed before the guides were read again after a context reset. All were read since, and it was checked against them. Its impact record said that no other app test asserts a title typed key by key. One does, in `App.navigation`, with fake time, so a slow machine can't split it.
- 2027-01-03T02:35+11:00, task 4.8: new random orders found a supplier replaced without being named, `Introduced`. Keep a supplier and edit it again before it is sent, and that save is refused at the revision the page already holds. The question then said "isn't known yet" for good, and a second Keep replaced the other client's without naming it. It now names what the batch already shows, and a batch that Keep just read is never called unread. Two tests failed first. The panel's earlier tests all raised the revision before a refusal, so none could show it. 840 new random orders pass.
- 2027-01-03T02:56+11:00, PR-C, own pass before review on 66937eea4: read the panel and the queue for anything else decided from a revision already held, and for a kept setting that waits while another one is refused. Nothing more found. Ten faults put into the question all fail its fixed tests. CI's 8 random orders catch 8 of them alone.
