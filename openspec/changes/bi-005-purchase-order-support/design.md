# Design assessment

## Context and grounding

Read [proposal.md](proposal.md) first. The executor sends one journalled request at a time, never repeats a create it can't prove absent, and derives every step from an approved plan ([effect rules](../../../intake-server/src/execution/effects.md)). This change adds new steps to that plan and one new way of creating stock. It is complex: it touches eight capabilities and external writes, but no new process, store or dependency.

InvenTree facts below were read from its source at tag 1.7.8 on 2026-12-29. Task 1 records them from a real server before any code relies on them.

## Goals and constraints

- One purchase is one order, however many rounds fill it.
- After any lost reply the app can tell what happened, or asks the operator. It never makes a second order, line or stock item by itself.
- The operator sees every order write before approving it.
- A plan with no order keeps its exact bytes and behaviour.

## Decisions and alternatives

### D1. Extend plan version 5

An order goes in an optional `purchaseOrder` field of `bench-effects-plan/5`. It holds its own manifest digest, as the plan's `manifestDigest` covers what `/5` did before. `CAPABILITY_GATES`, which sits outside the sealed manifests, admits one new kind, `purchase_order`.

- **Rejected: a sixth version.** A designated server stays on the version it was designated with. Moving it means wiping its namespace and designating again, which would lose the history of real batches.
- **Trade-off.** An older build refuses a plan with an order, since its decoder refuses an unknown field. A deployment runs one build, so this matters only after a rollback, when such a round must wait for the newer build.

### D2. The order's identity

Turning the setting on gives the order a `draft_id`, made by the client as other drafts' are. `executor_record_identity` claims it for the source, so a later round uses the order an earlier one made.

InvenTree gives the number. The app sends none, because the next number can't be reserved. To find its own order again it sends a tag, `bench-order-` and 24 hex characters of a digest of the source and `draft_id`, and looks it up with `GET /api/order/po/?tag_name=`. Preparation and the create both look first. So an order whose create was answered as not made, but which landed late, is used and not made again. A line's key works the same way.

- **Rejected: our own `reference`.** It must match the server's pattern, and a large number would distort InvenTree's next one.
- **Rejected: finding it by `supplier_reference`.** It isn't unique, and someone else's order can have the same one.
- **Trade-off.** Each order adds one tag to InvenTree's list.

### D3. What the order holds

| InvenTree field      | From                                                                    |
| -------------------- | ----------------------------------------------------------------------- |
| `supplier`           | The batch's supplier, or the company this source made from its draft    |
| `supplier_reference` | The order number. None or Auto sends nothing                            |
| `creation_date`      | The purchase date. None or Auto sends nothing, and InvenTree uses today |
| `description`        | `Bench Intake: ` and the batch's title, cut to 250 characters           |
| `order_currency`     | The batch's default currency, if set                                    |
| `tags`               | The tag of D2                                                           |

Order notes become one note on the order, as a stock item's do, because 1.7 has no `notes` field on an order. InvenTree fixes `creation_date` once the order exists, so preparation says when an order will be dated the day it is made. Text is planned as InvenTree stores it, by the rule catalogue records follow.

After the order is made, its supplier, number and date can no longer be changed in the app. Capture shows them as text with a link to the order.

### D4. Lines

Each lot that has a supplier part gets its own line, sent with `merge_items: false` and `auto_pricing: false`. The line's `reference` is the app's own key: `bench-line-` and 32 hex characters of a digest of the lot's barcode.

All of a round's lines are made before its first receive. Otherwise automatic completion could close the order halfway through the round.

A 400 to a line isn't proof that nothing was stored: InvenTree saves the line and then the order, in two steps. So after a refusal or a lost reply the app reads the order's lines and looks for its key. Found, the line is its own. Not found after a refusal, it was refused. Not found after a lost reply, it is still unknown, and takes the operator's answer as other creates do.

A line made in an earlier round whose lot was never added is used again. Preparation compares it with the lot. A different quantity, price or supplier part stops the lot with `order_line_differs`, and says what to change in InvenTree. **Rejected: updating the line.** It is rare, and a `PATCH` without `auto_pricing` overwrites the price.

### D5. Receiving

With **Receive**, a lot's stock is made by one receive of one line, in place of the stock create and the barcode link. It sends the quantity, location, status, batch code, packaging and the lot's `bi1:` barcode. Tags, the note and photos follow as they do now, and depend on the receive.

1. **Check** first. Scan the lot's own key, as before any stock create: an owner stops the line. Read the order's line: anything already received stops it as `order_line_received`, because InvenTree lets a line be received twice over.
2. **Receive.** The reply must be a list of one item with the planned Part, supplier part, order, quantity, location, status, batch, packaging and price, and the barcode's MD5.
3. **A lost reply** is settled by a scan of the key. It names the item, or finds none.
4. **None found** offers `resend_receive`. Sending it again is safe, because InvenTree refuses a barcode already in use, and checks again once it has locked the line. It is still offered at most once.

