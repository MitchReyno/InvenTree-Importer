# Change notes

- 2027-01-02T15:45:02+11:00 Review round 1 of the plan (Claude Opus 5.6, `87a0dea33`): eight blocking, nine not. All fixed in the plan.
  - Three were in the rules for events: a pick still being read had no state, **Keep mine** could be undone by an earlier save's late answer, and typing could pass through an equal value and change the field.
  - Three were holders or senders left out: answers and messages in Records, a file's note, and the two ways to save that don't go through `commit`.
  - Batch defaults doesn't fit, because it isn't on a batch's page and its server can't answer a save twice. #1404 gets its own fix.
  - \#1933 was wrong and is closed. A typed group name holds newer files back, so the save is refused.
- 2027-01-02T15:54:48+11:00 Review round 2 of the plan (Claude Opus 5.6, `459ef7cf5`): five blocking, seven not. All fixed in the plan.
  - Both rounds found holders the search had missed. A list kept by hand also stopped `forms-keep-their-revision`. So the contract's own kinds of change are now the list, in one table that must answer for each to compile.
  - Files and instructions answer a repeated request with the state as it is by then. An answer is now taken as a read, and never as proof of what is saved.
  - A save whose values have no base is no longer sent again by itself. An attachment would have been replaced unseen that way.
- 2027-01-02T16:09:29+11:00 Review round 3 of the plan (Claude Opus 5.6, `027d9f6fa`): three blocking, eight not. All fixed in the plan.
  - Two were again a form or a page left out: a group's instructions hold newer files back after PR-G, and the field questions are also on Examine.
  - The plan had one table of forms and another of what stops waiting, and nothing compared them. There is now one table of every page, made by following its imports. It also moved `ObservationMove` to PR-E and `TellExamine` to PR-F, which the review hadn't found.
  - The owner was told most forms already save again by themselves. Records, files and instructions don't.
- 2027-01-02T16:27:12+11:00 Review round 4 of the plan (Claude Opus 5.6, `cb12ed775`): two blocking, eight not. All fixed in the plan. It found no missing form.
  - Between PR-D and PR-E, **Save again to replace** would have been refused for ever, because the form would name what it began from and not what it was last told.
  - "Newest by revision" missed changes that raise no revision, such as a deleted photo.
  - \#1946 joined the fixes. A review of #1907 found it.
- 2027-01-02T16:30:09+11:00 The owner approved PR-A to PR-C and the first answer to each choice. PR-D on waits for the measurements after PR-C.
- 2027-01-02T16:35:59+11:00 Review round 5 of the plan (Claude Opus 5.6, `6bba58bdf`): one blocking, six not. All fixed in the plan. It found no missing form.
  - Records disables every form once it is read at a newer revision than the page's batch. That would have hidden the main gain of PR-A to PR-C. Each form is now asked separately.
  - The existing refusals answer 409 and not 412. `valueStanding` is in #1912 and not in #1942.
- 2027-01-02T16:43:57+11:00 Review round 6 of the plan (Claude Opus 5.6, `0b5bc0f3a`): nothing blocking, seven not. All fixed in the plan, since taking `main` in needed another review anyway. CI had failed on `TODO`s that #1907 removes.
  - A moved form takes nothing from the page's older batch, and every way to discard reads first. Only one does today.
  - The page can forget an unanswered save when it reloads itself.
  - PR-A also needed #1907, which has merged.
