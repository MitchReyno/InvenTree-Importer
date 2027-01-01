# Design assessment

## Context and grounding

Read [proposal.md](proposal.md) first. The executor sends one journalled request at a time, never repeats a create it can't prove absent, and derives every step from an approved plan ([effect rules](../../../../intake-server/src/execution/effects.md)). This change adds new steps to that plan and one new way of creating stock. It is complex: it touches eight capabilities and external writes, but no new process, store or dependency.

InvenTree facts below were read from its source at tag 1.7.8, then recorded from the local server on 2026-12-29 ([notes](notes.md#what-178-does)). The notes list those read from the source only.

## Goals and constraints

- One purchase is one order, however many rounds fill it.
- After any lost reply the app can tell what happened, or asks the operator. It never makes a second order, line or stock item by itself.
- The operator sees every order write before approving it.
- A plan with no order keeps its exact bytes and behaviour.

## Decisions and alternatives

### D1. Extend plan version 5

An order goes in an optional `purchaseOrder` field of `bench-effects-plan/5`. It holds its own manifest digest, as the plan's `manifestDigest` covers what `/5` did before. Each capability admits every kind of effect, an order included. The order's manifest also states how a received lot's stock is attributed, by the receive's reply or a scan, and that its tags and note follow the receive. For those lots it replaces the sealed manifest's `stockAttribution`, `stockTags` and `stockNotes`.

- **Rejected: a sixth version.** A designated server stays on the version it was designated with. Moving it means wiping its namespace and designating again, which would lose the history of real batches.
- **Trade-off.** An older build refuses a plan with an order, since its decoder refuses an unknown field. A deployment runs one build, so this matters only after a rollback, when such a round must wait for the newer build.

### D2. The order's identity

Turning the setting on gives the order a `draft_id`, made by the client as other drafts' are. `executor_record_identity` claims it for the source, so a later round uses the order an earlier one made.

InvenTree gives the number. The app sends none, because the next number can't be reserved. To find its own order again it sends a tag, `bench-order-` and 24 hex characters of a digest of the source and `draft_id`, and looks it up with `GET /api/order/po/?tag_name=`. Preparation and the create both look first. So an order whose create was answered as not made, but which landed late, is used and not made again. The tag is looked up only while the order's ID isn't known. More than one order with it stops the round as `order_not_unique`, which tells the operator to remove the tag from the copy. An order found by its tag is compared with the plan first: another supplier, number or date stops it as `order_differs`.

- **Rejected: our own `reference`.** It must match the server's pattern, and a large number would distort InvenTree's next one.
- **Rejected: finding it by `supplier_reference`.** It isn't unique, and someone else's order can have the same one.
- **Trade-off.** Each order adds one tag to InvenTree's list.

Someone who duplicates the order on InvenTree's page copies its tag and number too, because the page fills them into the form. That matters only while the order's ID isn't known, and stops as `order_not_unique`.

### D3. What the order holds

| InvenTree field      | From                                                                    |
| -------------------- | ----------------------------------------------------------------------- |
| `supplier`           | The batch's supplier, or the company this source made from its draft    |
| `supplier_reference` | The order number. None or Auto sends nothing                            |
| `creation_date`      | The purchase date. None or Auto sends nothing, and InvenTree uses today |
| `description`        | `Bench Intake: ` and the batch's title, cut to 250 characters           |
| `order_currency`     | The batch's default currency, if set                                    |
| `tags`               | The tag of D2                                                           |

Order notes become one note on the order, as a stock item's do, because 1.7 has no `notes` field on an order. InvenTree fixes `creation_date` once the order exists, so preparation says when an order will be dated the day it is made. Text is planned as InvenTree stores it, by the rule catalogue records follow (`storedText`). InvenTree refuses text it reads as HTML, such as a tag or `&amp;` (`readsAsHtml`). A title like that is left out, and the description is then `Bench Intake`. A number like that stops with `order_number_unusable`.

After the order is made, its supplier, number and date can no longer be changed in the app. Capture shows them as text with a link to the order. A number kept from before that is longer than InvenTree's 64 characters blocks preparation with `order_number_unusable` too.

### D4. Lines

Each lot that has a supplier part gets its own line, sent with `merge_items: false` and `auto_pricing: false`. The line's `reference` is the app's own key: `bench-line-` and 32 hex characters of a digest of the lot's barcode, which is the same in every round.

All of a round's lines are made before its first receive. Otherwise automatic completion could close the order halfway through the round.

**The order is the only record of its lines.** Preparation, the create and every stock write read the order's lines and look for the lot's key. The lot's own claim already stops two rounds making its line at once. So nothing is stored that could outlive a line someone deletes, and a lot on a new order gets a new line. **Rejected: a claim on each line,** which would keep a lot from getting another after its order or line was deleted.

| The order's lines show                                       | What happens                                                                                                                                                                                          |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No line with the key                                         | A line is planned                                                                                                                                                                                     |
| One, equal to the lot, nothing received                      | It is used, unless the order is complete. Then the lot is linked and the line stays as it is                                                                                                          |
| One with another quantity, price or supplier part            | `order_line_differs` stops the lot and says what to change in InvenTree                                                                                                                               |
| One with anything received                                   | `order_line_received` stops the lot before any stock write, received or linked, whatever the order's status. Its stock may already be in InvenTree, so the operator checks there and excludes the lot |
| Two with the key                                             | `order_line_differs`, naming both                                                                                                                                                                     |
| A line of ours whose lot was since split or merged           | With anything received, `order_line_received` stops the lots that came from it. With nothing received, a warning names it                                                                             |
| A line of ours whose lot was excluded, with nothing received | A warning names it                                                                                                                                                                                    |

The order is read before its lines. A deleted one answers 404 and has no lines, while asking for its lines answers 400. A cancelled one still takes a new line, so only that read stops the app adding one. Any other order that can't be read blocks the round.

An order's lines are read a page at a time, up to 500. More than that, or a list that changes while it is read, blocks the round.

InvenTree keeps 5 decimals of a quantity and 6 of a price, and rounds the rest without saying so. The reply to a create shows the quantity as sent, so a line is compared by what a read shows. The currency of a line with no price is InvenTree's default, and isn't compared.

The check for anything received covers every order the batch made, including a cancelled one since replaced. It also covers a lot added with no order, because the setting was turned off or the lot has another supplier.

A 400 to a line isn't proof that nothing was stored: InvenTree saves the line and then the order, in two steps. No refusal recorded had stored one, but the source allows it. So after a refusal or a lost reply the app reads the lines again. Found and equal to the plan, the line is confirmed. Found but different, because someone edited it, it settles as `order_line_differs` and rules out only its lot. Not found after a refusal, it was refused. Not found after a lost reply, it is unknown, and takes the operator's answer as other creates do.

**Rejected: updating a line that differs.** It is rare. An edit must name the line's order and supplier part again, and one that leaves out `auto_pricing` reprices the line from the supplier part's price breaks.

### D5. Receiving

With **Receive**, a lot's stock is made by one receive of one line, in place of the stock create and the barcode link. It sends the line's quantity in packs, which InvenTree multiplies by the pack size, with the location, status, batch code, packaging and the lot's `bi1:` barcode. Tags, the note and photos follow as they do now, and depend on the receive.

1. **Check** first. Scan the lot's own key: an owner stops the line. Then read the order's line. Anything already received stops it, because InvenTree lets a line be received twice over. So does a quantity, price or supplier part that no longer equals the plan's.
2. **Receive.** The reply must be a list of one item with the planned Part, supplier part, order, quantity in pieces, location, status, batch, packaging and price, and the barcode's MD5.
3. **A lost reply** is settled by a scan of the key. An owner that matches confirms the receive.
4. **No owner:** read the line. If it shows nothing received, `resend_receive` is offered, once. InvenTree refuses a barcode already in use, and checks again once it has locked the line, so a late first receive can't be doubled. If it shows something received, scan again. Still no owner settles the receive as `order_line_received`.
5. **Still nothing after the resend,** or a resend refused for another reason: the operator can answer "Not received" five minutes after the last send. It is accepted only when a new scan finds no owner and the line shows nothing received. A later round makes the same two reads before its own receive.

A receive is all or nothing, so a 400 to its only send stored nothing. A 400 about the barcode is scanned rather than settled. InvenTree words it in two ways, from its two checks: `Barcode is already in use` under the item's `barcode`, and `Existing barcode found` under `non_field_errors` when two receives race.

Five things differ from a stock create, and preparation deals with each:

| InvenTree                                                      | The app                                                     |
| -------------------------------------------------------------- | ----------------------------------------------------------- |
| Needs a location                                               | Blocks a lot with none: `receive_needs_location`            |
| Uses the supplier part's packaging when none is sent           | Compares with that, and says so before approval             |
| Drops a zero price                                             | Expects no price, and says so before approval               |
| Receives a virtual Part without making stock                   | Blocks the lot: `receive_virtual_part`                      |
| Converts the price when `PURCHASEORDER_CONVERT_CURRENCY` is on | Blocks a lot in another currency: `order_converts_currency` |

- **Rejected: receiving several lots in one request.** One refused lot would refuse them all.

### D6. Linking only

With **Link only**, the stock create the app has now also sends `purchase_order` and, where the lot has one, `supplier_part` with `use_pack_size: false`. The barcode link follows as it does today. The order stays Pending. Lines are still made, so the order shows what was bought.

A lot with no line is always linked this way, in either mode.

### D7. Issuing and completing

- **Issue** runs after the lines and before the first receive, when a fresh read shows the order Pending. InvenTree would also issue an order that is on hold, so the app reads first. It is skipped with **Link only**.
- **Complete** runs last, and only when the operator ticks **This finishes the order** while preparing. It needs every receive of the round confirmed and no other line outstanding. It never sends `accept_incomplete`.

Both are settled by reading the order's status, after a refusal or a lost reply:

| The status is                 | Issue or complete                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The one asked for             | Confirmed                                                                                                                                                                                         |
| Unchanged, after a refusal    | Refused                                                                                                                                                                                           |
| Unchanged, after a lost reply | Offered again. InvenTree refuses a repeat, so a late first one does no harm. If the second did nothing either, the operator can choose **Leave the order as it is**, which settles it as not done |
| Any other                     | Settled as not done, naming the status                                                                                                                                                            |

An issue that isn't confirmed rules out the round's receives. While it is unknown they wait.

The box starts ticked when the round takes every lot of the batch that is still to be added. It isn't offered with **Link only**, or while the order has another line outstanding, which the page names. That happens when a lot was excluded after its line was made, or an earlier round only linked.

### D8. Supplier part numbers

A line needs a supplier part of the order's supplier. For each lot the app takes, in order: the one the plan makes, the one the operator chose for the lot, or the one with the lot's number. A lot with no number uses the only one the Part has with that supplier.

**The lot's number** is the one the operator confirmed for the lot in Records. Failing that, it is the one read from the lot. What Research found isn't used, because nothing says which seller's it is, and the lot may be another packaging. A label often carries several. If exactly one of them is a number the Part already has, or is to have, with that supplier, that is the lot's. Otherwise several count as unclear.

A number read from a label is kept today with no supplier, as a `sku`, `house_number` or `distributor_code`. All three count as the order's supplier's, because the lot is on that order. One known to be another supplier's doesn't count. A wrong guess here costs a question, not a wrong record.

If the lot has a number but its Part has no supplier part with that supplier, and none is planned, the lot stops with `order_sku_required`. The issue names the number, or each of them, and opens the field that adds it as a supplier part.

Otherwise the lot stops with `order_supplier_part_unclear`, and Records lists the Part's supplier parts to choose from. In both cases the operator can instead say that the lot has no number, for a label that was misread, and the rules for such a lot apply. This covers a cut-tape number on a Part that has only the reel's, where guessing would record the wrong product and pack. A number the Part doesn't have yet is added in InvenTree, because the app adds one supplier part for each supplier.

The same check covers a new Part shared by several lots. A lot whose own number differs from the one planned is unclear too, and can choose the planned one. When a supplier part appeared in InvenTree since Review, `company_part_present` tells the operator to clear the confirmed number. A lot on an order gets `order_supplier_part_unclear` instead and keeps its number, so clearing it can't hide the difference. Once the operator chooses an existing supplier part, the confirmed number is no longer planned as an addition.

If a supplier part that a line needs is refused or stopped by a conflict, its lot isn't added in that round and can be prepared again. Today such a lot's stock is still added, and it still is when no line needs it.

If the lot has no number and its Part has no supplier part, the batch's setting decides:

| Setting             | Result                                                                               |
| ------------------- | ------------------------------------------------------------------------------------ |
| Link without a line | The stock is linked to the order. Preparation lists these lots                       |
| Ask for a number    | The lot stops with `order_sku_required`                                              |
| Use a placeholder   | A supplier part is made with `NO-SKU-` and 8 hex characters from the Part's identity |

The digits come from a digest of the new Part's own ID in the app, or of the existing Part's ID in InvenTree. A later batch finds the Part's only supplier part and uses that, so it makes no second one. Match never uses one as a key, and pages show it as "Placeholder", so nobody takes it for the seller's number. Changing it to the real one is done in InvenTree.

When lots with separate proposals choose one Part, the first one's proposal makes the placeholder for all of them.

- **Rejected: one shared `NO-SKU`.** InvenTree allows it, but a search for it would find every such Part.

A supplier part can name a supplier drafted in the batch, by its create, as a manufacturer already can. This also fixes #1529.

- **What is offered:** every new supplier the batch still has. Records lists those its settings choose or a Part names, including one chosen only for an existing Part.
- **How long it is kept:** a settings save drops a new supplier only when neither the settings nor a Part names it. Two of one name stop the preparation, since InvenTree keeps one company per name.
- **What waits for it:** the batch's own supplier is still made before any of the round's stock. One that only Parts name is made only when a selected lot's Part needs it, and only those lots wait for it. The plan marks it `onlyForParts`, so a plan without one keeps its bytes. If an earlier round's can't be used again, preparation says so on a lot that needs it, where the batch's own stops the whole request.

A lot is on the order only when it follows the batch's supplier or names the same one. A merge of lots from two suppliers has an unknown one, and is left off like a lot from elsewhere. Preparation names each, and says how to put it on. While it waits for a later round it still counts as one to add, so the order isn't finished without it.

### D9. Packs

A line's quantity and price are per pack. The app holds pieces and a price per piece. For a supplier part with a pack size, the line's quantity is pieces divided by the size and its price is multiplied by it. If either isn't exact within InvenTree's 5 and 6 decimal places, the lot stops with `order_pack_mismatch`. A supplier part the app makes has no pack size.

### D10. Several rounds, and automatic completion

A round holds ten lots. Preparation reads the order, the server's settings and which lots remain.

- **Automatic completion is on, every line would be received, and the round doesn't finish the order itself:** a warning says that InvenTree will close the order after this round, that any remaining lots then can't have lines, and which InvenTree setting to turn off. The operator can go on.
- **The order is already complete:** the remaining lots are linked without a line, and preparation says so. **Rejected: a second order,** which would split the purchase.
- **The order is on hold:** the round stops with `order_not_open` until it is taken off hold in InvenTree.
- **The order is cancelled, lost, returned or deleted:** the round stops with `order_ended`, since InvenTree can't reopen it. Turning the setting off and on starts a new one. Turning it off alone adds the remaining lots with no order.
- **`PURCHASEORDER_REQUIRE_RESPONSIBLE` is on:** the round stops with `order_needs_responsible`, because the app has nobody to name.

The order is read before the round's first order step and again before issue. The settings are read again just before the first receive. The round stops there, with nothing received, if automatic completion is on and would now close the order unexpectedly: it was off at preparation and the round leaves the order open, or a line of the round was refused. It also stops if InvenTree would now convert a price.

Before a first order, preparation also lists the supplier's orders with the same number, leaving out those cancelled, lost or returned. One found stops the round with `order_exists` and links to it. InvenTree would accept a second, so this check is the only guard. An order made between it and the send is not caught.

### D11. How each write settles

| Write               | Own key            | Refused by a 400                             | Lost reply                                                                             |
| ------------------- | ------------------ | -------------------------------------------- | -------------------------------------------------------------------------------------- |
| Create order        | Tag                | Nothing stored                               | Look up the tag. One found is ours. None stays unknown and takes the operator's answer |
| Order note          | None               | As a stock note                              | As a stock note                                                                        |
| Create line         | Line `reference`   | Read the lines first (D4)                    | Read the lines (D4)                                                                    |
| Issue, complete     | The order's status | Read the status (D7)                         | Read the status (D7), then send again                                                  |
| Receive             | Barcode            | Nothing stored, unless the barcode is in use | Scan, then the line (D5). One resend, then the operator's answer                       |
| Provenance, archive | Its bytes          | As a provenance file today                   | As a provenance file today (D12)                                                       |

Reading our own exact key is allowed today for barcodes only. This change widens that rule to the order's tag and a line's reference. Nothing is ever adopted by supplier, number or matching fields.

Every unknown outcome has a way to end, because one left open would block the batch's later rounds. A receipt, an issue and a completion are each sent at most twice:

| Recovery              | Offered once                                                          | What it does                                                     |
| --------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `verify_effect`       | Any of them is unknown                                                | Looks by the lot's key and line, or reads the order's status     |
| `resend_receive`      | A look found no item and an untouched line, and it wasn't sent again  | Looks once more, reads all that a first receipt does, then sends |
| `settle_not_received` | The second send did nothing either, five minutes after it             | Looks once more, then records `create_not_made`. Nothing is sent |
| `resend_order_action` | A read showed the status as it was, and it wasn't sent again          | Reads once more, then sends it                                   |
| `leave_order_as_is`   | The second send left the status as it was, for an issue or completion | Reads once more, then records `order_left_as_is`                 |

What decides each offer is worked out from the journal and never stored. [The guide](../../../../intake-server/src/execution/purchase-orders.md) lists each fact.

A refused or unmade order rules out its note, lines, issue, receives, links and completion. The round's Parts and other records are still made. Its lots aren't added, and can be prepared again. A refused line rules out only its lot.

### D12. The import archive

As the brief set out, but sent as a [provenance file](../../../../intake-server/src/execution/record-files.md) is: after the round has settled, by the same sender and journal, with the same **Try again**. So a failed or unknown archive never blocks a round, a lot or a later round.

The sender and its tables handle one kind of file today, so they change:

- Each file gets a purpose, `provenance` or `archive`. The latest file, the files due and the file one follows are found for each record and purpose. Otherwise an order's two files would hide each other.
- The checks on a file's model, name and bytes widen: a purchase order, a `.zip` name and no stored bytes for an archive. The order's own provenance file needs the first of these, so it comes with task 5.
- The upload's media type and the search for a file by name follow the purpose, or a lost archive would never be found and would be sent twice.
- An archive's bytes can reach 10 MiB, so they aren't kept. Its row holds their digest, and they are built again before each send.

**The list.** Preparation keeps it beside the provenance basis, and the plan names its digest (`recordFiles.archiveDigest`). It holds the original of each photo and document the batch has: its version, digest, size and name in the zip. Crops are left out, since they are cut from those and go on the records themselves. A file renamed later doesn't change it. Approval refuses the preparation if a listed file, held or left out, was removed since. One removed after approval still goes, since the approved list is what is sent.

**What fits.** The list also says which files are left out. A store-only zip's size follows from its files' sizes and names, so preparation knows it before any file is read. The largest are left out until the zip fits InvenTree's upload limit, 10 MiB. A text file in the zip names each of them, and so do Ready to add and Added. When no file fits, the zip holds only that text.

**The same list gives the same bytes.** The files go in the list's order, with one fixed date. The list's version names the zip's format too, and a test pins the digest one list gives, so a later build can't make other bytes for it. A changed format gets a new list version. This replaces the plan's second archive for a build that made other bytes: that can't happen now.

**When one is sent.** A round sends its archive unless one confirmed on the order has the same list. Any of them counts, not only the last. The question is asked in one place for every round with that list, one whose own archive was refused or lost included. So all of them say the same of the order, and none of them sends it again. This is checked just before the send, since an earlier round's archive may still be on its way. The archive is named by its own digest, and the sender always looks on the order for that name first. So one whose reply was lost in an earlier round is found, not sent twice. Preparation makes the same check for what it shows. The operator can leave the archive out while preparing.

**How the zip is written.** Node writes no zips. These were compared on 2026-12-30:

| Choice              | Licence, dependencies | For                                                           | Against                                                                                                         |
| ------------------- | --------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `fflate` 0.8        | MIT, none             | Widely used and maintained, and in the lockfile already       | Writes dates in the machine's time zone, and an update may change the bytes, which are checked against a digest |
| `yazl` 3.3          | MIT, one              | Made for writing zips, with a size known in advance           | A stream interface for what is one buffer, and the same risk from an update                                     |
| `client-zip` 2.6    | MIT, none             | Small                                                         | Made for browsers' streams, and the same risk from an update                                                    |
| `archiver` 8        | MIT, many             | The best known                                                | Many dependencies for one stored format                                                                         |
| A store-only writer | Ours                  | About 60 lines, bytes and size fixed by us, `zlib.crc32` ours | We must prove other programs read it                                                                            |

The archive needs no compression, since photos and PDFs hardly shrink, and what it needs most is that its bytes never change. So the writer is ours. Its test checks the headers and pins a digest, and the PR shows that `unzip` and Python's `zipfile` read one.

## State, authority and failure behavior

| Field                                                                                                                   | Meaning                                                                                                                                                                                        | Set by                                                      | Cleared by                                                                                                                     | Read by                                                                                                     | Invariant                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings_intent.purchase_order`                                                                                        | Whether the operator wants an order (`enabled`), and its `draft_id`, `receiving` (`receive` or `link`) and `missing_sku` (`link`, `ask` or `placeholder`). Absent means it was never turned on | A Batch settings save                                       | Never. Turning it off sets `enabled` to false and keeps the rest, and is refused while the order exists and hasn't ended (D10) | Capture, preparation                                                                                        | A save changes `draft_id` only when the old one's order was read as ended (D10)                                                                                                                                                                                 |
| Plan `purchaseOrder`                                                                                                    | What the round does with the order                                                                                                                                                             | Preparation                                                 | Never                                                                                                                          | Approval, apply, Changes                                                                                    | Decoding derives the same steps, or refuses the plan                                                                                                                                                                                                            |
| `manual_order_reading`, one for each preparation that looked at an order                                                | What was asked of the order, the lots' numbers, what InvenTree showed, and whether the round finishes it                                                                                       | Preparation                                                 | Never                                                                                                                          | Approval, which plans from it again without reading                                                         | Its digest matches its bytes. Approval refuses as stale if what is asked, worked out again, differs                                                                                                                                                             |
| `executor_record_identity`, kind `purchase_order`                                                                       | The round that made the order                                                                                                                                                                  | Approval                                                    | Released with its claim                                                                                                        | Preparation, approval, Capture                                                                              | One live claim for each `draft_id`                                                                                                                                                                                                                              |
| `capture_company_part_confirmation.supplier_draft_id`                                                                   | The new supplier an existing Part's supplier part is to be of                                                                                                                                  | A choice in Records                                         | Another choice                                                                                                                 | Preparation, Records, a settings save                                                                       | Only with the supplier role, and never beside an observed company or a manufacturer draft                                                                                                                                                                       |
| Plan `companies[].onlyForParts`                                                                                         | The new supplier is made for Parts, not the batch                                                                                                                                              | Preparation                                                 | Never                                                                                                                          | Decoding, apply, Changes                                                                                    | Some Part or supplier part in the plan names it, or decoding refuses the plan                                                                                                                                                                                   |
| `capture_bought_as`, the latest row of a lot                                                                            | Which supplier part the lot was bought as, or that it has no number, with the Part, supplier and numbers it was chosen for. One the batch adds is named by its number                          | A choice in Records, a split, or a merge of lots that agree | Another choice, or taking it back                                                                                              | Preparation, Records                                                                                        | It counts only while the lot's Part, its numbers and the order's supplier are the ones it was made for. Otherwise Records asks again. One no longer on the Part is asked about again. A lot made by a split or merge must have the same numbers for it to count |
| `executor_supported_recovery.kind`, four new values                                                                     | The operator's choice for an unknown receipt, issue or completion (D11)                                                                                                                        | Recovery selection                                          | Never                                                                                                                          | The journal, apply, the step's facts                                                                        | Selected only while `orderRecovery` offers it, and worked out again before anything is sent                                                                                                                                                                     |
| `executor_supported_conflict.reason`, eight new values                                                                  | What a read found in the way of an order's step or of stock on it                                                                                                                              | Apply, against the read that showed it                      | Never                                                                                                                          | Every reader of a step's state                                                                              | One for each step, and the step sends nothing after it                                                                                                                                                                                                          |
| `executor_record_file.purpose`                                                                                          | Whether a file is a round's provenance or its archive                                                                                                                                          | The sender, when the file is made                           | Never                                                                                                                          | The sender, Changes                                                                                         | One latest file for each record and purpose                                                                                                                                                                                                                     |
| `executor_record_file.outcomes_digest`, for an archive                                                                  | The digest of its list                                                                                                                                                                         | The sender, when the file is made                           | Never                                                                                                                          | The sender and Changes, for an archive confirmed on the order                                               | An archive row holds no bytes and follows no file                                                                                                                                                                                                               |
| `manual_preparation_archive`, one for each preparation with an archive, named by the plan's `recordFiles.archiveDigest` | The files the round's archive holds and leaves out                                                                                                                                             | Preparation                                                 | Never                                                                                                                          | Approval, for files removed since. The runner, which gives it to the sender. Changes, for what was left out | Its digest is the plan's. It names only files present when it was made                                                                                                                                                                                          |

The order's number, status and lines are never stored as facts. Pages show what the last read said, with its time. A settings save that turns the order off or starts a new one reads the order itself, and is refused when it can't. The migrations widen the checks on operation kinds, record identity kinds, conflicts, recovery kinds and record files. Rows written before it stay valid.

**Authority.** The runner's writer sends every write. The web process gets only the new reads. Roles don't change. Orders, lines, receiving and completing need `purchase_order.add`, and an order's note and file need `purchase_order.change`. The access check already asks for both. This was read from the source, because the local writer holds every role.

## Verification strategy

- **Unit:** the plan's encoder and decoder, line quantity and price, keys, the supplier part choice, and every rule in D11.
- **Contract:** settings and preparation schemas, with an order and without.
- **Integration:** preparation against the fake for each block and warning, and apply for each write with its reply lost, refused and interrupted.
- **Sequence:** a seeded test over rounds of one order. Its events are a lost reply, a refusal, a restart, someone receiving, completing, holding, cancelling or deleting in InvenTree, a line deleted there, a lot split or excluded, either setting changing, and a second window approving, each also between the calls of one round. The events in Capture, a split or an excluded lot, belong to preparation's tests, since a round already approved never reads them. Invariants: at most one order for a `draft_id`, one line for a lot on each order, one item for a lot counting one received by hand, every unknown outcome can end, no receive without a confirmed line, and no write after completion.
- **UI:** the settings, the order in What will change and Added, and each recovery choice.
- **Real server:** `pnpm dev:qualify` on the local InvenTree 1.7, gated on Mitch's go-ahead.

The fake is written from the replies task 1 records, and each behaviour cites the InvenTree source it follows.

**Core flows touched**

| Flow                         | What changes                                                    | Evidence                                                                                                                                         |
| ---------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `capture-create-batch`       | Order settings are saved                                        | `intake-server/src/capture/capture-settings.integration.test.ts`, `frontend/src/App.capture-review.feature.test.tsx`                             |
| `capture-references`         | A drafted supplier can be used by a Part                        | `intake-server/tests/media/batch-settings-journey.functional.test.ts`                                                                            |
| `approval-prepare`           | The order is planned, with its blocks and warnings              | A new `intake-server/src/review/prepare-selection.service.purchase-order.integration.test.ts`                                                    |
| `apply-cancel-recover`       | New answers for lost order writes                               | `intake-server/src/review/manual-runner.functional.test.ts`                                                                                      |
| `apply-attachments`          | The import archive                                              | `intake-server/src/review/manual-runner.functional.test.ts`                                                                                      |
| `target-protection`          | New reads and sends                                             | `intake-server/src/review/manual.integration.test.ts`                                                                                            |
| `apply-purchase-order` (new) | A batch's order is made, received and completed over two rounds | A new functional test for the server, `frontend/src/App.purchase-order.feature.test.tsx` for the page, and `e2e/journeys/purchase-order.spec.ts` |

## Migration, rollout and recovery

Everything is built before the page offers it. Task 8 then turns it on wherever the app's writer can add orders. No data is wiped, and no server is designated again.

**Rollback:** each batch can turn its order off. Going back to an older build stops new orders everywhere, but rounds already approved with one need the newer build to finish. Orders in InvenTree stay.

**Before first use** on each InvenTree, someone turns off `PURCHASEORDER_AUTO_COMPLETE` in its settings, which needs a staff user. The app only reads it. The local stack's seed sets it.

## Risks and open decisions

- **Recorded on one server.** The local InvenTree has little data and no plugins. A plugin can refuse or change a request in ways the recordings don't show. The app then sees a refusal or a reply that doesn't match, as it does today.
- **Two creates of the same order.** An order whose reply is lost and that isn't found by tag may still land. The operator's answer covers it, as for other creates.
- **Someone edits the order in InvenTree while a round runs.** The app reads it before its lines and before completing. A change between a read and a write isn't prevented.
- **An order the importer or a person already made** can't be added to. Owner: [receive-against-existing-orders](../../receive-against-existing-orders/README.md).
- **Extra costs** aren't on the order. No owner; accepted unless Mitch wants them.
- **Writing as the signed-in user** ([BI-084](../../bi-084-write-as-signed-in-user/README.md)) will need these sends too. Whichever lands second adapts.