A receive is all or nothing, so a 400 stored nothing. A 400 about the barcode is scanned rather than settled. InvenTree words it in two ways, from its two checks.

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

- **Issue** runs after the lines and before the first receive, when the order is Pending. It is skipped with **Link only**.
- **Complete** runs last, and only when the operator ticks **This finishes the order** while preparing. It needs every receive of the round confirmed and no other line outstanding. It never sends `accept_incomplete`.

InvenTree 1.7 answers a repeat of either with a 400. A lost reply is settled by reading the order's status.

The box starts ticked when the round takes every lot of the batch that is still to be added. It isn't offered with **Link only**, or while the order has another line outstanding, which the page names. That happens when a lot was excluded after its line was made, or a round before only linked.

### D8. Supplier part numbers

A line needs a supplier part of the order's supplier. For each lot the app takes, in order: the one the plan makes, the one with the lot's number, or the only one the Part has with that supplier. If the Part has several and none matches, the lot stops with `order_supplier_part_unclear`.

If the lot has no number and its Part has no supplier part, the batch's setting decides:

| Setting             | Result                                                                               |
| ------------------- | ------------------------------------------------------------------------------------ |
| Link without a line | The stock is linked to the order. Preparation lists these lots                       |
| Ask for a number    | The lot stops with `order_sku_required`                                              |
| Use a placeholder   | A supplier part is made with `NO-SKU-` and 8 hex characters from the Part's identity |

A placeholder is the same each time for one Part, so a later batch finds it. Match never uses one as a key, and pages show it as "Placeholder", so nobody takes it for the seller's number. Changing it to the real one is done in InvenTree.

- **Rejected: one shared `NO-SKU`.** InvenTree allows it, but a search for it would find every such Part.

A supplier part can name a supplier drafted in the batch, by its create, as a manufacturer already can. This also fixes #1529.

A lot whose own supplier differs from the batch's isn't on the order. Preparation names it.

### D9. Packs

A line's quantity and price are per pack. The app holds pieces and a price per piece. For a supplier part with a pack size, the line's quantity is pieces divided by the size and its price is multiplied by it. If either isn't exact within InvenTree's 5 and 6 decimal places, the lot stops with `order_pack_mismatch`. A supplier part the app makes has no pack size.

### D10. Several rounds, and automatic completion

A round holds ten lots. Preparation reads the order, the server's settings and which lots remain.

- **Automatic completion is on, lots remain, and every line would be received:** a warning says that InvenTree will close the order after this round, that the remaining lots then can't have lines, and which InvenTree setting to turn off. The operator can go on.
- **The order is already complete:** the remaining lots are linked without a line, and preparation says so. **Rejected: a second order,** which would split the purchase.
- **The order is cancelled or on hold:** the round stops with `order_not_open`.
- **Someone deleted the order:** the round stops with `order_deleted`. Turning the setting off and on starts a new one.
- **`PURCHASEORDER_REQUIRE_RESPONSIBLE` is on:** the round stops with `order_needs_responsible`, because the app has nobody to name.

The settings are read again just before the first receive. If automatic completion was turned on since, and the round leaves the order open, it stops before receiving anything and needs preparing again.

Before a first order, preparation also lists the supplier's orders with the same number. One found stops the round with `order_exists` and links to it. InvenTree would accept a second, so this check is the only guard. An order made between it and the send is not caught.

### D11. How each write settles

| Write               | Own key            | Refused by a 400                             | Lost reply                                                                             |
| ------------------- | ------------------ | -------------------------------------------- | -------------------------------------------------------------------------------------- |
| Create order        | Tag                | Nothing stored                               | Look up the tag. One found is ours. None stays unknown and takes the operator's answer |
| Order note          | None               | As a stock note                              | As a stock note                                                                        |
| Create line         | Line `reference`   | Read the lines first (D4)                    | Read the lines (D4)                                                                    |
| Issue, complete     | The order's status | Read the status                              | Read the status                                                                        |
| Receive             | Barcode            | Nothing stored, unless the barcode is in use | Scan (D5)                                                                              |
| Provenance, archive | None               | As a stock attachment                        | As a stock attachment                                                                  |

Reading our own exact key is allowed today for barcodes only. This change widens that rule to the order's tag and a line's reference. Nothing is ever adopted by supplier, number or matching fields.

A refused or unmade order rules out its note, lines, issue, receives, links and completion. The round's Parts and other records are still made. Its lots aren't added, and can be prepared again. A refused line rules out only its lot.

### D12. The import archive

As the brief set out. Preparation seals the batch's evidence list by digest. Just before sending, the server builds a store-only zip from the stored files, in a fixed order with fixed timestamps, so one list always gives the same bytes. The largest files are left out until it fits InvenTree's upload limit, 10 MiB, and the zip and the page name each one.

It is sent after the round's stock. A later round sends another only if the list has changed. The operator can leave it out while preparing.

Node has no zip writer. Task 7 compares a maintained package with a small store-only writer before choosing.

