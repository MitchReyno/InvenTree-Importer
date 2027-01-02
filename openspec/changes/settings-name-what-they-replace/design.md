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

### One PR

The contract is strict, so the server and the page must change together for either to work. Two PRs would need the server to read both shapes, which AGENTS.md rules out. The contract and server are one commit and the page another.

### Compare values, not versions

Each changed setting is `{ base, value }`. The title, location and intent have no version for each setting, and adding them needs a migration. A value that went from A to B and back to A is the value the operator saw.

The server accepts a setting when the saved value equals `base` or `value`. Otherwise it refuses with `412 setting_changed` and the names. The 412 makes every existing client path treat it as a conflict.

### What is one setting

| Setting on the wire             | Value                                                       |
| ------------------------------- | ----------------------------------------------------------- |
| `title`                         | Text                                                        |
| `default_location`              | The location choice                                         |
| `supplier`                      | The choice and No supplier, as one pair                     |
| `order_number`, `purchase_date` | Auto, None or Manual                                        |
| `shared_tags`, `auto_tags`      | The tags, and the Auto switch                               |
| `purchase_order`                | The order's settings, or null before it was first turned on |
| `batch_note`, `order_note`      | Text, or null                                               |

New records travel beside them as `drafts: [{ draft_id, kind, base, value }]`. `base` is null for one the batch doesn't have, and `value` is null for one the settings no longer use. A save that stops using a new record must name it, or it is refused, so no change to that record is retired unseen.

Shared code in `contracts` turns a snapshot into settings, lists what differs between two, and works out the settings after a save. The server then runs its existing code for a complete state, so validation, purchase order rules and retirement don't change.

`InstructionEdit` gains `base`, the text it was typed over, or an empty string. A difference is refused with `412 instructions_changed`.

The whole-batch revision check stays. It keeps today's promise that a conflict waits for the operator.

### The page holds what each setting was taken from

The form keeps two copies of the settings: `base` and `values`. What is unsaved is the difference between them, for settings and instructions alike. Every event that changes either goes through one three-way merge, setting by setting:

1. Not edited here: take the saved value, and move `base` with it.
2. Edited here, and the saved value is still `base`: keep the edit.
3. Both hold the same value: move `base`.
4. Both changed it: a conflict. Nothing moves without permission. With it, `base` moves to the saved value and the edit stays.

The supplier and its new record are one setting here, and so are the location and its new record. Two edits to one new record merge field by field while both sides give it the same name. Otherwise it is a different company or place, and the operator's record stays whole. A logo waiting to upload counts as an edit to its record.

The purchase order is three settings here: which order and whether it is on, Receiving, and Lots without a number. They are sent as one.

### Keep my edits

1. Take a copy of the form, and of the logo waiting to upload.
2. Read the review when the instructions were edited, then the batch.
3. Merge. If a conflict's draft is not exactly the copy's, a logo was chosen since for a supplier in conflict, or text is being composed, stop there. The banner stays and Keep can be pressed again.
4. Otherwise move each conflict's `base`, and remember its draft and its earlier `base`.
5. Send at the revision read.

A remembered permission ends at the next edit that changes the draft. If the draft went back to its earlier `base`, the field shows the saved value. Otherwise `base` goes back, so the server refuses it and the operator is asked again.

### The queue no longer holds saved values

A lane's payload is what it would change, or null. `saved`, `adoptSaved`, `savedValue` and `resend` go, because the form is the one owner of what is saved. The base travels inside the payload, so an exact retry carries the same one.

A conflict with nothing left unsaved ends, because there is nothing to choose.

## State, authority and failure behavior

Nothing new is persisted. On the page:

| Field                   | Meaning                                                   | Set by                                                  | Cleared by                                                                                                      | Read by                      | Invariant                                                                  |
| ----------------------- | --------------------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------- |
| `values`                | What the form shows                                       | The operator, and a merge for settings they didn't edit | Discard, following a newer batch                                                                                | Every field, the payloads    | An edit here is never replaced without the operator                        |
| `base`                  | The saved value each setting was taken from               | A merge, and a save of this page for what it sent       | Never; always complete                                                                                          | Payloads, the merge, Discard | Moves only with the shown value, by this page's own save, or by permission |
| `kept`                  | For each permitted conflict, its draft and earlier `base` | Keep                                                    | Its draft changing or going back, its save being confirmed, Discard, following, a merge that leaves it unedited | Each edit                    | Permits one draft over one value                                           |
| `keeping`               | Keep's reads are under way                                | The press                                               | The reads ending                                                                                                | The Keep button              | One press at a time                                                        |
| Lane `draft`            | The exact request to send, or none                        | An edit, or a merge                                     | Its confirmation, Discard                                                                                       | The queue                    | Base and value were paired when it was built                               |
| Lane `ready`, `timer`   | Whether the idle wait has passed                          | An edit, leaving a field, Keep                          | The next edit                                                                                                   | The queue                    | A merge doesn't change it                                                  |
| `inflight`, `uncertain` | A request sent, or sent without an answer                 | Sending, a lost reply                                   | Its answer                                                                                                      | Retry                        | Resent byte for byte                                                       |
| `revision`              | The batch revision the next save expects                  | A confirmed save, Keep, following                       | Never                                                                                                           | The queue, and following     | Never lower than the last confirmed save                                   |