- 2027-01-02T19:43:01+11:00 Baseline for the first stop point, taken on `438c0ba3a`, before PR-A.
  - Size: 82 files, 13,739 lines, of which 11,885 are code. Counted without tests, over `components/review/records/`, `records/` and the notice. The store in `edits/` counts once it exists.
  - Special cases, as uses of each name: `sent` 100, `setReading` 38, `useDirtySources` 15, `atPick` 15, `amend` 15, `useUnsaved` 10, `landed` 10, `useShownAtPick` 9, `useReadCount` 9, `useKeptForm` 8, `settleDraft` 7, `savedUnseen` 7, `tellEdited` 6, `sendNoted` 5, `acceptedOver` 5, `sentAfter` 4, `keepFieldDraft` 3, `editFieldDraft` 3.
  - Test times at CI's counts, two runs: 92 files and 936 tests took 82.6 s and 84.1 s, which is 10.98 and 10.72 times the control, `Batch.review.test.tsx`.
  - \#1977 then split `RecordsStage.editing.test.tsx` into four files without changing a test. Three more files start up, which adds about 2 s, or 0.27 of that ratio. It belongs to the split, so take it off before comparing.
- 2027-01-02T19:43:01+11:00 PR-A. The random-order test found four faults in the store before any form used it, and the component tests a fifth. Those with an order of events have a test of their own in `edits.test.ts`.
  - Another client saved the typed value while a pick was being read, and the failed pick brought the edit back.
  - Sending again used the edit's base, so typing what someone had just saved gave leave to replace it. A save now keeps its own base.
  - A save seen to land and then refused was asked about.
  - A save ending dropped a pick still being read.
  - Text stayed untrimmed in the field after its save.
- 2027-01-02T19:43:01+11:00 Departures from the plan in PR-A:
  - Input that replaces nothing joins the store in PR-B, because no form PR-A moves has any.
  - The list of files still using an old hook is a policy test and not a lint rule. Two lint blocks already set `no-restricted-imports`, and the later one wins.
  - Sending several values in one save comes with PR-C, the first form that needs it.
- 2027-01-02T20:07:56+11:00 Review round 1 of PR-A (Claude Opus 5.6, `b85f12375`): nothing blocking, six not. All fixed.
  - The offer to load current values after a refused save never went away, because the form kept it. The store now keeps it with the edit.
  - A new record's `then` was a way for a form to send a value the store holds. The types now close it, which PR-B depends on.
  - The two simulated servers took any fault for a refusal, or a refusal for a lost answer, and one didn't raise the Part's revision.
  - The design said "unsaved" is never kept. It is, as `open`, and the table now says why.
  - Impact: `refused` is read by `SavedField` alone. It is set when a save answers that nothing was saved, and cleared by the next save, a load and the end of the edit. `settle`, `landed`, `givenUp` and a failed pick were each checked for carrying it over.
- 2027-01-02T20:28:09+11:00 Review round 2 of PR-A (Claude Opus 5.6, `6c5de489f`): nothing blocking, six not. All fixed.
  - A save for a Part that is no longer new asked for a choice there is none of. It now says what happened, in the words the other forms use.
  - `records.md` and the `review-records` spec named the old button. The spec is corrected by a delta of this change, which also says that only a change to the value itself refuses a save.
  - `recordSaved` in the page tests didn't raise the Part, as round 1 found of `followed-batch`. All three simulated servers now go through `nextCapture`.
  - `kinds.ts` had two answers wrong: a note replaces nothing, and starting a Part is checked by its form.
  - Impact: the other callers of `replan` problems show them as they are, so the new words need nothing else. Searched for the old button's words and for `FieldChanged` outside the archive: none left.
- 2027-01-02T20:28:09+11:00 Also in PR-A, asked for by the review of #1974 and not part of the plan: the `TODO(#1964)` moved to `mappingFor`, which is the line that causes it, and one sentence of `capture-reference-selection` now says a mapping that stops fitting can be settled by dropping the parameter only where the form allows it.
- 2027-01-02T20:51:36+11:00 Review round 3 of PR-A (Claude Opus 5.6, `8cee38a83`): nothing blocking, three not. All fixed.
  - An edit began from the value the form was given, though the field already showed a newer one, so the operator was asked about a value they had seen. It now begins from the value last drawn. The random-order test had always passed that one, so only the hook was wrong.
  - The plan said Records keeps an older batch while something is unsaved. Only Lots and Processing do. Records and the Map follow, so what PR-C removes is the wait for Records to be read again. The approved choices don't change.
  - The guide said only the store sends a held kind. Confirming a proposed value does too, with the value it replaces.
  - Impact: `started` has two callers, `type` and `pick`. `pick` has no form yet, and PR-B must pass it what was drawn in the same way.