## State, authority and failure behavior

| Field                                             | Meaning                                                                                                                                                                                        | Set by                | Cleared by                                                                                              | Read by                        | Invariant                                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------- |
| `settings_intent.purchase_order`                  | Whether the operator wants an order (`enabled`), and its `draft_id`, `receiving` (`receive` or `link`) and `missing_sku` (`link`, `ask` or `placeholder`). Absent means it was never turned on | A Batch settings save | Never. Turning it off sets `enabled` to false and keeps the rest, and is refused while the order exists | Capture, preparation           | A save changes `draft_id` only when the old one's order was read as deleted |
| Plan `purchaseOrder`                              | What the round does with the order                                                                                                                                                             | Preparation           | Never                                                                                                   | Approval, apply, Changes       | Decoding derives the same steps, or refuses the plan                        |
| `executor_record_identity`, kind `purchase_order` | The round that made the order                                                                                                                                                                  | Approval              | Released with its claim                                                                                 | Preparation, approval, Capture | One live claim for each `draft_id`                                          |
| `executor_record_identity`, kind `order_line`     | The round that made a lot's line, by contribution                                                                                                                                              | Approval              | Released with its claim                                                                                 | Preparation, approval          | One live claim for each lot                                                 |

The order's number, status and lines are never stored as facts. Pages show what the last read said, with its time. The migration widens the checks on operation kinds, record identity kinds and conflicts. Rows written before it stay valid.

**Authority.** The runner's writer sends every write. The web process gets only the new reads. Roles don't change: receiving needs `purchase_order.add`, which the writer has.

## Verification strategy

- **Unit:** the plan's encoder and decoder, line quantity and price, keys, the supplier part choice, and every rule in D11.
- **Contract:** settings and preparation schemas, with an order and without.
- **Integration:** preparation against the fake for each block and warning, and apply for each write with its reply lost, refused and interrupted.
- **Sequence:** a seeded test over rounds of one order. Its events are a lost reply, a refusal, a restart, someone receiving, completing or deleting in InvenTree, the setting changing, and a second window approving, each also between the calls of one round. Invariants: at most one order for a `draft_id`, one line and one item for a lot, no receive without a confirmed line, and no write after completion.
- **UI:** the settings, the order in What will change and Added, and each recovery choice.
- **Real server:** `pnpm dev:qualify` on the local InvenTree 1.7, gated on Mitch's go-ahead.

The fake is written from the replies task 1 records, and each behaviour cites the InvenTree source it follows.

**Core flows touched**

| Flow                         | What changes                                                    | Evidence                                                                                                             |
| ---------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `capture-create-batch`       | Order settings are saved                                        | `intake-server/src/capture/capture-settings.integration.test.ts`, `frontend/src/App.capture-review.feature.test.tsx` |
| `capture-references`         | A drafted supplier can be used by a Part                        | `intake-server/tests/media/batch-settings-journey.functional.test.ts`                                                |
| `approval-prepare`           | The order is planned, with its blocks and warnings              | A new `intake-server/src/review/prepare-selection.service.purchase-order.integration.test.ts`                        |
| `apply-cancel-recover`       | New answers for lost order writes                               | `intake-server/src/review/manual-runner.functional.test.ts`                                                          |
| `apply-attachments`          | The import archive                                              | `intake-server/src/review/manual-runner.functional.test.ts`                                                          |
| `target-protection`          | New reads and sends                                             | `intake-server/src/review/manual.integration.test.ts`                                                                |
| `apply-purchase-order` (new) | A batch's order is made, received and completed over two rounds | A new functional test for the server, and `e2e/journeys/review-apply.spec.ts` for the page                           |

## Migration, rollout and recovery

Everything is built with the switch in Batch settings still disabled, and the server refuses `purchase_order` in a save until task 8 turns both on. Tests turn it on for themselves. No data is wiped, and no server is designated again.

**Rollback:** turning the switch off again stops new orders. Rounds already approved with one need the newer build to finish. Orders in InvenTree stay.

**Before first use** on each InvenTree, someone turns off `PURCHASEORDER_AUTO_COMPLETE` in its settings, which needs a staff user. The app only reads it. The local stack's seed sets it.

## Risks and open decisions

- **Not yet run on a server.** Everything about 1.7.8 here comes from reading its source. Task 1 checks it first, and D2 and D5 change if the tag or the barcode doesn't behave as read.
- **Two creates of the same order.** An order whose reply is lost and that isn't found by tag may still land. The operator's answer covers it, as for other creates.
- **Someone edits the order in InvenTree while a round runs.** The app reads it before its lines and before completing. A change between a read and a write isn't prevented.
- **An order the importer or a person already made** can't be added to. Owner: a follow-up brief, `receive-against-existing-orders`, captured when this plan merges.
- **Extra costs** aren't on the order. No owner; accepted unless Mitch wants them.
- **Writing as the signed-in user** ([BI-084](../bi-084-write-as-signed-in-user/README.md)) will need these sends too. Whichever lands second adapts.
