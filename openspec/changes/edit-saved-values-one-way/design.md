# Design assessment

## Context and grounding

A large change made of small ones. The rule already exists: the trial's `contracts/src/replaced-value.ts` compares a base, a value and what is saved, and knows nothing about settings. What is missing is one owner for the edit on the page, and a base on the wire for the values that have none.

### Why the last plan stopped and this one may not

`forms-keep-their-revision` listed the forms by hand and gave each a hook. Every review found another form. It also tied an edit to a batch revision, so each form had to list what its edit depended on.

- **An edit is tied to a value, not a revision.** What it depends on is what it replaces, so there is no second list to get wrong.
- **A form that is missed is visible.** It can't send a save, because the page's `edit` takes only what the store makes.
- **Forms move one at a time**, and a form not yet moved works as it does now.

## Goals and constraints

[The proposal](proposal.md) gives the scope, and [the spec](specs/saved-value-edits/spec.md) the behaviour.

- No form works out "unsaved", "changed since" or "whose value is this".
- The batch revision check stays on every save. Here it only means "read again", and it keeps the comparison and the write on one batch.
- At every merge each form uses the old way or the new one, never both.

**Blocking finding in any PR:** something a real operator can reach in normal use that loses an edit, saves over a value nobody was shown, or leaves a form stuck.

## Decisions and alternatives

### The shared pieces

| Piece                                      | Where                                           | What it owns                                                                                                      |
| ------------------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| The rule: `mayReplace` and `valueStanding` | `contracts/src/replaced-value.ts`, the trial    | How a base, a value and the saved value compare. The page and the server both call it                             |
| A value's definition                       | One small file for each value, by its domain    | How to read it from the batch or from Records, what to call it, when two are the same, and its change on the wire |
| The held edits                             | `frontend/src/edits/`, made in `useBatchStores` | Each edit's base and value. Pure transitions, with a store around them                                            |
| `useSavedValue(definition, subject)`       | The same folder                                 | Nothing. It gives a form the value to draw, its standing, and `change`, `keepMine`, `takeSaved` and `save`        |
| The sender: today's `commit`               | `Batch.tsx`                                     | The one save on its way, with its exact request and key, and whether its answer is known                          |
| The saved values                           | The batch and Records queries, as now           | What is saved, and the revision it was read at                                                                    |
| `SavedElsewhere`                           | `frontend/src/components/ui/`                   | The notice and its two buttons                                                                                    |

An edit's key is its value and its subject, such as the quantity of one lot. Two forms for one value share one edit, so they can't disagree. Today batch instructions have two editors with different rules.

**Who owns each fact:**

| Fact                     | Owner                                       | Worked out, never kept                               |
| ------------------------ | ------------------------------------------- | ---------------------------------------------------- |
| What is saved            | The server, and the newest read on the page |                                                      |
| What the operator chose  | The held edit                               |                                                      |
| What they started from   | The held edit's base                        |                                                      |
| Unsaved                  |                                             | Value and base differ, or a file is still on its way |
| Changed since            |                                             | The saved value is neither the base nor the value    |
| Whose value it is        |                                             | The edit's key                                       |
| Whether it can be edited |                                             | The definition finds no value: its subject is gone   |
| A save is running        | The sender                                  | It names the edits it carries                        |
| A read is running        | The query                                   |                                                      |
| Unsaved work on the page |                                             | The list of held edits                               |

### The life of an edit

Nothing is persisted. The store lives as long as the page shows the batch, above every remount.

| Field     | Meaning                               | Set by                                                                           | Cleared by                                     | Read by                      | Invariant                                              |
| --------- | ------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------- | ------------------------------------------------------ |
| `value`   | What the operator chose               | A change                                                                         | Saved, discarded, or the same as what is saved | The form, the save           | Only the operator changes it                           |
| `base`    | The saved value it replaces           | The first change, from what the form showed. **Keep mine**. This page's own save | With the edit                                  | The save, the comparison     | It is always a value this page showed, or saved itself |
| `pending` | A file still uploading for this value | The upload starting                                                              | The upload ending                              | "Unsaved"                    | An edit that doesn't show yet still counts             |
| `last`    | What the form was last drawn with     | Each read that still has the subject                                             | With the edit                                  | A form whose subject is gone | Only ever drawn, never saved                           |

Beside the edits, for the whole page:

