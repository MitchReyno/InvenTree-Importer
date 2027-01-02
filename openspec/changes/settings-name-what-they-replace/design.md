# Design assessment

## Context and grounding

The page queues settings, instructions and logos in one `SaveQueue` per batch. Today each save is the whole form, and the only comparison is the batch revision. **Keep my edits** moves that revision on, so it is a permission to overwrite anything.

The fault is that the page's judgment of what is newest decides what is written. Here the page only says what each edit was made from, and the server decides under its lock. If the page is wrong, a save is refused. It can't overwrite.

## Goals and constraints

[The proposal](proposal.md) gives the scope, and [the spec](specs/capture-batch-settings/spec.md) the behaviour. In short:

- **Scope:** any order of edits, composing, put-backs, Keep, Discard, retries and logo uploads here, with saves from other clients between any two of the page's calls.
- **Non-goals:** choosing per setting, saving without the operator after a conflict, stock defaults' own choices, and other forms.
- **Blocking finding:** an order a real operator can reach in normal use that loses or wrongly saves something, or leaves a field stuck.

## Decisions and alternatives

### Four PRs, server first

The contract is strict, so the server and the page change their requests together. The page's own logic can follow.

1. **The server compares.** The contract, the server, and a small change to the page: each setting is sent with the value of the batch its save was going to replace anyway. Settings then save and conflict as they do today. Instructions are sent with the text they were typed over, so the server refuses old ones over newer ones. Keep still allows whatever the form holds once its read answers.
2. **The rule.** How a form's value stands against what is saved, and how long a permission lasts. Alone, because other forms need it first.
3. **The merge.** Pure functions that say what follows, what stays and what needs permission. Nothing calls them yet.
4. **The page uses it.** What the operator didn't change follows, and Keep permits one draft over one value. This closes #1676 and #1694.

No old shape is read at any point. Each is safe alone: the first can only refuse more than today, the next two change nothing an operator sees, and the last sends the same requests with fewer settings in them.

### The rule is in one place

`contracts/src/replaced-value.ts` holds the whole rule and knows nothing about settings: what a save may replace, how a form's value stands against what is saved, and what a permission still allows. The server and the page both call it. What a setting is stays with the settings.

### Compare values, not versions

Each changed setting is `{ base, value }`. The title, location and intent have no version for each setting, and adding them needs a migration. A value that went from A to B and back to A is the value the operator saw.

The server accepts a setting when the saved value equals `base` or `value`. Otherwise it refuses with `412 setting_changed` and the names. The 412 makes every existing client path treat it as a conflict.

**Changed and changed back.** From A to B and back to A, an edit typed over A is accepted. The operator saw A, and A is what it replaces. Somebody's B was already undone by somebody else, so nothing unseen is lost. The batch revision check still stops such a save first, and Keep then goes through without naming that setting.

**The same thing written differently.** Equal means the same stored value. Field order doesn't count. Spaces, letter case and the order of tags do.

- `base` is always what the server sent, so it matches what is stored exactly.
- The server stores text as it is sent, and the page takes the saved form of its own save.
- A note of only spaces and an empty one are both sent as null, and the contract refuses an empty text. Having no instructions is the empty string on both sides.
- No setting holds a number. IDs, dates and the order number are text, and the comparison refuses a number.
- If two clients write one thing differently, such as with an extra space, they have saved two values. The second is asked. That costs a press and never overwrites anything.

### What is one setting

**Each setting is compared, kept and sent exactly as the server compares it, never in parts.** That is the one rule for the whole form. The page's units are the server's own names, so a part of one can't be a unit. A unit test fails if the two lists differ.

| Setting                         | What it holds                                                                       | The server compares                               | The page compares, keeps and sends |
| ------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------- |
| `title`                         | Text                                                                                | The text                                          | The same                           |
| `default_location`              | The location choice, with its new record                                            | The choice, and the whole record beside it        | Both, as one                       |
| `supplier`                      | The choice and No supplier, with its new record                                     | The choice with No supplier, and the whole record | Both, as one                       |
| `order_number`, `purchase_date` | Auto, None or Manual with its text, each on its own                                 | The mode with its text                            | The same                           |
| `shared_tags`                   | The tags                                                                            | The whole list                                    | The same                           |
| `auto_tags`                     | The Auto switch                                                                     | The switch                                        | The same                           |
| `purchase_order`                | Which order, on or off, Receiving and Lots without a number, or null before a first | All of it, or null                                | The same                           |
| `batch_note`, `order_note`      | Text, or null, each on its own                                                      | The text or null                                  | The same                           |
| Custom instructions             | Text, saved by an edit of their own                                                 | The text (`operator-commands.service.ts`)         | The same                           |
| Each stock default              | One default, such as the tags, or a price with its currency                         | That whole default (`planStockDefaultsEdit`)      | The same, with its own choices     |

