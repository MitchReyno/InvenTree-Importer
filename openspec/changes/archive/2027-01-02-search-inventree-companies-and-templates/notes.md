# Notes

## Scope and review bar

- **Scope:** the seven pickers that choose an existing manufacturer, supplier or parameter template for one Part; the two list reads behind them; reading a choice into the batch.
- **Non-goals:** the two forms that change several Parts, ordering and tie rules (#1516), the mapping picker, and Research.
- **Blocking:** a problem a real operator can reach in normal use, and any issue of Medium or above that this introduces.

## Departures and open items

- The shared part of the pickers is a component, `CataloguePicker`, not the hook first planned. Both pickers render the same control, so a hook would have left that copied.

- The batch lists a company or template it has read twice only once, as categories already are: the latest read, or the one chosen.

- Capture's template picker lists only the batch's templates a Part can use. It listed every one before, and the server refused the rest on save.

- **#1531** stays open for the two forms that change several Parts, `CompanyEditor` and `TemplateEditor`. They need their own design (Round 7).

- **#1863** (pre-existing, Medium): a category picked while it is changed elsewhere is saved over that change without asking.

- **#1873** (introduced, Low): two test fixtures give states the server wouldn't.

- **#1849** (pre-existing, Medium): the category parameter mapping pickers are empty in a new batch until a mapping is read by its ID.

- **#1850** (pre-existing, Low): a lot's own Part, location and supplier pickers in Capture list only records read by ID.

## Self-review before round 1

- Searched for every picker over companies or templates: `companyChoices`, `companiesFor`, `partTemplates`, `templateChoices` and each `<ChoicePicker`. Nine are converted. `useIdentityAnswer`'s "Which manufacturer" chooses between companies of one name the batch already read, so it stays. Capture's lot fields are #1850.
- Tried: text typed in the form while a read runs (kept); a second pick while the first is read (the later wins); a parameter row removed mid-read (its lock ends); two pickers reading at once (the form unlocks after the last); a company read twice, or read in an earlier target; the replaced record offered back (excluded); a template disabled or a role removed since the list was read (refused, with the earlier choice kept).
- Found and fixed: the fake's own front door test refused the new manufacturer list, and now covers both lists. Saves and the "take the newer value" controls stayed enabled during a read, which would then have replaced what they set.

## Round 1 (Codex, on df1c3816d)

Three blocking, three not. All fixed.

- Controls that act during a read: the self-review had fixed two forms, and four more had the same gap (`CompanyEditor`, `ProposedCompanyEditor`, `TemplateEditor`, `NewParameter`). Design D2 now states the rule. Checked against every form with `onReading`: `PartEditor`'s category move and `CatalogueDraftEditor`'s parent had it too, before this change, and follow it now. `DraftOffers`, `PartDecision`, `useIdentityAnswer` and Capture's form already did.
- A record InvenTree no longer offers could still be picked from the list loaded earlier, when searched by its ID.
- After a failed search the picker said only the batch's records were listed, when those loaded earlier were too. The category picker said so before this change.
- Two fixtures: a batch the server would refuse, and a typed ID answered `not_requested` in place of `not_found`.

## Round 2 (Codex, on 75a8efc48)

Two blocking, four not. Two classes from round 1 came back, so each is now a rule in design D2 rather than another case.

- The newest answer decides whether a record is offered: an older read that still had the role kept a company choosable, and a list row could bring back an ID answered `not_found`. Checked every source a picker lists: the loaded list, the search, the exact ID and the batch's own reads. Categories have no role or state to lose except parent-only, which `heldCategories` takes from InvenTree's latest.
- One message no longer hides another: the form's validation message replaced the search failure.
- Discarding a whole form stays possible during a read, which ends with it. The rule now says so.
- Five fixtures were batches or answers the server can't give.

## Round 3 (Codex, on 4e27234c5)

Three blocking, three not. The stale-record class came back a third time, so the coordinator narrowed the promise: a record picked from InvenTree is read again and refused if it no longer fits, and a stale entry that is only listed doesn't block. Design D2 says so.

- Both stale cases found are fixed: `not_found` removes the batch's own copy too, and a refused pick loads the list again.
- Picking the batch's own stale copy is caught before a Part is written, at preparation and again at apply. Both were read in the code; neither changed.
- A Part could join a bulk company or template change during a read without being shown. A read now counts as unsaved in every Records form that saves over what the operator saw. Searched `onReading`: the two `useFieldDraft` forms, the five `useDraft` forms and `CatalogueDraftEditor` follow it. `useIdentityAnswer` already did. `ProposedCompanyEditor` names no earlier company, so the server refuses it if the Part has gained one. `DraftOffers` holds no draft to keep, and Capture's forms make one new Part.
- A failed refresh that kept the earlier list said only the batch's records were listed.
- Two fixtures were corrected.

Tried to break the fixes: a read that fails or is overtaken leaves the form clean; a completed pick never reports clean in between; the chosen record stays listed after `not_found`; a menu open during the reload shows it loading.

## Round 4 (Codex, on bea7ea9eb)

Two blocking, four not. One class came back: a bulk change gaining a Part during a read, this time through "Load current values", which adopts a batch whatever is unsaved. Blocking each way a batch can move on would leave the next one, so the forms now hold what was shown at the pick.

- `useShownAtPick` gives what was shown when the pick was made. Searched every `onReading` form for the value its save replaces: the two `useFieldDraft` forms take it through the hook; `CompanyEditor`, `TemplateEditor`, `PartEditor`'s move and `CatalogueDraftEditor`'s parent use it directly. `NewParameter` compares with no parameter, and `useIdentityAnswer` holds the question from when the form opened. `ProposedCompanyEditor`, `PartDecision` and Capture's forms replace nothing. `DraftOffers` holds no draft: its button replaces the category the page shows when it is pressed.
- A read that failed after another choice still showed the batch's error. The caller now says whether it still wants the answer. The supplier and default location fields had the same gap on main, and follow the same rule.
- The "Save or discard" warning stayed after a failed read left nothing unsaved.
- A template row without `units` was taken as having none. InvenTree's serializer always sends it, so it is refused.
- Two fixtures were corrected: the Records batch has a target context, and an ID past InvenTree's largest is not looked up.

Tried to break the fixes: a second pick during the first read keeps the older basis, so it asks rather than misses; text typed during a read does too; a failed read releases it; a pick that ends in the same render as a refresh still uses it.

## Round 5 (Codex, on a2ecf8250)

One blocking, four not. No class repeated.

- A reload that began before a record was read could land after it, and the batch then lost the record, so the choice looked undone. Nothing wrong was saved. `withKeptReads` keeps every record the page has read, since the server never removes one. All four places that replace the shown batch use it: a saved or reloaded batch, a background refresh, an autosave reply and the records taken for a kept answer. The first load has nothing to keep.
- `DraftOffers` was described as replacing nothing. It replaces the Part's category, over the one shown when the button is pressed, and holds no draft to go stale. Left as it is.
- Two fixtures were corrected, and `renderGaining` refuses a repeated observation ID. It models the page's own copy of the batch, which doesn't move the cursor when a record is read, so that part was left.

## Round 6 (Codex, on 3c7cff618)

Two blocking, three not. Both blocking ones were the class of rounds 3 and 4, a batch that changes during a read, so the loop was stopped and the coordinator chose a design change.

- The page is held during a read (design D2). That replaces `useShownAtPick`, which is gone. The two faults: Records still took a background refresh, because `manualStage` calls it Capture; and a form that remembered an old value dropped a later choice equal to it.
- `Batch.picks.sequence.test.tsx` runs the real page over random orders of picks, answers, other operators' changes, hints, reloads and saves, against a server that applies edits with `applyRecordChange`. With the hold switched off it fails for both forms; the shortest sequence seen is pick, change, hint, land, answer, save.
- The sequence found two faults in the first version of the hold: an overtaken read kept the newest pick's record off the page, and the background effect took the same batch for ever.
- The fixtures named were corrected: the page tests now start from a whole batch (`readBatch`), and the server's search tests answer with rows the search finds, in name order.

Checked each part by switching it off: the hold, for the bulk form and the category; the save's wait. Each failed a test.

Merging main (#1843, #1852) joined without a text conflict but not in meaning: main now takes a read that is later at the same revision (`isLaterRead`), which this branch's guard in `followBatch` refused. Both guards use main's rule. `Batch.review.test.tsx` fails without that.

## Round 7 (Codex, on 6f5b50ab6)

Three blocking, two not. The class of rounds 3, 4 and 6 blocked again, so the change was split as the coordinator had decided. `CompanyEditor` and `TemplateEditor` are back to what main has, and the page hold and its page-level sequence test are gone.

- The Records page reads its own projection as well as the batch, and the hold covered only the batch. What is left changes one Part, so the basis is kept where the draft is, in `useFieldDraft`. Searched `onReading` and `useFieldDraft`: `SourcingEditor` and `CompanyPartEditor` are the only converted forms that save over a value.
- The two category forms take their basis late too, as they did before this change. That is #1863.
- The hold outliving a visit to Records went with the hold.
- `ProposedCompanyEditor` reported nothing unsaved, so its pick was lost on moving to another record. It reports the pick, and the choice until it is used.
- The fixtures: company lists come from one collection filtered by role, and the picker fixture answers in name order.

`draft.sequence.dom.test.ts` runs the field over random orders of picks, typing, saves, lost answers and other operators' saves, and passed 5,000 seeds. Tried to break the field by switching off each part: the basis, the value shown, and each way a draft ends during a read. Each failed a test. Three faults were found before review: typing exactly what had been saved meanwhile was undone, a value saved over the operator's own during a read was taken as seen, and an existing Part's company picker went, with its pick, when InvenTree's list became unknown during the read.

## Round 8 (Codex, on fc9339590)

One blocking, two not. All fixed.

- Going back to the company shown, while another was being read, let a value saved meanwhile take its place. Nothing was saved wrongly, but the operator's choice was lost. A failed read did the same, after saying the earlier choice was kept. The rule is now in one place: however a read ends, a value saved meanwhile is asked about. Listed every way a read ends (chosen, refused, failed, overtaken by another pick, a choice of the batch's own, cleared, back to the one shown, picker gone); all end through `setReading`.
- The picker fixture now lists a company in each role it has.
- The Records fixtures and the page they render in now share one target.

Merging main (#1860, #1864) conflicted only in the fakes' README. Main removed the fake's `inventree-1.5.0` behaviour, so the pickers test no longer branches on it.

## Round 9 (Codex, on 9f221cc81)

Two blocking, one not. All fixed, and no class repeated: the round found nothing further in how a read's end is handled.

- An existing Part's company picker went with its message when a read failed and InvenTree's list of the Part's companies was unknown. The form now stays from a pick until it is saved, cleared or discarded. Only `CompanyPartEditor` hides its picker.
- A list that failed to load made the picker say InvenTree couldn't be searched, beside results it had just found. A search InvenTree answered is now taken as an answer. The category picker, and the supplier and location pickers in settings, did the same before this change and now follow it.
- The reload test's batch has the stream position the server would give, and moves on through `nextCapture`.

## Round 10 (Codex, on 21c41da2a)

One blocking, three not. All fixed.

- Round 9's fix let an old answer stand for the same text typed again after InvenTree had failed, which hid the failure. An answer now ends with the text it was for.
- Three fixtures: the reload test's Records replies come from `batchRecords`, the other operator's supplier edit raises the revisions and stream position, and the picker fixture keeps to the page sizes the server does.

## Round 11 (Codex, on c5e6ea932)

Nothing blocking, two not. CI then failed two tests, so the two were fixed in the same commit.

- `readBatch` belongs to the signed-in operator and has its lots' notes. `recordCatalogue` checks its requests and replies against the contracts.
- The reload test gave its prepared read to the page's poll on a slow run, so it turns the poll off. Waiting past a poll made it fail before, and pass now.
- The contract test of the catalogue route's path names the two new models.

## Round 12 (Codex, on 671322b6f)

Nothing blocking, two not. Both are fixtures, and are #1873.

## Sync and archive

- The "Target semantic read allowlist" names the two new reads. `bi-005-purchase-order-support` restates that requirement, so its delta names them too and its own sync won't drop them.
- `load-inventory-details-on-demand` only adds another requirement to `capture-reference-selection`, so the order of the two syncs doesn't matter.
- The archive's review found its `decision` still In progress, which makes `pnpm openspec:backlog` refuse every change. It is Done, with its delivery.
- The spec said a company without the role is never offered. One the batch read while it had the role still is, as design D2 allows, so the requirement and its scenarios now say so.
- Round 3 found the same class again: a spec sentence promising more than the design. Each was fixed by stating the rule. A record offered fitted when it was last read, and is checked again when chosen. A value saved elsewhere is shown once the page has read it. List searches refuse ASCII control characters, which the older sentences on the same reads now say too.
- Every sentence this PR adds to a spec was then read against the code, one at a time. Four more were corrected: the identity question's choice between manufacturers of one name isn't searched, what "last read" meant when the picker and the batch differ, what is typed when InvenTree is down, and that a later choice overtakes a failed read.
- Round 4 found three more, and a fourth turned up while fixing them: a pick that was overtaken no longer holds a save, a value saved meanwhile is asked about when the read ends, a parent-only category isn't one a Part's picker can take, and typing an ID InvenTree doesn't have hides the batch's own copy.
