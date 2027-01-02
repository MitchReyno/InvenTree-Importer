# Claims on lots, Parts, drafts and files

**Purpose** — Decide whether a round may make something an earlier round was approved for, and keep it from being made twice.

**Include** — What a claim is, when it is released, what guards a released one, and how a later round counts what an earlier one changed.

**Exclude** — Use [effect rules](effects.md#a-refused-write-and-a-create-with-no-retained-record) for how a step settles, and the [executor architecture](ARCHITECTURE.md) for locks and reservation.

## What a claim is

Approval reserves one claim for each lot (`executor_operation`), new Part (`executor_part_identity`), record made from a draft (`executor_record_identity`), purchase order (the same table, by its `draft_id`) and file sent to a Part (`executor_part_transfer`). Together, the claims on one key form a chain. The first has no `replaces_run_id`, and each other one names the run it follows. The database keeps one first claim per key and one follower per claim, so two approvals racing for a key can't both have it.

`claims.service.ts` is the only code that says which claim is live. When adding a reader, ask it rather than reading a claim table. A reader that goes on to write must hold the source's guard.

## When a claim is released

Only the last claim of a chain can be live. It is released once both hold:

- **Its step was never made** (`neverMade` in `effects/state-rules.ts`): InvenTree refused it, the operator said nothing was made, a lost receipt was found to have made nothing, or it was never sent and never will be. An order that stopped as `order_differs` or `order_not_unique` counts too: InvenTree has it, and a later round uses it once it is put right. This is final.
- **Its run is over.** The run no longer holds the source, and knows what became of every step.

Nothing about a release is stored. What was made, kept or deleted since stays claimed, and so does a step that waits to be resumed. The operator resumes that one in its own round. Runs from before effects plans keep every claim.

Review shows a claimed record as gone once any run of the source, or the pass that attaches a run's provenance files, found it deleted, unless a later one has read it again (`lastFoundDeleted`). Only a request for that record by its PK counts, and a barcode or list that names it doesn't. InvenTree deletes an item, a manufacturer part or a supplier part with its Part, so each counts as gone once the Part it was last seen on is, unless it was seen after that. Everything a round's own page says of a deleted record comes from the same looks: its Parts, its rows and where its stock is. That is only shown: no run settles a step, or releases a claim, by another's journal.

## What guards a released claim

A refusal and a step never sent are certain. The operator's word isn't, because the record can be there or land later. Nor is a lost receipt that made nothing. Each guard counts every earlier round that ended either way (`saidNotMade`).

| Released            | Guard                                                                                                                                                                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New Part or record  | InvenTree refuses a second one with the same name. Preparation refuses with `claim_name_changed` while the name, parent or pair differs from what was sent (`effects/claimed-names.ts`)                                 |
| Stock               | InvenTree accepts a second identical item, so `effects/earlier-stock.service.ts` looks for the earlier one just before the create. One found settles the line as `earlier_stock_found`. A look that fails sends nothing |
| Purchase order      | Its tag is looked for before the create. An order found is used, and nothing is sent ([keys](purchase-orders.md#the-apps-own-keys))                                                                                     |
| Order line          | It has no claim of its own. Its reference is looked for before the create, in the same way                                                                                                                              |
| Receipt             | The scan for the lot's barcode before any stock is sent. One found settles the lot as `attribution_key_taken`                                                                                                           |
| Split or merged lot | Refused with `lot_said_not_made`, since the new lots would lose the link to what was sent                                                                                                                               |
| File                | None on a Part, which can get a second copy, stored under a name with a suffix, which `attachmentDifferences` allows. A manufacturer part's files are read first ([datasheets](datasheets.md#the-re-read))              |

Four gaps stay open:

- An item that lands between the look and the create is added twice.
- So is one that landed and that someone has since moved, used some of or given another batch code. The look compares every field that was sent, so it no longer matches.
- So is a Part or record that someone has renamed or given an IPN in InvenTree, because its name no longer matches.
- The look stops at 1,000 items created since the first send, and then sends nothing.

## What an earlier round changed on an existing Part

Changes, fills and added company parts have no claim. `review/earlier-rounds.service.ts` compares what the lot's earlier rounds made with what InvenTree has now:

- One that is still there counts as done and is left out of the plan.
- One undone since stops preparation with `made_change_undone`, until the operator confirms it after that round sent it. Every plan reads the Part for this, not only one that changes an existing Part.
- A value whose parameter is gone or empty can't be confirmed again. It stops with `existing_value_gone` until it is cleared.
- A value someone has set to something else is confirmed over like any other.
- A manufacturer part's datasheet isn't confirmed by itself, so nothing can say it is wanted again. One an earlier round attached isn't sent again, even if InvenTree no longer has it, and blocks nothing.

## What the pages are told

A page must reach the same conclusion as preparation and approval for every step kind. `review/prepare-selection.service.released-kinds.integration.test.ts` checks that from one table, where a new kind doesn't compile until it has a row.

`review/round-outcomes.service.ts` gives each step of a run `may_prepare_again` or `prepared_again`, each lot its last round, and each change of an existing Part what the last round to plan it did. A round has only its number when the reader may not open its run.

A later round takes a step up only if it was approved to write the same thing to the same place. If it never made it, it must also have planned the same operation key, or the same version of a file for the same Part of the batch, for a lot the step was planned for (`takesUp`), since nobody may answer for the step there. Operation keys don't say that: a changed parameter's key leaves out its value. `review/same-change.ts` gives the answer for each kind, and with it which lots want a step. An order's steps and made-up supplier parts go by operation key and by every lot they could be for (`review/order-step.ts`). A new Part's step is also the one that would do it on the made Part, for a lot that uses it as an existing one. A lot's stock file is taken up for each lot split or merged from it that a later round sends the file for, and asks for the rest (`lotsSentFile`). `wanted_by` lists those that still do (`review/wanted-by.service.ts`) or, once Added offers it again, only those it is offered for. Added names no others. It also offers nothing once the plan of a later round of this round's lots has the same operation key, or the same file for the same Part of the batch (`plansSameStep`). That is caution, and proves nothing about what InvenTree has by now: a round may still send the step, and one place can have two keys. Preparation also reads Match's answer and InvenTree's manufacturer parts, so an offer can be wrong where those changed ([#1874](https://github.com/MitchReyno/InvenTree-Importer/issues/1874)).

A step nobody has anything left to do about also gets `needs_nobody` (`review/nothing-left.service.ts`), such as one whose choice was cleared. A claim alone can't say that. A step on something its own round made asks although a later round has its lot, because no round can send it. `roundNeed` in the contracts turns the steps into what the round needs of the operator, and every page reads that.

A step no round can send, or only one of an excluded lot, also gets `goes_on`, the record in InvenTree it goes on, whichever round of these lots made that, and whether any round of the source last found that deleted (`review/step-record.service.ts`). For an order's step that is only the order its own round made or added to ([#1951](https://github.com/MitchReyno/InvenTree-Importer/issues/1951)). Added takes what it says to do by hand, and each link in the step's row, from that alone. It is left out while the record's number isn't known.

The operator can say that a step was done in InvenTree, or needs nothing, once only excluded lots could still send it (`hand_answers`, kept in `manual_hand_record`). `review/hand-answers.ts` says when they can, and when what they said still counts (`hand_record`). `roundNeed` then leaves that step out. A step whose record isn't known can only need nothing, and not while a lot that wants it can still go into a round. It is only their word: no claim, later round, preparation or recovery reads it.

The seeded test `review/prepare-selection.service.released-sequence.integration.test.ts` checks these rules with a second window approving, lots excluded and steps answered by hand, while a round settles. Extend its events when a new kind of claim or guard is added.