The server compares the settings in `settingsAfter`, and the page in `sameUnit`. Both compare a whole value with `sameSaved`.

New records travel beside them as `drafts: [{ draft_id, kind, base, value }]`. `base` is null for one the batch doesn't have, and `value` is null for one the settings no longer use. A save that starts or stops using a new record must name it, or it is refused, so no change to that record goes unseen.

**A choice and its new record are one setting.** They travel in two lists, but a save that changes either names both, each with its base. So the server compares the whole supplier, or the whole location, or refuses. Naming a half that didn't change writes nothing, because the server saves only what differs.

The server can't assume that every page names both. So it also refuses an edit to a record that the settings wouldn't use after the save. Otherwise the edit could be saved to a supplier nobody sees here, which a Part keeps, while another client's choice stays.

Shared code in `contracts` turns a snapshot into settings, lists what differs between two, and works out the settings after a save. The server then runs its existing code for a complete state, so validation, purchase order rules and retirement don't change.

`InstructionEdit` gains `base`, the text it was typed over, or an empty string. A difference is refused with `412 instructions_changed`.

The whole-batch revision check stays. It keeps today's promise that a conflict waits for the operator.

### The page holds what each setting was taken from

The form keeps two copies of the settings: `base` and `values`. What is unsaved is the difference between them, for settings and instructions alike. Every event that changes either goes through one three-way merge, setting by setting:

1. Not edited here: take the saved value, and move `base` with it.
2. Edited here, and the saved value is still `base`: keep the edit.
3. Both hold the same value: move `base`.
4. Both changed it: a conflict. Nothing moves without permission. With it, `base` moves to the saved value and the edit stays.

**A supplier is one value: the choice, No supplier, and everything in the new record it names.** A location is the same. Nothing inside it is merged. If both clients changed any of it and the results differ, it is a conflict, and Keep takes the operator's whole version over exactly what it read. So the question names every detail that would be replaced. Main's Keep already saves the whole supplier, without saying so.

What two people do to one new supplier, one new location or the purchase order at once is the one place where Keep can put back a detail that the operator didn't change. That is a known limit ([#2002](https://github.com/MitchReyno/InvenTree-Importer/issues/2002)), and the question says so first.

**What was seen of a new record moves with what is shown of it.** The form holds each record twice, in `values` and in `base`. When the two come apart, an old detail looks like an edit, or another client's looks seen. So:

- A record that neither the form nor its `base` chooses is shown and compared as last read. A Part's record is then first seen as it is when it is picked.
- A permission keeps the earlier `base` of two records at most: the one the operator first had, and the one they chose. When it ends, only those go back. Another client's record isn't among them.
- A confirmed save settles the whole supplier it sent. Dropping a record says nothing of what it holds by then, so that one's `base` stays as it was.
- A logo doesn't join a record that has gone back to what is saved, because it was chosen over what that was before.
- One that this page's own save retired has no `base` any more. Picked again, it is sent whole.
- Putting a setting back moves that setting and the records it named, and nothing else. Another setting's save can be on its way, and its answer would then make old text look like an edit.

So the form differs from `base` only where the operator changed it, except for a draft that Keep allowed. The random orders check that after every step.

`settingsEdit` compares every record it is given. So the page gives it only the records its settings use.

**The purchase order is one value too.** If both clients changed any of its choices and the results differ, it is a conflict, and Keep takes the operator's whole order. The question names each choice that would be replaced. It is part of the same limit, because main's Keep saves the whole order as well.

### Keep my edits