- 2027-01-02T21:06:09+11:00 Review round 4 of PR-A (Claude Opus 5.6, `c1d7c6ead`): nothing blocking, two not. Both fixed.
  - "An earlier save is unconfirmed" stayed after a read had settled that save. A read is a new way for a save to end, and only one of the three messages about it was cleared. `Batch` now remembers what it last said of an unanswered save, and that goes with the save.
  - A form inside a closed one couldn't read how a save ended, because "offer no reload" and "nothing can be read" were one value. They are two now: `ClosedFormContext` and `ReloadContext`.
  - Impact: every `setError` in `commit` was read, and those that leave a request waiting now go through `sayUnanswered`. The two forms that hid the reload (`KeptForm`, `BoughtAs`) and the two that offer it (`SavedField`, `useRecordSave`) all follow the new context.
- 2027-01-02T21:23:06+11:00 Review round 5 of PR-A (Claude Opus 5.6, `d29979108`): nothing blocking, two not. Both fixed.
  - Switching to another window counted as leaving the field, so a space just typed was dropped and the next word joined the last. `SavedField` now leaves only when the field is no longer the active element. PR-B's typed fields get this by using it.
  - After **Keep mine** on a refused save, the offer to load current values appeared, though there was nothing left to load. The page's own notice still says to choose until the next save, and waits for PR-C.
  - Impact: `leave` is also called when a field is turned off or goes, which needs no check. `DescriptionField` passes its event on, and its one editable user is `PartDescriptionField`.
- 2027-01-02T21:42:14+11:00 Review round 6 of PR-A (Claude Opus 5.6, `d94bd905d`): nothing blocking, two not. Both fixed.
  - A field put back to the saved value, and not left, kept showing it after another client changed it. The random-order test compared values and never the text on screen. It compares both now.
  - With that, the random orders found a sixth fault: a field left while a pick was being read got its typed text back when the pick failed. No form picks yet. It has a test of its own.
  - The frontend guidelines still sent new forms to the two hooks the new policy test refuses.
  - Impact: `finished` has three callers, and each passes an edit that agrees with what is saved. An edit that ends this way starts again from what is drawn, as any other.
