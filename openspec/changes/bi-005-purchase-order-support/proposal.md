# Change proposal

## Problem and intended outcome

A batch often comes from one purchase. Bench Intake keeps its supplier, order number, purchase date and order notes, but can't make the purchase order in InvenTree. Batch settings shows a disabled switch and a preview. The Python importer makes one for each import that has an order reference, so this is the largest thing it does that the app can't.

The operator turns on **Create a purchase order** for a batch. The round then makes the order, puts a line on it for each lot, and either receives the lots against those lines or only links their stock to the order, as the batch's settings say. A batch of more than ten lots fills one order over several rounds.

## Change identity and linked items

- Canonical change name: `bi-005-purchase-order-support`.
- Builds on [BI-043](../archive/2026-12-29-bi-043-import-parity-with-cli/proposal.md), which left purchase orders and the import archive to this change (its D8).
- Runs on InvenTree 1.7 only, from [BI-085](../archive/2026-12-29-bi-085-write-to-inventree-1-7/proposal.md), and on any server designated through [BI-086](../archive/2026-12-29-bi-086-write-to-external-inventree-from-dev/proposal.md).
- [#1529](https://github.com/MitchReyno/InvenTree-Importer/issues/1529): a new supplier isn't offered for the batch's Parts. An order needs each Part's supplier part, so this change fixes it.
- [#1378](https://github.com/MitchReyno/InvenTree-Importer/issues/1378): a new supplier that InvenTree already has isn't caught at preparation. Another session owns the fix. This change needs it before the switch-on (task 8).

## Decisions from Mitch (2026-12-29)

- Receiving is a batch setting with two choices: receive the lots, or only link their stock.
- A bigger purchase stays one order, kept open over its rounds. InvenTree's own setting that completes a fully received order is turned off once by hand, and the app warns while it is on.
- What happens to a lot with no supplier part number is a batch setting with three choices: link the stock without a line, stop and ask, or use a placeholder number.

## Current behavior and evidence

**The app.** `contracts/src/capture-intent.ts` holds `order.reference` and `order.purchase_date`, and the batch's notes include an order note. `PurchaseOrderPreview.tsx` shows them disabled. Nothing reads them after Capture. The writer's roles already include adding and changing purchase orders (`access/manifest.ts`), because companies use that ruleset.

**The Python importer** (`backend/src/invimport/inventree/stockimport.py`). It finds an order by supplier and `supplier_reference`, or makes one, adds a line per input line, creates the stock directly and then sets `purchase_order` on it. It sends `received` on the line, which InvenTree 1.7 marks read-only (`docs/InvenTree API.yaml`). It never issues, receives or completes the order. So its orders are expected to stay Pending with nothing received; this is read from the code, not observed. Its zip of the import's files goes on the order.

**InvenTree 1.7.8,** read from its source at that tag and recorded from the local server on 2026-12-29. The [notes](notes.md#what-178-does) list what was read only:

- `POST /api/order/po/` gives the next number when none is sent, and takes `supplier_reference`, `creation_date`, `description` and `tags`. Only the number is unique. An exact `tag_name` filter finds an order by its tag.
- `POST /api/order/po-line/` adds to an existing line of the same supplier part unless `merge_items` is false. A line names a supplier part, so it needs a supplier part number, and its quantity and price are per pack.
- `POST /api/order/po/<pk>/receive/` is the only request that raises a line's received count. It creates the stock with its barcode in one transaction, and refuses a barcode already in use. The order must be Placed.
- `PURCHASEORDER_AUTO_COMPLETE`, on by default, completes an order as soon as every line it has is received. A completed order can't be reopened, and takes no more lines unless `PURCHASEORDER_EDIT_COMPLETED_ORDERS` is on. It still takes stock that names it.
- A direct stock create takes `purchase_order`, but never changes a line's received count.

## Scope and non-goals

**In scope**

- The order's settings in Capture, and what they do to a round: the order, its note, its lines, issuing, receiving or linking, and completing.
- A supplier part for each Part on the order, with a placeholder number if the batch says so, and for a supplier drafted in the same batch.
- Later rounds that add to the order, and recovery of every new kind of write.
- The import archive, attached to the order, and a provenance file on the order.

**Not in scope**

- Adding to, or receiving against, an order InvenTree already has. Preparation stops when it finds one with the same supplier and order number.
- Shipping, tax and discounts. The app holds no such amounts and the importer has no input for them.
- Reading an order number or date from a receipt. **Auto** sends none, as today nothing proposes one.
- Serial numbers and expiry dates, which lots don't have.
- The DigiKey sync, which stays with the importer.
- App-wide defaults for the new settings. New batches start with the order off.

**Authority.** Mitch agreed to this plan on 2026-12-29. Task 1 may write to the local InvenTree. Nothing here allows a write to any other.

## Reuse and dependency assessment

No package makes InvenTree orders from Node with a write-ahead journal; BI-042 looked for a maintained client and found none. The work reuses the app's own executor. The real choice is how to make the stock.

| Option                            | Goal fit and strengths                                                                                                                   | Limitations and cost                                                     | Evidence (2026-12-29)                                                                                                          | Unknowns |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | -------- |
| Receive against the order         | The order shows what arrived. Stock and barcode are one transaction, so a lost reply can be settled by our own key and sent again safely | A second way of creating stock. Needs a location, and drops a zero price | `order/models.py` `receive_line_items`, `order/serializers.py` `validate_barcode` at 1.7.8, and `sequence_receive*` recordings | None     |
| Create stock, linked to the order | The create the app already has, with two more fields                                                                                     | The order shows nothing received                                         | `stock/serializers.py`, `stock/api.py` at 1.7.8, and the `sequence_stock_create_on_order` recording                            | None     |
| Copy the importer's calls         | None beyond the option above                                                                                                             | Sends a read-only field, and merges lines of the same supplier part      | `stockimport.py`, `docs/InvenTree API.yaml`                                                                                    | None     |

Both of the first two are built, since the batch chooses. The third is rejected.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-batch-settings`: the disabled controls become settings.
- `capture-inference-preferences`: what Auto means for an order that is sent.
- `review-records`: a supplier drafted in Capture can be chosen for a Part.
- `processing-match`: a placeholder number never identifies a Part.
- `approval-preparation`: the order in the plan, and what stops or warns.
- `apply-execution`: the new writes, and how each settles.
- `changes-commit`: the order in What will change and Added.
- `inventory-target-protection`: the new reads and sends.

## Impact and dependencies

Contracts, the intake server's capture, review, execution and inventory modules, the test fake, and the frontend's Capture, Review and Changes pages. Migrations widen the checks on operations, record identities, conflicts, recoveries and record files, and keep the lot's supplier part choice, each record file's purpose and the archive's list. No existing row becomes unreadable, no new permission is needed, and a designated server stays designated ([D1](design.md#d1-extend-plan-version-5)).

## Open decisions and assumptions

None block the plan. These are my choices, for Mitch to change:

- A batch that turns the order on starts with **Receive** and **Link without a line**.
- With **Link only**, the order stays Pending, as the importer leaves it.
- The import archive is on by default and can be left out for each round.