1. Take a copy of the form. Keep isn't available while a logo is on its way, [for the reasons below](#an-upload-and-keep-never-overlap).
2. Read the review when the instructions were edited, then the batch.
3. Work out [the question](#the-question-names-what-keep-would-replace) again from what was read. If it isn't the one shown at the press, stop there. The page now shows the new one, and Keep can be pressed again.
4. Merge. If a conflict's draft is not exactly the copy's, a logo was chosen since, or text is being composed, stop there too.
5. Otherwise move each conflict's `base`, and remember its draft and its earlier `base`.
6. Send at the revision read.

A remembered permission ends at the next edit that changes the draft, once nothing is left unsaved, or when a later value is saved. Another setting's save doesn't end it. If the draft went back to its earlier `base`, the field shows the saved value. Otherwise `base` goes back, so the server refuses it and the operator is asked again.

### The queue no longer holds saved values

A lane's payload is what it would change, or null. `saved`, `adoptSaved`, `savedValue` and `resend` go, because the form is the one owner of what is saved. The base travels inside the payload, so an exact retry carries the same one.

A conflict with nothing left unsaved ends, because there is nothing to choose.

### The question names what Keep would replace

A conflict over a setting with several details is hard to judge from "settings changed elsewhere", because the form shows only the operator's, and Keep takes all of it. So the page merges the newest batch without permission. When the supplier, the location or the purchase order is among the conflicts, it says above the same two buttons what would be replaced: the choice, No supplier, each detail of the new record that differs, a logo included, and each of the order's choices that differs. The batch page holds its batch while settings are unsaved, so a refusal makes the panel read the newer one itself. Until that read answers, the question names what the batch already shows would be replaced. If it shows nothing, the question says that it can't tell yet. The form keeps what was typed until a button is pressed. Other settings keep today's message.

## State, authority and failure behavior

Nothing new is persisted. On the page:

| Field                     | Meaning                                                       | Set by                                                                                          | Cleared by                                                                                                                                     | Read by                                | Invariant                                                                                                |
| ------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `values`                  | What the form shows                                           | The operator, and a merge for settings they didn't edit                                         | Discard, following a newer batch                                                                                                               | Every field, the payloads              | An edit here is never replaced without the operator                                                      |
| `base`                    | The saved value each setting was taken from                   | A merge, this page's own save for what it sent, a permission ending, and putting a setting back | Never; always complete                                                                                                                         | Payloads, the merge, Discard           | Moves only with the shown value, by this page's own save, or by permission, and goes back when that ends |
| `kept`                    | For each permitted conflict, its draft and its earlier `base` | Keep                                                                                            | Its draft changing or going back, nothing of it left unsaved, a later value saved, its own save confirmed, putting it back, Discard, following | Each edit and merge                    | Permits one draft over one value                                                                         |
| Lane `logo`               | A chosen logo that hasn't joined its supplier                 | Choosing one                                                                                    | Joining, a refusal, dropping it, Discard                                                                                                       | Keep, following, the supplier's fields | While set, Keep isn't available and nothing newer is followed                                            |
| `keeping`                 | Keep's reads are under way                                    | The press                                                                                       | The reads ending                                                                                                                               | The Keep button                        | One press at a time                                                                                      |
| Lane `draft`              | The exact request to send, or none                            | An edit, or a merge                                                                             | Its confirmation, Discard                                                                                                                      | The queue                              | Base and value were paired when it was built                                                             |
| Lane `ready`, `timer`     | Whether the idle wait has passed                              | An edit, leaving a field, Keep                                                                  | The next edit                                                                                                                                  | The queue                              | A merge doesn't change it                                                                                |
| The logo's media revision | What one upload is checked against, by its key                | The upload's first send                                                                         | The form closing, and an upload refused for it                                                                                                 | A retry of that upload                 | A retry repeats the same request                                                                         |
| `conflict`                | A settings or instructions save was refused for a newer value | That refusal                                                                                    | Keep, Discard, following, or nothing of either lane left unsaved                                                                               | The banner, Keep and what may be sent  | An unconfirmed or held logo is offered first and doesn't clear it. Dropping the logo returns to it       |
| `inflight`, `uncertain`   | A request sent, or sent without an answer                     | Sending, a lost reply                                                                           | Its answer                                                                                                                                     | Retry                                  | Resent byte for byte                                                                                     |
| `revision`                | The batch revision the next save expects                      | A confirmed save, Keep, following                                                               | Never                                                                                                                                          | The queue, and following               | Never lower than the last confirmed save                                                                 |

### Event orders

| Order                                                                             | Outcome                                                                                                       |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| The batch is read before or after its review                                      | Instructions follow only a review at the page's revision or later                                             |
| An edit is put back, no conflict                                                  | Nothing to send; the form follows the newest batch                                                            |
| An edit is put back while its save is on its way                                  | The confirmed value becomes `base`, and the put-back value is sent as a new edit                              |
| The same, for a kept edit                                                         | The field shows the value Keep replaced, and that is sent                                                     |
| A kept edit is changed before its save is answered                                | Permission ends. Confirmed: the change is sent over the page's own save. Refused: asked again, by name        |
| A put-back or an edit during either of Keep's reads                               | Put back: it follows. Edited: the conflict stays                                                              |
| A logo chosen during either of Keep's reads                                       | The conflict stays, and Keep waits for the logo                                                               |
| The batch that refused the save can't be read                                     | The question says that it can't tell yet. Keep reads it, and shows the whole question before it sends         |
| Keep's read finds something that the question didn't name                         | Nothing is sent, and the page names it and asks again                                                         |
| Another save between Keep's reads, or after them                                  | Refused, by the revision or by the value                                                                      |
| Composing when Keep's reads answer                                                | The conflict stays                                                                                            |
| Composing when a newer batch or review arrives                                    | Nothing follows until composing ends                                                                          |
| The page's own save confirmed while composing                                     | Only sent settings move, and the text stays                                                                   |
| A settings reply lost, then others save, then Retry                               | The same request gives its first answer; a waiting edit is then refused                                       |
| The same, for instructions                                                        | Nothing is saved again. The answer is the review as it is by then, and only this page's own text moves `base` |
| Keep pressed again after its save was refused                                     | The edits only made here are still edits, and are sent again                                                  |
| A logo upload confirmed while composing instructions                              | Both are sent once composing ends                                                                             |
| Both clients first turn on a purchase order                                       | A conflict if any of its choices differ. Keep saves the operator's whole order                                |
| Another of the order's choices is saved after Keep                                | Refused, and the whole order is asked about again                                                             |
| A photo added elsewhere before a logo upload                                      | The upload reads the media revision first. One added between the two refuses it, and it sends itself again    |
| Retry finds the request was never saved                                           | It is saved, or refused as a conflict                                                                         |
| A save refused for another reason                                                 | The edit stays; the next change is a new payload                                                              |
| Connection or access lost                                                         | Edits wait, and are compared when they are sent                                                               |
| A logo upload against a record renamed elsewhere                                  | The logo joins the operator's record. Its save is refused, and Keep leaves the operator's name and logo       |
| A logo upload confirmed while its record's save is waiting                        | It joins the record and is sent with it                                                                       |
| The same, once the record's save was sent                                         | It joins the record and is sent in the next save                                                              |
| A new supplier dropped here and edited elsewhere                                  | Refused; Keep allows it                                                                                       |
| The same, replaced by one that a Part names                                       | Refused; Keep allows it                                                                                       |
| A kept choice of another supplier is undone, before or after its save is answered | The first supplier is compared with what was seen of it, and the operator is asked again                      |
| Another setting is saved while a logo waits                                       | The supplier and its logo are untouched                                                                       |
| A logo chosen after Keep, before the kept save is sent                            | The kept save goes as it is. If the logo joins first, permission ends and the operator is asked again         |
| An upload is refused, or dropped                                                  | The supplier is as it was, and Keep is available again                                                        |
| An upload hangs, or its answer is lost, during a conflict                         | Unconfirmed after the time limit. Retry or dropping it frees Keep                                             |
| The supplier is replaced while its logo uploads                                   | The logo joins the record it was chosen for, which no save sends                                              |
| The same, with the other choice saved before the upload ends                      | The first supplier is as saved by then, so the logo doesn't join it, and the operator chooses it again        |
| A new supplier edited here and dropped elsewhere                                  | A conflict; Keep brings it back with the edit                                                                 |
| One new supplier edited by both clients, in the same field or not                 | A conflict that names each detail. Keep saves the operator's whole supplier                                   |
| A Part's new supplier picked after another client edited it                       | It is shown, and seen, as it was last read. An edit after that is asked about                                 |
| A new supplier edited here, which a Part keeps, and another one chosen elsewhere  | Refused. The page names both suppliers, and Keep allows the operator's                                        |
| The same after Keep, edited again before that save is answered                    | Permission ends, and it is refused and asked again in the same way                                            |
| A new supplier picked while a save that retires it is on its way                  | Its `base` goes with it, so it is sent whole and nothing is asked                                             |
| A Part's new supplier chosen here and edited elsewhere                            | Compared through the record it names                                                                          |
| A purchase order made since                                                       | Its settings go back to what is saved, base included. No other setting moves                                  |
| A purchase order that can't be turned off                                         | It is on again, with any choice made on it since still an edit                                                |
| Discard                                                                           | `values` go back to `base`, then follow                                                                       |

### Tried on paper

- **Typing back through an old value.** Deleting letters can pass through the old value of a kept title, and the field then shows the newer one. That is the same as an unkept edit going back to the saved value, so it stays.
- **Moving `base` whenever a newer batch arrives.** That is the fault in #1676. `base` moves only by the rules above.
- **Remembering only the kept draft.** Then a put-back value would be sent over the newer one. So the earlier `base` is kept too.
- **A Part's new record never used by the settings.** Naming every unused record would make each form unsaved for ever. Only records the settings stop using are named.
- **Merging two clients' edits to one new supplier field by field.** Rounds 4, 5 and 6 each found another order where a field's `base` no longer said what was seen. With one value there is no part to lose track of.
- **The order's three choices as settings of their own.** The server compares them as one, so a page that compared them apart needed a special case for the first order, and still missed one of them. Comparing them apart on the server too would work, but a first order has no value to compare each with.
- **Only sending the choice with every edit to its record.** The server would then trust each page to do it. Its own rule can't be forgotten, so both are there.
- **A logo inside a permission.** Three review rounds each found another order in which a waiting logo went over another client's. See [the upload](#an-upload-and-keep-never-overlap).
- **Another client's logo while one uploads.** The upload replaces nothing. The logo is compared when its supplier is saved, as any edit is.
- **Asking again only for another value, not another sentence.** Another logo of theirs reads the same in the question, so it isn't asked about twice. Asking with the same words would look as if the press did nothing.
- **The server tidies a value.** A confirmed setting takes the saved form of what was sent, so it isn't sent again.

### An upload and Keep never overlap

\#1925 makes an upload use the media revision and leave the batch's as it was. So an upload can't conflict with a settings save. It only adds an image to the batch. The logo reaches the supplier afterwards, as an edit that is saved and compared like any other.

Keep is the one thing that can't be open at the same time. A permission covers one exact draft, and a logo on its way would change that draft without the operator touching it. So while a logo is waiting, being sent or unconfirmed:

- **Keep my edits** isn't available. The button keeps its focus and place, and its description and a visible line say that it waits for the logo.
- Nothing newer is followed, because the logo is unsaved.
- The upload is sent during a conflict too. Otherwise each would wait for the other.

**A stuck upload can't block Keep for good.** Each request has the client's 45 second limit (`contracts/generated/operations.ts`), and an upload makes two: the read of the media revision, then the upload. One that runs out is unconfirmed, as a lost answer is. The operator then chooses:

- **Retry** sends the same request again with the same key. If the first did arrive, the server gives its first answer (`upload` in `media.service.ts`), so nothing is added twice.
- **Don't use this logo** drops it. It is offered while the logo waits or is unconfirmed, beside the message about it, because the supplier's own fields can be hidden by then. Keep and every waiting save are free again, and no other edit changes.

**An upload refused because other photos were added** sends itself again with the media revision read anew, at most three times. A refused upload saved nothing, and an upload replaces nothing, so there is no choice to ask for. After that the logo counts as refused, and the operator chooses it again.

**The order for a new supplier.** The supplier and its logo don't wait for each other. An upload needs the batch and not the supplier, so a supplier can be saved first without its logo, and the logo follows in a save of its own. If the upload fails, the supplier stays as it is, without the new logo.

**A page closed or reloaded during an upload.** The browser asks first, as for any unsaved edit. The image may be in the batch's photos by then, used by nothing. The form opens again on what is saved, so its next save is right.

**Access lost during a conflict.** A logo held back for access is offered **Try again** before the conflict's choices. Otherwise Keep would wait for a logo that waits for the operator.

Here a second logo, chosen while the first upload is unconfirmed, also survives the first being refused ([#1929](https://github.com/MitchReyno/InvenTree-Importer/issues/1929)).

## Verification strategy

- **Contracts:** unit tests of the comparison for each setting, each against every other, and contract tests of both edits.
- **Server:** PostgreSQL tests that a stale setting, record or instruction is refused and nothing is written, and that unrelated settings stay.
- **Page:** regressions for both issues, unit tests of the merge, and a seeded sequence test with two clients and events between the page's own calls.

Core flows touched: `capture-create-batch` (changing a batch's settings). Evidence: `capture-settings.integration.test.ts` on the server and `batch-settings-journey.functional.test.ts` over HTTP, both moved to the new edit.

## Migration, rollout and recovery

No migration and no stored shape changes. A new client level makes the server refuse a tab from before. Retained receipts hold answers, not requests, so they still read.

## Risks and open decisions

- Processing and the evidence groups have no Keep. Instructions refused there stay as typed, and the operator discards them to see the saved text, as they do today after a conflict.
- Keep can need another press when others save at the same moment, or when the batch couldn't be read before. Nothing is lost.
- When two people edit one new supplier, one new location or the purchase order at once, Keep saves one whole version. The question says what it replaces. Saving both would need a choice for each field, which is out of scope ([#2002](https://github.com/MitchReyno/InvenTree-Importer/issues/2002)).
- A client that saves a new record which neither its settings nor the save uses is refused. Only two test fixtures did that, and both now choose the supplier they add.
- Keep waits for a logo on its way, for as long as the upload's own time limit or until the operator drops it.
- A form closed during an upload, or a logo dropped after it did arrive, can leave an unused image in the batch's photos. The operator can remove it there.