- 2027-01-02T21:42:14+11:00 The settings form (#1957, rounds 4 and 5) held a chosen record and its details as one edit, though they are saved and checked apart, and a kept choice was lost. Every Records form was checked for that against the server. PR-A's three values are each compared alone. A category move had the same shape in this plan, which held it as one value. The design now has a table of what is one edit, and it changes PR-B.
- 2027-01-02T22:33:32+11:00 Review round 7 of PR-A (Claude Opus 5.6, `54beb2987`): nothing blocking, two not, both filed: #1993, old words in some refusals, `Introduced`, and #1994, `Pre-existing`. Merged as `b262e0313`.
- 2027-01-02T22:33:32+11:00 PR-B is split into three. One PR would have moved fourteen forms, and three of them need something the store doesn't have yet.
- 2027-01-02T22:33:32+11:00 PR-B1. What was found while moving the forms:
  - A pick kept the edit it began from and put it back if it failed. With two pickers in one form that lost the other's choice. Each read now has a token, and a choice is an ordinary change.
  - The random orders found that a field still showing typed text gave a later choice the old rest of its value. A test written by hand then found that its base was old too, so the operator was asked about a company they had been shown.
  - `SourcingEditor`'s test expected a question after a pick that failed over an untouched field. Nothing was changed there, so the field now follows the newest value.
  - Impact: the readers of `reads` are `look`, `finished`, `picked` and `pick`. `settle` has the same callers as before. `definition.change` gained the batch, and its one caller outside the store is the simulated server. `useRecordSave` gained `forget`, used by `ParameterEditor` and `ProposedCompanyEditor`, whose rows have two saves. The search for senders of `set_parameter`, `set_mpn` and `set_sku` found `ParameterMatrix`, `makerChange`, `CompanyDecision`'s buttons and `identity-answer`, which are why those are `shared`.
- 2027-01-02T22:42:59+11:00 PR-B1, own attempt to break it before review, on `8bbdbcb00`. Tried: two pickers ending in either order, a picker that goes while it reads, another template chosen while a save waits or is lost, a parameter added elsewhere first, a category moved elsewhere while a value is typed, a retired template, a clash in a closed form, and typing between a read and its render. The one fault found is the old base above.
  - In a browser on an isolated server: a supplier read from InvenTree with its SKU typed meanwhile, a parameter added, a save whose answer was dropped, and a value kept over another tab's. All were saved as shown.
  - A retired manufacturer chosen here still goes blank. #1908 stays open for PR-B2, which gives the company and category pickers the same notice.
- 2027-01-02T22:55:21+11:00 Review round 1 of PR-B1 (Claude Opus 5.6, `b99189a0a`): two blocking, four not. All are `Introduced`, and all are fixed.
  - Blocking: the number of a proposed company was kept from the pick, so one proposed later was named on the form and not saved. It is now set when the button is pressed.
  - Blocking: a new parameter was read with the operator's own reference to the template. When another tab had added it from another read of the same template, the server refused every save. It is now read with the saved reference, and the random orders have a template that was read twice. They find the old fault.
  - Using the likely company or a new one left an earlier pick unsaved. It now drops it.
  - The notice had no words for a parameter that went, an old refusal stayed beside a later save, and three rows of the delivery map were incomplete.
  - The simulated page showed more than the record just read. It follows `Batch` now. It was also made to plan again on a 409, which was wrong: see round 4.
  - Impact: every value's `read` was checked for a part that isn't the saved one. Only the new parameter had one, and its label is now the only thing kept. Every copy an edit keeps of something another owner can change was checked too: a mapping is checked against the batch before each save, and a company is compared whole.
- 2027-01-02T23:07:02+11:00 Review round 2 of PR-B1 (Claude Opus 5.6, `c03276fd5`): nothing blocking, five not. All are `Introduced`, and all are fixed.
  - A record still being read came back after its edit was discarded. The store now counts how often a value's edit was dropped, and a picker is drawn anew for each, which ends its read.
  - The buttons of a proposed company stayed on while a picked one was being saved.
  - Nothing tested that a field stays on, and its removal and the proposal's buttons go off, while Records is read again. Two tests do.
  - The design said what a newly chosen template replaces the wrong way round, and a note above was out of date.
  - Impact: `drop` is the only way an edit goes without being saved: **Use the saved one**, a form's discard, the page's, a removed parameter, and a button of a proposed company. The pickers of all three forms follow it. Edits that end by being saved don't count, so a picker keeps its list then.
- 2027-01-02T23:30:03+11:00 Review round 3 of PR-B1 (Claude Opus 5.6, `477db672b`): nothing blocking, seven not. All are `Introduced`, and all are fixed.
  - The form of a new parameter went while its value was typed through the saved one. The random orders had let it. They now check that a key never changes what a form is about.
  - Another template chosen during a save took over the value being saved.
  - A company saved elsewhere was drawn as picked for a proposed one, in the moment before that form closes, and a pick could then replace it unasked.
  - One press of the offer to load current values could be needed for each of two refusals, a simulated button sent a newer revision than the page has, two definitions were missing from the table test, and the design's table left out some setters.
  - Impact: a closed edit can now be one without text. Its readers are `look`, `started`, `leave` and `settle`. `look` draws the saved value of what it is about, `started` begins from that, `leave` ends it, and `settle` passes it by.
- 2027-01-03T00:05:00+11:00 Review round 4 of PR-B1 (Claude Opus 5.6, `f4d12474d`): nothing blocking, three not. All are `Introduced`. Two are fixed.
  - The form of a new parameter still went while it was typed in, when an answer or a read landed between two keys. Round 3's fix covered the keys alone.
  - The simulated page planned again on a 409. `commit` does that only for a batch that moved on, which is a 412 (`classifyFailure`). A changed value is a 409, and is refused.
  - Left: the same parameter added elsewhere from another read of its template is asked about, though nothing differs for the operator. It is rare and asks rather than loses.
- 2027-01-03T00:05:00+11:00 **A stop condition was met in PR-B1.** The design stops if two review rounds in a row find a fault in the order of events. Rounds 2, 3 and 4 each did: a read that ended after a discard, a form that went under a key, and one that went under an answer. None lost or wrongly saved work. The owner was told. PR-B1 goes on with one rule in place of the exception from round 3, and if round 5 finds another, PR-B2 waits for the owner's decision.
- 2027-01-03T00:05:00+11:00 Why the random orders let rounds 3 and 4 through: these rules were checked only after some events. Each is now checked for every value after every event, and the check for the form failed on the store of `f4d12474d` before the fix.

  | Rule                                                             | Was checked after             |
  | ---------------------------------------------------------------- | ----------------------------- |
  | A form stays about the same thing while its field is in use      | A key                         |
  | A form that is done, with its field left, is empty               | Never                         |
  | The field shows what was typed until it is left                  | A key                         |
  | A field that was left shows its value as it is saved             | Only when nothing was unsaved |
  | A lost save is answered by the first read that shows it          | A read                        |
  | It waits for a read exactly while one is running                 | Never                         |
  | A save is on its way, or unanswered, exactly when this page's is | Never                         |
  | It can be saved only when it is edited and no save waits         | A save                        |
  | A refusal goes with its edit                                     | Never                         |
  | Drops are counted once each                                      | Never                         |

  Another client can now remove a parameter in them too, and the cursor goes in and out of fields and windows. Three checks stay with their event, as they compare before with after: a read ended twice changes nothing, **Keep mine** waits for a save, and a save sends what was shown.
- 2027-01-03T00:05:00+11:00 PR-B1, own attempt to break it before round 5. Tried: each way of leaving, before and after the save lands; coming back to the field during a save; the parameter changed or removed elsewhere while its field is in use; the field turned off under the cursor; and 43 faults put into the store on purpose.
  - A field turned off with the cursor in it sends no event in a browser. `SavedInput` tells the store then, and when it goes.
  - A saved form kept open had to follow later reads, and to ask once its parameter is removed. Both are in `settle`, and both are in the random orders.
  - Impact: `finished` has the same four callers, and none says why it calls. `using` is set by `enter` and `type`, and cleared by `leave` and `away`. A discard empties the form, so its field goes and is left. Every `leave(` and `onBlur` under `components/review/records` was read: the three forms of several parts use `SavedInput`, and the Part's own text has no form to empty, so it only leaves.
- 2027-01-03T00:41:37+11:00 Review round 5 of PR-B1 (Claude Opus 5.6, `5838fae6d`): one blocking, two not. All are `Introduced`, and all are open. Work on PR-B1 stopped for the owner's decision.
  - Blocking: a space is typed after a saved value, another client changes that value, and typing goes on. The field showed the old value throughout, but the edit takes the newest one as what it replaces. So the save goes over a value nobody was shown. It is `reopened` in `edits.ts`, from the fix for an old base described under PR-B1 above. Main asks in the same order of events.
  - The random orders hold the right rule for it and reach it about once in 15,000 orders. CI runs 150, and the deep count is 1,500.
  - In four of those 15,000 orders the test expects text to stay in a form that the store rightly empties, after another window took the focus.
  - With it, rounds 2 to 5 each found a fault in the order of events in the store. This one can lose another client's saved value.
  - \#2006 is the finding left from round 4. It is `Pre-existing`: before PR-B1 the server refused that save.