| Field                 | Meaning                                                      | Set by     | Cleared by                                                                                   | Read by                 | Invariant                                               |
| --------------------- | ------------------------------------------------------------ | ---------- | -------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------- |
| The save on its way   | Its request, key, the edits it carries and the value of each | The send   | Its answer, a refusal that proves it saved nothing, or the operator loading the saved values | The form, the next save | Sent again exactly as it was                            |
| `savedAt` for a value | What this page saved, and the revision that gave             | The answer | A read at that revision or later                                                             | The value to draw       | An older read never puts back what this page just saved |

`savedAt` replaces today's guess that an unchanged saved value "hasn't caught up", which is #1426.

### What each event does

`S` is the saved value in the newest read.

| Event                                         | No edit here                              | An edit here                                                                                                                |
| --------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The operator changes the value                | An edit starts, `base` is the value shown | `value` changes. Back to `base`: the edit ends, and the field shows `S`                                                     |
| A read gives `S` = `base`                     | Nothing                                   | Nothing                                                                                                                     |
| A read gives `S` = `value`                    | The field shows `S`                       | The edit ends                                                                                                               |
| A read gives another `S`                      | The field shows `S`                       | The notice. Saving is off until the operator answers                                                                        |
| **Keep mine**                                 |                                           | `base` becomes the `S` the notice showed. What is typed after that replaces `S` knowingly, so nobody is asked again         |
| **Use the saved one**, or Discard             |                                           | The edit ends. Neither is offered while a save is on its way. Without an answer, the saved values are read first            |
| The save is confirmed                         |                                           | `base` becomes what was sent. If the operator typed on, the edit goes on from there                                         |
| Refused: the value changed                    |                                           | The batch is read again, and the notice follows from that read                                                              |
| Refused: the batch's revision moved           |                                           | The batch is read again. If every edit carried may still replace `S`, sent again, at most three times. Otherwise the notice |
| No answer                                     |                                           | "Not known whether this was saved. **Try again**". Changes can be typed, and wait                                           |
| A read shows what was sent, before the answer |                                           | It is taken as this page's own, so `base` moves to it, and nobody is asked                                                  |
| The subject goes                              | The form goes                             | The form stays as `last` drew it, with a reason and Discard                                                                 |
| The subject comes back                        | The form is drawn                         | The edit carries on, and is compared again                                                                                  |
| The form closes, or the page's tab changes    | Nothing                                   | The guard asks first, as now. Discarding ends the edit                                                                      |

While a save has no answer, its edit stays even when the draft is put back to `base`, because the save may have landed. The trial found that case.

### One save with several values

A form with several fields holds one edit for each, and sends those that changed in one request. The server compares all of them and saves all or none. Its refusal names each that changed.

Some choices are one value: a supplier with the new record it names, a quantity with its unit, a category with what happens to its parameters. The definition decides that, and it is the first thing to settle for each form. The trial found most of its faults there.

### What the server needs

Every save already takes the lock of the batch, its files or the settings row. The comparison goes after that lock, in the same transaction. A value is sent as `{ base, value }`, and refused with `412 value_changed` and the names.

| Value                                                           | Compared today                       | Needs                                                                                                                | PR        |
| --------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | --------- |
| Part name, tags, description, category, parameters, MPN and SKU | The value, by `requireBase`          | Nothing                                                                                                              |           |
| A company or template across Parts                              | The Parts that were shown            | Nothing                                                                                                              |           |
| New parameter, fills, company part, bought as                   | The value                            | Nothing                                                                                                              |           |
| Stock details and stock defaults                                | Each field                           | Nothing                                                                                                              |           |
| A new catalogue record's fields                                 | Each field; its version when retired | Nothing                                                                                                              |           |
| A region's lot and its same-item mark                           | The region as shown                  | Nothing                                                                                                              |           |
| Batch settings and instructions                                 | The batch's revision                 | The trial adds it                                                                                                    | The trial |
| Lot label, Part, quantity, location and details                 | The batch's revision                 | A base for each                                                                                                      | PR-D      |
| Part label and location                                         | The batch's revision                 | A base for each                                                                                                      | PR-D      |
| A Part's whole choice, which six places write                   | The batch's revision                 | The whole choice as the base. Changing one field in it goes through the record edits, which have a base of their own | PR-D      |
| Leaving a lot out                                               | The batch's revision                 | The reason it replaces, or none                                                                                      | PR-D      |
| A region's place and its readings                               | The batch's revision                 | A base for each                                                                                                      | PR-F      |
| A group's location, name and note                               | The batch's revision, or its files'  | A base for each                                                                                                      | PR-G      |
| Batch defaults                                                  | The settings row's revision          | Nothing. One form edits the row                                                                                      |           |

A replay after a lost answer still gives its first answer, because `idempotent` looks for the key before any comparison.