### Event orders

| Order                                                      | Outcome                                                                                       |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| The batch is read before or after its review               | Instructions follow only a review at the page's revision or later                             |
| An edit is put back, no conflict                           | Nothing to send; the form follows the newest batch                                            |
| An edit is put back while its save is on its way           | The confirmed value becomes `base`, and the put-back value is sent as a new edit              |
| The same, for a kept edit                                  | The field shows the value Keep replaced, and that is sent                                     |
| A kept edit is changed before its save is answered         | Permission ends. Confirmed: the change is sent over the page's own save. Refused: asked again |
| A put-back or an edit during either of Keep's reads        | Put back: it follows. Edited: the conflict stays                                              |
| A logo chosen during either of Keep's reads                | The supplier's conflict stays, because the press didn't cover that logo                       |
| Another save between Keep's reads, or after them           | Refused, by the revision or by the value                                                      |
| Composing when Keep's reads answer                         | The conflict stays                                                                            |
| Composing when a newer batch or review arrives             | Nothing follows until composing ends                                                          |
| The page's own save confirmed while composing              | Only sent settings move, and the text stays                                                   |
| A reply lost, then others save, then Retry                 | The same request gives its first answer; a waiting edit is then refused                       |
| Retry finds the request was never saved                    | It is saved, or refused as a conflict                                                         |
| A save refused for another reason                          | The edit stays; the next change is a new payload                                              |
| Connection or access lost                                  | Edits wait, and are compared when they are sent                                               |
| A logo upload against a record renamed elsewhere           | Keep leaves the operator's name, and the logo joins it                                        |
| A logo upload confirmed while its record's save is waiting | It joins the record, and a permission covers the record with its logo                         |
| A new supplier dropped here and edited elsewhere           | Refused; Keep allows it                                                                       |
| A new supplier edited here and dropped elsewhere           | A conflict; Keep brings it back with the edit                                                 |
| A Part's new supplier chosen here and edited elsewhere     | Compared through the record it names                                                          |
| A purchase order made since                                | Its settings go back to what is saved, base included                                          |
| Discard                                                    | `values` go back to `base`, then follow                                                       |

### Tried on paper

- **Typing back through an old value.** Deleting letters can pass through the old value of a kept title, and the field then shows the newer one. That is the same as an unkept edit going back to the saved value, so it stays.
- **Moving `base` whenever a newer batch arrives.** That is the fault in #1676. `base` moves only by the rules above.
- **Remembering only the kept draft.** Then a put-back value would be sent over the newer one. So the earlier `base` is kept too.
- **A Part's new record never used by the settings.** Naming every unused record would make each form unsaved for ever. Only records the settings stop using are named.
- **A failed upload after Keep.** If only the logo was in conflict, the other client's logo stays until the new one joins.
- **The server tidies a value.** A confirmed setting takes the saved form of what was sent, so it isn't sent again.

## Verification strategy

- **Contracts:** unit tests of the comparison for each setting, each against every other, and contract tests of both edits.
- **Server:** PostgreSQL tests that a stale setting, record or instruction is refused and nothing is written, and that unrelated settings stay.
- **Page:** regressions for both issues, unit tests of the merge, and a seeded sequence test with two clients and events between the page's own calls.

Core flows touched: `capture-create-batch` (changing a batch's settings). Evidence: `capture-settings.integration.test.ts` on the server and `batch-settings-journey.functional.test.ts` over HTTP, both moved to the new edit.

## Migration, rollout and recovery

No migration and no stored shape changes. A new client level makes the server refuse a tab from before. Retained receipts hold answers, not requests, so they still read.

## Risks and open decisions

- Processing and the evidence groups have no Keep. Instructions refused there stay as typed, and the operator discards them to see the saved text, as they do today after a conflict.
- Keep can need another press when others save at the same moment. Nothing is lost.
