# Design assessment

## Context and grounding

A large change made of small ones. The rule already exists: the trial's `contracts/src/replaced-value.ts` compares a base, a value and what is saved, and knows nothing about settings. What is missing is one owner for the edit on the page, and a base on the wire for the values that have none.

### Why the last plan stopped and this one may not

`forms-keep-their-revision` listed the forms by hand and gave each a hook. Every review found another form. It also tied an edit to a batch revision, so each form had to list what its edit depended on.

- **An edit is tied to a value, not a revision.** What it depends on is what it replaces, so there is no second list to get wrong.
- **The list isn't kept by hand.** The contract names every kind of change, and [one table](#making-sure-no-form-is-missed) has to give an answer for each, or the code doesn't compile. Three reviews of this plan still found forms the search had missed, or a page one is also drawn on. So the search is only where to start, and [each page](#each-page-and-when-it-is-done) is checked from the code's imports.
- **Forms move one at a time**, and a form not yet moved works as it does now.

## Goals and constraints

[The proposal](proposal.md) gives the scope, and [the spec](specs/saved-value-edits/spec.md) the behaviour.

- No form works out "unsaved", "changed since" or "whose value is this".
- The batch revision check stays on every save. Here it only means "read again", and it keeps the comparison and the write on one batch.
- At every merge each form uses the old way or the new one, never both.

**Blocking finding in any PR:** something a real operator can reach in normal use that loses an edit, saves over a value nobody was shown, or leaves a form stuck.

## Decisions and alternatives

### The shared pieces

| Piece                                      | Where                                                                                                                                                                    | What it owns                                                                                                                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The rule: `mayReplace` and `valueStanding` | `contracts/src/replaced-value.ts`, the trial                                                                                                                             | How a base, a value and the saved value compare. The page and the server both call it                                                                                                                           |
| A value's definition                       | One small file for each value, by its domain                                                                                                                             | How to read it from the batch or from Records, what to call it, when two are the same, and its change on the wire                                                                                               |
| The held edits                             | `frontend/src/edits/`, made in `useBatchStores`                                                                                                                          | Each edit's base and value. Pure transitions, with a store around them                                                                                                                                          |
| `useSavedValue(definition, subject)`       | The same folder                                                                                                                                                          | Nothing. It gives a form the value to draw, its standing, and `change`, `keepMine`, `takeSaved` and `save`                                                                                                      |
| The senders                                | `commit` in `Batch.tsx` for the batch, `useEvidenceWorkspace` for its files, and the instructions' command                                                               | The one save on its way there, with its exact request and key, and whether its answer is known                                                                                                                  |
| The saved values                           | The batch, Records, files and review queries, and the reads for one Part or lot (`useLotBoughtAs`, fills), as now, with the records this page has read since (`observe`) | What is saved, and the revision it was read at. The store takes the [latest read](#which-read-is-the-latest), answers included, and not the batch the page shows, which can be held back until a page has moved |
| `SavedElsewhere`                           | `frontend/src/components/ui/`                                                                                                                                            | The notice and its two buttons                                                                                                                                                                                  |

An edit's key is its value and its subject, such as the quantity of one lot. Two forms for one value share one edit, so they can't disagree. Batch instructions have two editors with different rules today, and share one edit only once the settings form has moved too.

**The senders.** Saves don't all go the same way today. Batch edits go through `commit`. Files go through `useEvidenceWorkspace`, with a revision of their own. Instructions go through the operator's client, and the settings queue calls the batch's client itself. The store talks to each through one small interface: send these edits, say how it ended, send the same again. A sender keeps its own request, key and revision, as now. They move to `useBatchStores` with the edits, because the files' and the groups' go today when their form is drawn again. Only one save is on its way in each.

**What an answer says** differs too. Trying a batch edit again gives its first answer. For files and instructions it gives the state as it is by then (`answeredByRead`). So an answer is never taken to mean "my value is what is saved". It confirms the save, and it is also a read, at the revision it carries.

**Sending again by itself.** Only a save in which every value has a base is sent again when just the revision moved. Any other is refused and shown, as now. Otherwise the revision, which is all that protects such a value, would protect nothing.

The batch doesn't hold every saved value. Fills, company parts and what a lot was bought as have reads of their own. A save of one reads it again first, and isn't sent again by itself if that read fails. What a lot was bought as also names the Part, supplier and numbers the choice was made for. If one of those changed, the operator is asked.

#### Which read is the latest

Not every change raises the batch's revision. Deleting or restoring a photo changes its regions, and reading a record from InvenTree adds to the batch. So "later" means what `isLaterRead` says now: a higher revision, or the same one with a later event and other content. Records read since are always added, as `withKeptReads` does.

A refusal can therefore come with no new revision. The batch is read again and each value is compared. If nothing it sent has changed and neither has the revision, the same request isn't sent again. Its change is worked out again from that read, or the reason is shown.

What a lot was bought as carries no revision. The one it was asked for is the earliest it can be.

**Who owns each fact:**

| Fact                     | Owner                                       | Worked out, never kept                                  |
| ------------------------ | ------------------------------------------- | ------------------------------------------------------- |
| What is saved            | The server, and the newest read on the page |                                                         |
| What the operator chose  | The held edit                               |                                                         |
| What they started from   | The held edit's base                        |                                                         |
| Unsaved                  |                                             | Value and base differ, or a pick or a file is `pending` |
| Changed since            |                                             | The saved value is neither the base nor the value       |
| Whose value it is        |                                             | The edit's key                                          |
| Whether it can be edited |                                             | The definition finds no value: its subject is gone      |
| A save is running        | Its sender                                  | It names the edits it carries                           |
| A read is running        | The query                                   |                                                         |
| Unsaved work on the page |                                             | The list of held edits                                  |

### The life of an edit

Nothing is persisted. The store lives as long as the page shows the batch, above every remount.

| Field     | Meaning                                                                                                  | Set by                                                                                                       | Cleared by                                      | Read by                      | Invariant                                                                        |
| --------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------- |
| `value`   | What the operator chose                                                                                  | A change                                                                                                     | Saved, discarded, or the same as what is saved  | The form, the save           | Only the operator changes it                                                     |
| `text`    | What was typed, exactly, where the field is typed in                                                     | Each key                                                                                                     | With the edit, and not before the field is left | The field                    | A key never makes the field show anything but what was typed                     |
| `base`    | The saved value it replaces                                                                              | The moment a change or a pick starts, from what is saved and shown then. **Keep mine**. This page's own save | With the edit                                   | The save, the comparison     | It is always a value that was saved, and that this page showed or saved itself   |
| `pending` | A chosen record still being read from InvenTree, or a file still uploading, each with a token of its own | The pick or the upload starting                                                                              | It ending, another change or pick, Discard      | "Unsaved", the save          | It counts, can't be saved, and only the read or upload with its token may end it |
| `last`    | What the form was last drawn with                                                                        | Each read that still has the subject                                                                         | With the edit                                   | A form whose subject is gone | Only ever drawn, never saved                                                     |

Beside the edits, for the whole page:

| Field                                                         | Meaning                                                        | Set by     | Cleared by                                                                                   | Read by                 | Invariant                                               |
| ------------------------------------------------------------- | -------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------- |
| The save on its way                                           | Its request, key, the edits it carries and the value of each   | The send   | Its answer, a refusal that proves it saved nothing, or the operator loading the saved values | The form, the next save | Sent again exactly as it was                            |
| `savedAt` for a value that only Records or another read holds | What a batch edit sent, and the revision its first answer gave | The answer | A read at that revision or later                                                             | The value to draw       | An older read never puts back what this page just saved |

A form that opens with a proposed value, such as the Part decision, has an edit only once it is changed. Saving it unchanged is a press, with the saved value as its base.

`savedAt` replaces today's guess that an unchanged saved value "hasn't caught up", which is #1426.

### What each event does

`S` is the saved value in the newest read.

| Event                                                                     | No edit here                                        | An edit here                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The operator changes the value                                            | An edit starts. `base` is the saved value shown     | `value` changes. Once it is the same as `base`, nothing is unsaved, and the text stays as typed until the field is left. Then the edit ends and the field shows `S`                                                                                                                        |
| A record is picked that has to be read first                              | An edit starts at the pick, `pending`               | It is `pending`, and `base` stays                                                                                                                                                                                                                                                          |
| That read ends                                                            | Nothing. Its edit was dropped, and so was its token | With its token, it gives `value`, or the part of it that was picked. If it failed, the edit goes back to what it was before the pick                                                                                                                                                       |
| A read gives `S` = `base`                                                 | Nothing                                             | Nothing                                                                                                                                                                                                                                                                                    |
| A read gives `S` = `value`                                                | The field shows `S`                                 | `base` becomes `S`. Nothing is unsaved, so the edit ends, or ends once the field is left. While it is `pending` it stays                                                                                                                                                                   |
| A read gives another `S`                                                  | The field shows `S`                                 | The notice. Saving is off until the operator answers                                                                                                                                                                                                                                       |
| **Keep mine**                                                             |                                                     | `base` becomes the `S` the notice showed. What is typed after that replaces `S` knowingly, so nobody is asked again                                                                                                                                                                        |
| **Use the saved one**, or Discard                                         |                                                     | The edit ends                                                                                                                                                                                                                                                                              |
| The save is confirmed                                                     |                                                     | `base` becomes what was sent, and the answer is compared as a read. If the operator typed on, the edit goes on from there                                                                                                                                                                  |
| The same save changed another edit's saved value                          |                                                     | That edit's `base` moves too, when the save named that value, its saved value was still `base`, and the answer's revision directly follows the one sent. Otherwise it is asked about, as when the server works the value out: marking two readings as one item can change a lot's quantity |
| Refused: the value changed                                                |                                                     | The batch is read again, and the notice follows from that read                                                                                                                                                                                                                             |
| Refused: the revision moved                                               |                                                     | The values are read again. If the revision moved, and each one sent has a base and may still replace `S`, the same values are sent again, at most three times. If one may not, the notice. After three: "This keeps changing. Save again"                                                  |
| Refused for another reason, such as a lot already approved or lost access |                                                     | The edit and its `base` stay, and the reason is shown. Save can be pressed again. An earlier send without an answer stays unknown, as `leavesEarlierSendUnknown` says now                                                                                                                  |
| No answer                                                                 |                                                     | "Not known whether this was saved. **Try again**". Changes can be typed, and wait                                                                                                                                                                                                          |
| A read shows what was sent, before the answer                             |                                                     | It is taken as this page's own, so `base` moves to it, and nobody is asked                                                                                                                                                                                                                 |
| The subject goes                                                          | The form goes                                       | The form stays as `last` drew it, with a reason and Discard                                                                                                                                                                                                                                |
| The subject comes back                                                    | The form is drawn                                   | The edit carries on, and is compared again                                                                                                                                                                                                                                                 |
| A new record the choice names is retired                                  | Nothing                                             | The choice is still named, can't be saved, and another can be made (#1908)                                                                                                                                                                                                                 |
| The form closes, or the page's tab changes                                | Nothing                                             | The guard asks first, as now. Discarding ends the edit                                                                                                                                                                                                                                     |

**While a save is on its way or has no answer**, **Keep mine** and **Use the saved one** wait for it, and Discard first reads the saved values, as it does now. Otherwise this could happen: 12 is sent over 10 and lands, the reply is lost, another tab saves 15, and the operator keeps 12. The first save is then confirmed, and the choice to keep 12 over 15 would be gone without a word. After **Try again** the 12 is known to have been saved and replaced, so the field shows 15.

**The same value, written differently**, never changes a field while it is typed in. Typing 1.05 passes through 1.0, which is the same quantity as 1.

While a save has no answer, its edit stays even when the draft is put back to `base`, because the save may have landed. The trial found that case.

### One save with several values

A form with several fields holds one edit for each, and sends those that changed in one request. The server compares all of them and saves all or none. Its refusal names each that changed.

Some choices are one value: a supplier with the new record it names, a quantity with its unit, a category with what happens to its parameters, and a Part's choice with the lots that share it, as they were shown. The definition decides that, and it is the first thing to settle for each form. The trial found most of its faults there.

### What the server needs

Every save already takes the lock of the batch or of its files. The comparison goes after that lock, in the same transaction. A value is sent as `{ base, value }`, and refused with a 412 and the names of those that changed.

| Value                                                              | Compared today                                                                                  | Needs                                                                                                                                                                      | PR        |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Part name, tags, description, category, parameters, MPN and SKU    | The value, by `requireBase`                                                                     | Nothing                                                                                                                                                                    |           |
| A company or template across Parts                                 | The Parts that were shown                                                                       | Nothing                                                                                                                                                                    |           |
| New parameter, fills, company part, bought as                      | The value                                                                                       | Nothing                                                                                                                                                                    |           |
| Stock details and stock defaults                                   | Each field                                                                                      | Nothing                                                                                                                                                                    |           |
| A new catalogue record's fields                                    | Each field; its version when retired                                                            | Nothing                                                                                                                                                                    |           |
| A region's lot and its same-item mark                              | The region as shown                                                                             | Nothing                                                                                                                                                                    |           |
| Batch settings, and instructions for the batch or a group          | The batch's revision                                                                            | The trial adds it                                                                                                                                                          | The trial |
| Lot label, Part, quantity, location and details                    | The batch's revision                                                                            | A base for each                                                                                                                                                            | PR-D      |
| Part label and location                                            | The batch's revision                                                                            | A base for each                                                                                                                                                            | PR-D      |
| A Part's whole choice, which six places write                      | The batch's revision. Comparing matches also compares the lots that share the Part, on the page | The whole choice as the base, and the lots shown where a choice is for all of them. Changing one field in it goes through the record edits, which have a base of their own | PR-D      |
| Leaving a lot out                                                  | The batch's revision                                                                            | The reason it replaces, or none                                                                                                                                            | PR-D      |
| Starting a Part for a lot                                          | That the lot has none                                                                           | Nothing                                                                                                                                                                    |           |
| Confirming a proposed location                                     | That it is still proposed                                                                       | The lot's location as the base                                                                                                                                             | PR-D      |
| A region's place, its readings and its visible count               | The batch's revision                                                                            | A base for each                                                                                                                                                            | PR-F      |
| Accepting a suggested new version of a region                      | The batch's revision                                                                            | The region as shown                                                                                                                                                        | PR-F      |
| A group's location                                                 | The batch's revision                                                                            | A base                                                                                                                                                                     | PR-G      |
| A group's name, a file's note, and the attachment of a lot or Part | The files' revision                                                                             | A base for each                                                                                                                                                            | PR-G      |

A save tried again is never compared a second time, because `idempotent` looks for the key first.

The refusals that exist keep their names: `record_field_changed`, `stock_field_changed`, `catalogue_draft_changed` and `region_changed`, and the trial's two. The store treats them all as "the value changed", so PR-A to PR-C change only the page. They share the 412 status with `revision_conflict`, so the code tells them apart. `classifyFailure` drops the names that come with a 412 today, and has to keep them. The values that get a base here share one new refusal.

### Typed input that replaces nothing

Answers, notes, reasons and messages have no base. They join the store with only a name and a way to discard, so the page has one list of unsaved work. Their own checks, such as which question an answer is for, don't change. One of them does write a saved value: an answer about a Part's MPN or manufacturer is saved in the Part's choice. It names the choice it replaces from PR-D on, beside the question. Bulk edit, Restructure and the image choices join in the same way and keep their own comparison.

Four stores already keep such input outside the forms: `pending-messages`, `pending-sends`, `sent-answers` and `unsaved-drafts`, read together through `lifecycle/unsaved-work.ts`. They stay its owners. Messages outlive the page on purpose, and the restore and update steps read them. The page's list reads them too, and copies nothing.

This part of the store comes in PR-A, because Records draws such input beside its fields. A page's "unsaved" props go only once all of its input has joined.

### Making sure no form is missed

- **One table answers for every kind of change** in the contract, and for each operation of `record`, in PR-A: held by the store, guarded by its revision alone, or still the old way, with the PR that moves it. A new kind without an answer doesn't compile.
- **The clients' types follow the table.** A kind held by the store is taken only from the store, or from `pressed` with the values it replaces. A kind still the old way is taken from anyone. So each PR closes its own kinds, and the settings form can stay as it is. `useIdentityAnswer` sends several kinds through its own plan, and is named as the exception until PR-F.
- **A lint rule lists the files that may still use the old hooks.** Each PR shortens the list, and the last one removes it with the hooks.
- A test goes through every definition, and fails for one that the server's own test doesn't cover.

| Change                                                                               | Answer                                                                                     | In           |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ------------ |
| `record`                                                                             | Held. The server compares now                                                              | PR-A to PR-C |
| `start_part`, `confirm_fill`, `confirm_company_part`, `choose_bought_as`             | Held. The server compares now                                                              | PR-B         |
| `catalogue_draft`                                                                    | Held. The server compares now                                                              | PR-C         |
| `lot`, `part`, `lot_exclusion`, `confirm_location`                                   | Held, with a base from PR-D. A lot's stock has one                                         | PR-C to PR-E |
| `observation`, `observation_move`, `observation_same_item`, `observation_suggestion` | Held. Moves, same item and a suggested lot are compared now. A suggested new version isn't | PR-E, PR-F   |
| `group_location`, `rename_group`, `evidence_note`, `select_attachment`               | Held                                                                                       | PR-G         |
| Instructions                                                                         | Held. The trial adds the base                                                              | PR-H         |
| `FieldAnswer`, which writes a lot's quantity or stock                                | Guarded by its question's basis. Joins the list                                            | PR-B         |
| `batch_settings`                                                                     | The trial's own form                                                                       | PR-I, or not |
| `add_part`, `add_lot`, `note`, `group`, `derive`                                     | Replaces nothing                                                                           |              |
| `batch`                                                                              | Archiving. Its revision alone. The settings send the title                                 |              |
| `ungroup`, `move`, `move_many`, `remove`, `restore`, `link`                          | Actions on files. Their revision, and what was shown                                       |              |
| `select_images`                                                                      | Its revision, and the proposal it confirms                                                 |              |
| Bulk edit, `split_lot`, `merge_lots`, `move_lots`                                    | Their preview                                                                              |              |

The table can't see a pick that is kept in a component's own state and not sent yet, as in #1931. So each page's PR reads every `useState` on that page, and its review is asked to do the same.

### What carries over from the trial, and what doesn't

Read at `27f7846a0`, while it is still in review.

| From the trial                                                           | Here                                                                                                     |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `replaced-value.ts`: comparing values, and how a value stands            | As it is                                                                                                 |
| The server as the judge, and the refusal that names each value           | As it is, for every value                                                                                |
| Deciding first what counts as one value                                  | In each definition                                                                                       |
| `pending`, and a save whose reply was lost                               | As it is, and `pending` also covers a record being read                                                  |
| The server first, then the page                                          | PR-D before PR-E. In PR-F and PR-G both sides are small enough for one PR                                |
| The seeded test with two clients and events between the page's own calls | The model for the shared test                                                                            |
| Saving by itself, and waiting while text is composed                     | Stays with the settings. Other forms have a button, or save on leaving a field                           |
| One Keep for the whole form, which then covers one exact draft           | No. Each value is asked about alone, and its notice shows the newer value, so the draft may change after |
| Merging two edits of one new record, field by field                      | No. It suits a record nobody else uses yet                                                               |
| The logo's own lane                                                      | No                                                                                                       |

The settings form moves last, in PR-I, and only its held values do. Its queue stays. If that gains nothing by then, it stays as it is, because it already follows the same rule. Batch instructions then keep two editors, as now, and the server stops either from replacing the other's text unseen.

### How this fits with the recent moves

\#1787, #1794 and #1797 split code out of `App.tsx`, `ProcessingWorkspace.tsx` and `Batch.tsx` without changing what it does. They left the saving of values in `Batch.tsx` on purpose. This plan adds the store to `useBatchStores`, which they made, and then shortens `commit` and the code that holds a batch back. Nothing they moved has to move again.

### Every holder today

Searched at `d2ba31bf0`, leaving out tests: files that draw a control (104), calls of the draft hooks (130), `useState` and `useReducer` (370), names for "unsaved" (446 lines), edit kinds (92) and client commands (54). No single search finds them all. Searching for the hooks misses the picks nobody reports.

| How it is held                            | Forms                                                                                                                                                                            | Base                                                                          | When the saved value changes                                                    | Moves in                                                          |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `useFieldDraft`                           | Name and tags (`PartEditor`), `PartDescriptionField`, `SourcingEditor`, `ParameterEditor`, `CompanyPartEditor`, `ParameterFillEditor`, `ParameterChangeEditor`, `BoughtAsEditor` | The value, sent                                                               | Asks: keep or take                                                              | PR-A, PR-B                                                        |
| `useDraft`                                | Category (`PartEditor`), a new parameter (`ParameterEditor`), `CompanyEditor`, `TemplateEditor`, `ProposedCompanyEditor`                                                         | The value or the Parts, sent                                                  | Asks                                                                            | PR-B                                                              |
| `useDraft`, without a base                | `PartDecision`, which opens with what the agents propose                                                                                                                         | None                                                                          | Says nothing                                                                    | PR-B                                                              |
| A base for each field in the form's state | `StockDetailsEditor`, `CatalogueDraftEditor`                                                                                                                                     | Each field, sent                                                              | Asks for each field                                                             | PR-C                                                              |
| Plain state that nothing reports          | `DraftOffers`, a file's lot in `ReviewMap`, sent by its own `link()` with a new key each time                                                                                    | None                                                                          | Drops the pick, or ignores it                                                   | PR-C, PR-F                                                        |
| `useFieldEdit`                            | `QuickLotEdit`, `CaptureEditor`                                                                                                                                                  | On the page only                                                              | "Save again to replace"                                                         | PR-E                                                              |
| Plain state with `useReplan`              | `ExcludeLot`, `CompareMatches`                                                                                                                                                   | On the page only                                                              | "Save again to replace"                                                         | PR-E                                                              |
| The same                                  | `RegionStage`, `ReadingEdit`                                                                                                                                                     | On the page only                                                              | "Save again to replace"                                                         | PR-F                                                              |
| `useRegionChoice`, which nothing reports  | `ObservationMove` in Lots, and two pickers in `ReviewMap`                                                                                                                        | The region as shown, sent                                                     | Drops the pick and says so                                                      | PR-E, PR-F                                                        |
| State of its own                          | `GroupLocationControl` and `SubjectAttachmentChoice`, which save on a pick                                                                                                       | None                                                                          | A group's location says nothing. An attachment is refused when any file changed | PR-G                                                              |
| State of its own                          | The name in `EvidenceGroup`, which saves on leaving it                                                                                                                           | On the page, not compared                                                     | Newer files wait while it is typed, so the save is refused                      | PR-G                                                              |
| The revision from when it opened          | A file's note (`MediaTextEditor`)                                                                                                                                                | The files' revision                                                           | Any change of the batch's files refuses the save until it is opened again       | PR-G                                                              |
| The revision from when it opened          | Instructions for the batch or a group (`InstructionForm`)                                                                                                                        | The batch's revision                                                          | Any change of the batch refuses the save until it is opened again               | PR-H                                                              |
| State of its own                          | `InstructionField`                                                                                                                                                               | None                                                                          | Keeps the text. After a lost reply, pressing again is a new save                | PR-H                                                              |
| `useSaveQueue`, which saves by itself     | `BatchSettingsPanel`: settings, instructions and logo                                                                                                                            | The whole form. The trial makes it each value                                 | One Keep or Discard for the form                                                | PR-I                                                              |
| State of its own                          | `BatchDefaultsForm`, on a settings page                                                                                                                                          | The settings row's revision                                                   | Reload only                                                                     | Not moved                                                         |
| `usePreviewedCommand`                     | `BulkEditPanel`, `RestructureDialog`                                                                                                                                             | The preview                                                                   | Previews again, and names what changed                                          | Joins the list in PR-E                                            |
| State of its own                          | `ImagesProposalSection`                                                                                                                                                          | The proposal and the files' revision. Its redo request (`redoDraft`) has none | Keeps the choice, and offers the newer proposal                                 | Joins the list in PR-H                                            |
| The selection's revision                  | Files selected to group or move                                                                                                                                                  | The selection                                                                 | The operator sorts it out                                                       | Keeps its own rule. Joins the list in PR-G, so leaving still asks |
| A form with its own rule                  | The agents settings page                                                                                                                                                         | The settings row                                                              | Says so, and blocks the save                                                    | Not moved                                                         |
| State of its own                          | The InvenTree token                                                                                                                                                              | None. It can't be read back                                                   | Says nothing                                                                    | Not moved                                                         |

Typed input that replaces no saved value, and only joins the list:

| Where            | Input                                                                                                                                                                                                | Joins in |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Records, Examine | Answers to a field's question (`FieldQuestion`, which uses `useDraft`)                                                                                                                               | PR-B     |
| Records, Examine | Answers about an MPN or manufacturer (`useIdentityAnswer`)                                                                                                                                           | PR-C     |
| Records, Lots    | Flag reasons (`LotFlags`)                                                                                                                                                                            | PR-C     |
| Records          | Messages (`AskControl`), fetching a datasheet (`DatasheetFetch`)                                                                                                                                     | PR-C     |
| Lots             | The lot panel's answers, a dismissal's reason (`DismissWarning`), a new lot or Part (`CaptureEditor`), and the InvenTree ID typed for a lost record (`LostRecordAnswers`, in Ready to add and Added) | PR-E     |
| The Map          | What to tell Examine (`TellExamine`), and a file's lot                                                                                                                                               | PR-F     |
| Files            | A new group's name (`MediaTextEditor`), a page range (`PageRangeForm`), a crop (`MediaCropDialog`), uploads                                                                                          | PR-G     |
| Processing       | Session and Match answers, chat messages, and what to redo in the images (`redoDraft`)                                                                                                               | PR-H     |
| Capture          | A note for the batch (`EvidenceNoteForm`)                                                                                                                                                            | PR-I     |

Buttons that save at once, without a choice to hold, use `pressed`: **Use … instead**, shared tags, confirming proposals, including a lot again and answering suggestions. Two of them write a Part's whole choice with no base today.

### Each page, and when it is done

Made by following the imports from each page to every component that draws a control and keeps state, so a form on two pages shows on both. Each PR makes it again for its page. Here "Lots" is the rest of Review: Lots, Ready to add and Added.

| Page       | Forms on it, and the PR each moves or joins in                                                                                                                                                                                                                                                                                                                                                             | Newer values stop waiting in                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Records    | `PartEditor`, `PartDescriptionField` (A, B). `SourcingEditor`, `ParameterEditor`, `CompanyEditor`, `TemplateEditor`, `ProposedCompanyEditor`, `ParameterFillEditor`, `ParameterChangeEditor`, `CompanyPartEditor`, `BoughtAsEditor`, `PartDecision`, `FieldQuestion` (B). `StockDetailsEditor`, `CatalogueDraftEditor`, `DraftOffers`, `useIdentityAnswer`, `AskControl`, `LotFlags`, `DatasheetFetch` (C) | PR-E, with Lots                                                               |
| Lots       | `LotFlags` (C). `QuickLotEdit`, `CaptureEditor`, `ExcludeLot`, `CompareMatches`, `ObservationMove`, `BulkEditPanel`, `RestructureDialog`, `DismissWarning`, the answer forms, `LostRecordAnswers` (E). `SubjectAttachmentChoice` (G) saves on a pick, so it keeps nothing a newer batch could drop                                                                                                         | PR-E                                                                          |
| The Map    | `RestructureDialog` (E). `RegionStage`, the pickers of `ReviewMap`, `TellExamine` (F)                                                                                                                                                                                                                                                                                                                      | PR-F                                                                          |
| Processing | `FieldQuestion` (B), `useIdentityAnswer` (C), `RegionStage`, `ReadingEdit` (F). `InstructionField`, Session and Match answers, messages, `ImagesProposalSection` (H)                                                                                                                                                                                                                                       | PR-H                                                                          |
| Capture    | `EvidenceGroup`, `MediaTextEditor`, `GroupLocationControl`, `SubjectAttachmentChoice`, `PageRangeForm`, `MediaCropDialog`, uploads (G). `InstructionForm` (H). `BatchSettingsPanel`, `EvidenceNoteForm` (I)                                                                                                                                                                                                | Files: PR-G, but PR-H while a group's instructions are typed. The batch: PR-I |

`MappingReader` in Records also takes typed text, a record's ID. It only reads that record, so it holds nothing to save.

**Until then, the page's old list still hears of it.** The store reports its edits for a page into the list that page has now (`draftDirty` and its like). So a form that moves early, such as `FieldQuestion` on Examine, still holds the batch back, locks what a save would remount, and asks before leaving. PR-A builds this, and the PR in the last column removes it for its page.

### How the forms move

| PR   | What moves                                                                                                                                                                                                                                             | What goes                                                                                                                                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A | The store, for edits and for input that replaces nothing. The shared test, and a Part's name, tags and description                                                                                                                                     | Those three forms' own wiring                                                                                                                                                                                                                               |
| PR-B | The other Records fields, and answers to a field's question                                                                                                                                                                                            | `useFieldDraft`, `useDraft`, `field-draft.ts`                                                                                                                                                                                                               |
| PR-C | Stock details, new catalogue records, the category's parent, and the rest of Records' input. Its list of unsaved work comes from the store                                                                                                             | The `bases` maps, `useUnsaved`, `useDirtySources` inside Records, and the "unsaved" props there. `KeptForm` only draws                                                                                                                                      |
|      | **First stop point**                                                                                                                                                                                                                                   |                                                                                                                                                                                                                                                             |
| PR-D | The server compares lots, Parts and exclusions. The forms send what the operator was last told is saved, or what the form began from. `useReplan` knows both, and has to hand it to the change, or **Save again to replace** would be refused for ever | Nothing                                                                                                                                                                                                                                                     |
| PR-E | Review's lots: quick edit, the lot and Part editors, leaving a lot out, comparing matches, moving a reading. A lot with an edit stays open                                                                                                             | `useFieldEdit`, `useInputReport`, the key that remounts Lots on every save, and holding a batch back in Lots and Records                                                                                                                                    |
|      | **Second stop point**                                                                                                                                                                                                                                  |                                                                                                                                                                                                                                                             |
| PR-F | The Map and Examine: places, readings, moves, same item. A file's lot joins the list, and is still sent by `link()`                                                                                                                                    | `useReplan`, `Replan`, `useRegionChoice`, and holding a batch back on the Map                                                                                                                                                                               |
| PR-G | A group's name and location, a file's note, and attachments, through the files' own sender, which also takes over `link()` so a lost answer can be tried again                                                                                         | The frozen revision in `MediaTextEditor`, the name's own state, and holding newer files back, except while a group's instructions are typed. The server's check comes in the same PR, because the hold is all that stops one tab's name replacing another's |
| PR-H | Processing's and the groups' instructions, through the instructions' sender. Answers and messages join the list                                                                                                                                        | `InstructionField`'s own draft, the frozen revision in `InstructionForm`, holding newer files back for it, the key that remounts Processing on a save, and holding a batch back there                                                                       |
| PR-I | Capture's settings form, if it gains from it                                                                                                                                                                                                           | Holding a batch back on Capture, `useReportDirty` and `useDirtySources` on the batch's pages, and the lint list. The two settings pages keep `useReportDirty`                                                                                               |

Records goes first because the server already compares its values, so only the page changes. A page stops holding newer values back only once every form on it has moved or joined. Until PR-E, Review still waits, so "values nobody edited stay current" isn't true of it yet. If the work stops after PR-C, that stays as it is now.

## State, authority and failure behavior

[The life of an edit](#the-life-of-an-edit) has the state. The server stays the authority for what is saved, so a fault in the page's comparison causes a question or a refusal and not a silent overwrite. A fault in the store can still lose an edit, which is what the shared test is for. Losing access, a lost connection and the update notice stop saves as they do now, and edits wait.

## Verification strategy

**One test for the order of events.** It drives the store, the sender and two clients against a simulated server, from a seed. It knows no form, so it runs fast and covers them all.

- **Events:** typing, putting back, saving, Keep mine, Use the saved one, Discard, another client's save of the same or another value, a read that lands late or out of order, a refusal, a lost answer that did or didn't save, Try again, the subject going and coming back, the form closing and opening, a pick's read ending, failing or being overtaken by another pick, a batch read landing during it with the old or the same value, an upload starting and failing, a read with other content at the same revision, and text that passes through the same value written differently.
- **Between calls:** the page reads, compares, sends, and may read and send again. Any event can land between two of those.
- **After every step:**
  1. Nothing saved was replaced unless this page had shown it.
  2. Nothing typed is gone unless it was saved or discarded, and no key changes the rest of the text.
  3. A value without an edit shows the newest read.
  4. The list of unsaved work is exactly what the model says.
  5. One key never carries two requests, and a save without an answer isn't followed by a different one.
- **When events stop:** every edit is saved, discarded or waiting for the operator. Nothing is stuck.

The simulated server calls the same `mayReplace`, answers a repeated request in both ways the real one does, and cites the server code for each other thing it does.

**One test for every definition**, in a table: reading what its change would save gives that value back, or none where the save removes what it edits, such as a company replaced on every Part. The same value written differently is the same, and a subject that is gone gives none.

**One PostgreSQL test for every definition** whose server side a PR changes: an old base is refused and nothing is written, the same request sent again changes nothing and answers as its sender does, and a change of another value passes.

**For each form**, one short test that it uses its definition and draws the notice. The sequence tests a form has now go when it moves, and only after the shared test is seen to produce each order they pin.

**One mounted page**, seeded, with a lot, a Part and the instructions, in PR-H. It checks what the store can't: remounts, the guard and the tabs together.

Core flows touched, all existing. Each PR reads the flow's named tests in `tooling/test-obligations/register.json`, and extends the one that covers its page.

| Flow                   | What changes                                      | In           |
| ---------------------- | ------------------------------------------------- | ------------ |
| `review-lots-records`  | How an edit is held, and a lot's base on the wire | PR-A to PR-E |
| `capture-edit-lots`    | The request                                       | PR-D, PR-E   |
| `review-map`           | The request, and how a pick is held               | PR-F         |
| `processing-examine`   | The request for a reading                         | PR-F         |
| `capture-add-evidence` | The request for a group's name and a file's note  | PR-G         |
| `capture-create-batch` | Only if the settings form moves                   | PR-I         |

## Migration, rollout and recovery

No stored shape changes. A PR that changes a request raises the client level, so a tab from before is told to reload. Each PR can be reverted alone, newest first. The server's comparison can stay if the page's part is reverted, because the old forms send a base too from PR-D on, the one the operator was last told of.

## When to stop

Stopping leaves no form half moved. What has moved works, what hasn't works as it does now, and the lint list says which is which.

**After PR-C**, with Records moved, the work stops for the owner's decision. Going on makes sense only if all of these hold, measured against a baseline taken before PR-A:

- Records has less code than before, leaving out tests and counting the store.
- At most two of its forms needed something the store had to learn for them alone.
- No two review rounds in a row found a fault in the order of events. If they did, the rule is wrong and not the form.
- The tests take no longer than those they replaced.

**After PR-E**, ask the same of Review's lots, and whether operators met anything new.

If it fails at the first point, keep Records as it is then. The owner can still choose PR-D and the server half of PR-F and PR-G. That is the server-only option, and it ends the silent overwrites. The other issues stay open with their own fixes.

Stop at once if a moved form loses an operator's edit in real use and the cause is the store.

## Risks and open decisions

- **A fault in the store reaches every form.** That is the price of one place. Its test comes first, in PR-A, with three simple forms.
- **Two ways at once, for some time.** PR-C and PR-E each finish a page, so nobody has to guess which way a page uses.
- **More questions than before.** A value an agent changes often, such as a Part's whole choice, may ask often. The page compares the same values now, so it should ask as often as it does today. PR-D counts it with the agents' scripted run, and a choice that asks too often is split into smaller values.
- **A newer batch under open forms.** Code may count on the batch standing still while something is typed. Each PR that stops holding a batch back searches for it, and the mounted test covers it.
- **A change across Parts is checked more loosely by the server.** It takes fewer Parts than were shown, and the page would ask. That is safe, and the definition says so.
- **Values that can be written two ways.** 1 and 1.0 are one quantity. Its definition says so, and the server uses the same comparison.
- **A value that went away and came back.** Another tab saves 15, then 10 again. The edit made over 10 is accepted, because the operator saw 10. The trial chose the same.
- **The trial is still in review.** If its rule changes, this design follows it before PR-A.
- **The product choices** are in [the proposal](proposal.md#open-decisions-and-assumptions).