The refusals that exist (`record_field_changed`, `stock_field_changed`, `setting_changed` and `region_changed`) become `value_changed` when their forms move. The sender understands all of them until then.

### Typed input that replaces nothing

Answers, notes, reasons and messages have no base. They join the store with only a name and a way to discard, so the page has one list of unsaved work. Their own checks, such as which question an answer is for, don't change. One of them does write a saved value: an answer about a Part's MPN or manufacturer is saved in the Part's choice. It names the choice it replaces from PR-D on, beside the question. Bulk edit, Restructure and the image choices join in the same way and keep their own comparison.

### Making sure no form is missed

- `edit` takes a change that only the store or `pressed` can make, by its type. `pressed` is for a button without a choice, such as **Ungroup**, and takes the values it replaces.
- A lint rule lists the files that may still use the old hooks. Each PR shortens the list, and the last one removes it with the hooks.
- A test goes through every definition, and fails for one that the server's own test doesn't cover.

A pick kept in a component's own state can still be missed, as #1931 was. So each page's PR reads every `useState` on that page, and its review is asked to do the same.

### What carries over from the trial, and what doesn't

Read at `27f7846a0`, while it is still in review.

| From the trial                                                           | Here                                                                                                     |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `replaced-value.ts`: comparing values, and how a value stands            | As it is                                                                                                 |
| The server as the judge, and the refusal that names each value           | As it is, for every value                                                                                |
| Deciding first what counts as one value                                  | In each definition                                                                                       |
| `pending`, and a save whose reply was lost                               | As it is                                                                                                 |
| The server first, then the page                                          | PR-D before PR-E. In PR-F and PR-G both sides are small enough for one PR                                |
| The seeded test with two clients and events between the page's own calls | The model for the shared test                                                                            |
| Saving by itself, and waiting while text is composed                     | Stays with the settings. Other forms have a button, or save on leaving a field                           |
| One Keep for the whole form, which then covers one exact draft           | No. Each value is asked about alone, and its notice shows the newer value, so the draft may change after |
| Merging two edits of one new record, field by field                      | No. It suits a record nobody else uses yet                                                               |
| The logo's own lane                                                      | No                                                                                                       |

The settings form moves last, in PR-I, and only its held values do. Its queue stays. If that gains nothing by then, it stays as it is, because it already follows the same rule.

### How this fits with the recent moves

\#1787, #1794 and #1797 split code out of `App.tsx`, `ProcessingWorkspace.tsx` and `Batch.tsx` without changing what it does. They left the saving of values in `Batch.tsx` on purpose. This plan adds the store to `useBatchStores`, which they made, and then shortens `commit` and the code that holds a batch back. Nothing they moved has to move again.

### Every holder today

Searched at `d2ba31bf0`, leaving out tests: files that draw a control (104), calls of the draft hooks (130), `useState` and `useReducer` (370), names for "unsaved" (446 lines), edit kinds (92) and client commands (54). No single search finds them all. Searching for the hooks misses the picks nobody reports.

| How it is held                            | Forms                                                                                                                                                                            | Base                                          | When the saved value changes                                              | Moves in               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------- | ---------------------- |
| `useFieldDraft`                           | Name and tags (`PartEditor`), `PartDescriptionField`, `SourcingEditor`, `ParameterEditor`, `CompanyPartEditor`, `ParameterFillEditor`, `ParameterChangeEditor`, `BoughtAsEditor` | The value, sent                               | Asks: keep or take                                                        | PR-A, PR-B             |
| `useDraft`                                | Category (`PartEditor`), a new parameter (`ParameterEditor`), `CompanyEditor`, `TemplateEditor`, `ProposedCompanyEditor`                                                         | The value or the Parts, sent                  | Asks                                                                      | PR-B                   |
| `useDraft`, without a base                | `PartDecision`                                                                                                                                                                   | None                                          | Says nothing                                                              | PR-B                   |
| A base for each field in the form's state | `StockDetailsEditor`, `CatalogueDraftEditor`                                                                                                                                     | Each field, sent                              | Asks for each field                                                       | PR-C                   |
| Plain state that nothing reports          | `DraftOffers`, a file's lot in `ReviewMap`                                                                                                                                       | None                                          | Drops the pick, or ignores it                                             | PR-C, PR-F             |
| `useFieldEdit`                            | `QuickLotEdit`, `CaptureEditor`                                                                                                                                                  | On the page only                              | "Save again to replace"                                                   | PR-E                   |
| Plain state with `useReplan`              | `ExcludeLot`, `CompareMatches`                                                                                                                                                   | On the page only                              | "Save again to replace"                                                   | PR-E                   |
| The same                                  | `RegionStage`, `ReadingEdit`                                                                                                                                                     | On the page only                              | "Save again to replace"                                                   | PR-F                   |
| `useRegionChoice`, which nothing reports  | `ObservationMove`, and two pickers in `ReviewMap`                                                                                                                                | The region as shown, sent                     | Drops the pick and says so                                                | PR-F                   |
| State of its own                          | `GroupLocationControl`, which saves on a pick                                                                                                                                    | None                                          | Says nothing                                                              | PR-G                   |
| State of its own                          | The name in `EvidenceGroup`, which saves on leaving it                                                                                                                           | On the page, not compared                     | Replaces it without a word (#1933)                                        | PR-G                   |
| The revision from when it opened          | `MediaTextEditor`                                                                                                                                                                | The files' revision                           | Any change of the batch's files refuses the save until it is opened again | PR-G                   |
| The revision from when it opened          | `InstructionForm`                                                                                                                                                                | The batch's revision                          | Any change of the batch refuses the save until it is opened again         | PR-H                   |
| State of its own                          | `InstructionField`                                                                                                                                                               | None                                          | Keeps the text. After a lost reply, pressing again is a new save          | PR-H                   |
| `useSaveQueue`, which saves by itself     | `BatchSettingsPanel`: settings, instructions and logo                                                                                                                            | The whole form. The trial makes it each value | One Keep or Discard for the form                                          | PR-I                   |
| State of its own                          | `BatchDefaultsForm`                                                                                                                                                              | The settings row's revision                   | Reload only                                                               | PR-I                   |
| `usePreviewedCommand`                     | `BulkEditPanel`, `RestructureDialog`                                                                                                                                             | The preview                                   | Previews again, and names what changed                                    | Joins the list in PR-E |
| State of its own                          | `ImagesProposalSection`                                                                                                                                                          | The proposal and the files' revision          | Keeps the choice, and offers the newer proposal                           | Joins the list in PR-H |
| The selection's revision                  | Files selected to group or move                                                                                                                                                  | The selection                                 | The operator sorts it out                                                 | Not moved              |
| A form with its own rule                  | The agents settings page                                                                                                                                                         | The settings row                              | Says so, and blocks the save                                              | Not moved              |
| State of its own                          | The InvenTree token                                                                                                                                                              | None. It can't be read back                   | Says nothing                                                              | Not moved              |

Buttons that save at once, without a choice to hold, use `pressed`: **Use … instead**, shared tags, confirming proposals, including a lot again, answering suggestions, archiving, and the actions on the Map. Two of them write a Part's whole choice with no base today.

### How the forms move

| PR   | What moves                                                                                                               | What goes                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| PR-A | The store, the shared test, and a Part's name, tags and description                                                      | Those three forms' own wiring                                                                                          |
| PR-B | The other Records fields                                                                                                 | `useFieldDraft`, `useDraft`, `field-draft.ts`                                                                          |
| PR-C | Stock details, new catalogue records and the category's parent. Records' list of unsaved work comes from the store       | The `bases` maps, `useUnsaved`, `useDirtySources` inside Records, and the "unsaved" props there. `KeptForm` only draws |
|      | **First stop point**                                                                                                     |                                                                                                                        |
| PR-D | The server compares lots, Parts and exclusions. The forms send the base they already hold                                | Nothing                                                                                                                |
| PR-E | Review's lots: quick edit, the lot and Part editors, leaving a lot out, comparing matches. A lot with an edit stays open | `useFieldEdit`, `useInputReport`, the key that remounts Lots on every save, and holding a batch back there             |
|      | **Second stop point**                                                                                                    |                                                                                                                        |
| PR-F | The Map and Examine: places, readings, moves, same item, a file's lot                                                    | `useReplan`, `Replan`, `useRegionChoice`                                                                               |
| PR-G | A group's name, note and location                                                                                        | The frozen revision in `MediaTextEditor`, and the name's own state                                                     |
| PR-H | Processing: one editor for batch and group instructions. Answers and messages join the list                              | `InstructionField`'s own draft, the key that remounts Processing on a save, and holding a batch back there             |
| PR-I | Batch defaults, and the settings form if it gains from it                                                                | `useReportDirty`, the rest of `useDirtySources`, and the lint list                                                     |

Records goes first because the server already compares its values, so only the page changes. A tab stops holding a batch back only once every form on it has moved or joined.

## State, authority and failure behavior

[The life of an edit](#the-life-of-an-edit) has the state. The server stays the authority for what is saved, so a fault in the page's comparison causes a question or a refusal and not a silent overwrite. A fault in the store can still lose an edit, which is what the shared test is for. Losing access, a lost connection and the update notice stop saves as they do now, and edits wait.

## Verification strategy

**One test for the order of events.** It drives the store, the sender and two clients against a simulated server, from a seed. It knows no form, so it runs fast and covers them all.

- **Events:** typing, putting back, saving, Keep mine, Use the saved one, Discard, another client's save of the same or another value, a read that lands late or out of order, a refusal, a lost answer that did or didn't save, Try again, the subject going and coming back, the form closing and opening, an upload starting and failing.
- **Between calls:** the page reads, compares, sends, and may read and send again. Any event can land between two of those.
- **After every step:**
  1. Nothing saved was replaced unless this page had shown it.
  2. Nothing typed is gone unless it was saved or discarded.
  3. A value without an edit shows the newest read.
  4. The list of unsaved work is exactly what the model says.
  5. One key never carries two requests, and a save without an answer isn't followed by a different one.
- **When events stop:** every edit is saved, discarded or waiting for the operator. Nothing is stuck.

The simulated server calls the same `mayReplace`, and cites the server code for each other thing it does.

**One test for every definition**, in a table: reading what its change would save gives that value back, the same value written differently is the same, and a subject that is gone gives none.

**One PostgreSQL test for every definition** whose server side a PR changes: an old base is refused and nothing is written, a replay gives the first answer, and a change of another value passes.

**For each form**, one short test that it uses its definition and draws the notice. The sequence tests a form has now go when it moves, and only after the shared test is seen to produce each order they pin.

**One mounted page**, seeded, with a lot, a Part and the instructions, in PR-H. It checks what the store can't: remounts, the guard and the tabs together.

Core flows touched, all existing. Each PR reads the flow's named tests in `tooling/test-obligations/register.json`, and extends the one that covers its page.

| Flow                   | What changes                                      | In           |
| ---------------------- | ------------------------------------------------- | ------------ |
| `review-lots-records`  | How an edit is held, and a lot's base on the wire | PR-A to PR-E |
| `capture-edit-lots`    | The request                                       | PR-D, PR-E   |
| `review-map`           | The request, and how a pick is held               | PR-F         |
| `processing-examine`   | The request for a reading                         | PR-F         |
| `capture-create-batch` | Only if the settings form moves                   | PR-I         |

## Migration, rollout and recovery

No stored shape changes. A PR that changes a request raises the client level, so a tab from before is told to reload. Each PR can be reverted alone, newest first. The server's comparison can stay if the page's part is reverted, because the old forms send a base too from PR-D on.

## When to stop

Stopping leaves no form half moved. What has moved works, what hasn't works as it does now, and the lint list says which is which.

**After PR-C**, with Records moved, go on only if all of these hold:

- Records has less code than before, leaving out tests and counting the store.
- At most two of its forms needed something the store had to learn for them alone.
- No two review rounds in a row found a fault in the order of events. If they did, the rule is wrong and not the form.
- The tests take no longer than those they replaced.

**After PR-E**, ask the same of Review's lots, and whether operators met anything new.

If it fails at the first point, keep Records as it is then, and still do PR-D and the server half of PR-F and PR-G. That is the server-only option, and it ends the silent overwrites. The other issues stay open with their own fixes.

Stop at once if a moved form loses an operator's edit in real use and the cause is the store.

## Risks and open decisions

- **A fault in the store reaches every form.** That is the price of one place. Its test comes first, in PR-A, with three simple forms.
- **Two ways at once, for some time.** PR-C and PR-E each finish a page, so nobody has to guess which way a page uses.
- **More questions than before.** A value an agent changes often, such as a Part's whole choice, may ask often. The page compares the same values now, so it should ask as often as it does today. PR-D counts it with the agents' scripted run, and a choice that asks too often is split into smaller values.
- **A newer batch under open forms.** Code may count on the batch standing still while something is typed. Each PR that stops holding a batch back searches for it, and the mounted test covers it.
- **Values that can be written two ways.** 1 and 1.0 are one quantity. Its definition says so, and the server uses the same comparison.
- **A value that went away and came back.** Another tab saves 15, then 10 again. The edit made over 10 is accepted, because the operator saw 10. The trial chose the same.
- **The trial is still in review.** If its rule changes, this design follows it before PR-A.
- **The product choices** are in [the proposal](proposal.md#open-decisions-and-assumptions).
