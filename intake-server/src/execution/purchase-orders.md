# Writing a purchase order

**Purpose** — Check what a round may write to its purchase order, what it reads first, and how each write is settled.

**Include** — The order, its note, lines, issue and completion, and stock received on it or linked to it.

**Exclude** — Use [purchase orders in preparation](../review/purchase-order/README.md) for how the order is planned, [effect rules](effects.md) for what every write shares, and [claims](claims.md) for what a later round may make again.

## The steps

`purchaseOrder` in a `/5` plan says what the round does with the batch's one order (`effects/purchase-order-plan.ts`). Its steps run in this order, each only when the round needs it:

1. `create_order`, then `order_note` with the batch's order notes.
2. `create_order_line`, one for each lot whose line isn't there. No lot is received until each has settled.
3. `issue_order`, which places the order. InvenTree receives nothing on one that isn't placed.
4. Each lot's `create_stock`. With **receive** it sends the receipt of the lot's line. With **link** it creates stock that names the order.
5. `complete_order`, when the operator said this is the order's last round. It waits for every lot the round receives.

A received item has its barcode from the start, so it has no `link_stock_barcode` step. Its tags, note and photos wait for the receipt alone.

## The app's own keys

InvenTree takes the same create twice, so each write that adds something carries a key InvenTree can be asked for. The step looks for its key just before it sends, and again after any reply that doesn't confirm it.

| Write   | Key                                 | When one is found                                                                               |
| ------- | ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| Order   | The batch's tag                     | One is ours. Several settle as `order_not_unique`, and one with other values as `order_differs` |
| Line    | `reference`, from the lot's barcode | An equal one is ours. Any other, or several, settle as `order_line_differs`                     |
| Receipt | The lot's barcode                   | An item on this order is ours. Any other record settles as `attribution_key_taken`              |

Each search reads every page, and one it can't finish sends nothing. A record found before the first send is confirmed by that read, with no request sent (`recordFoundEffect`).

## What is read just before a write

Someone can change the order in InvenTree after approval, so `effects/order-gate.service.ts` reads again:

- **Before a line:** the order. It must have the planned supplier and still take lines.
- **Before linked stock:** the order, and the lot's line if it has one, with nothing received on it.
- **Before a receipt, the first or a second:** the order, which must be placed. Then the lot's line, whether a Part this round made is virtual, and the settings. InvenTree marks a virtual Part's line received and makes no stock.
- **Before an issue or completion:** the order's status.

The settings stop a receipt with `order_settings_changed` in two cases. InvenTree would complete the order when the plan leaves it open or a line is missing, or would convert the lot's price.

A change found is a conflict against that read. Nothing is sent, and the rest of the run goes on without what needs it. A read that says nothing stops the run. An issue or completion sent again also needs the planned supplier.

These reads and the write are separate requests, so a change can land between them. InvenTree then refuses the write, or does what was approved to an order someone has just changed.

## How each write settles

- **Order.** Its reply confirms it. A lost one is looked for by its tag. While none is found it stays unknown and takes [the operator's answer](effects.md#a-refused-write-and-a-create-with-no-retained-record).
- **Note.** As a stock note.
- **Line.** A refused or lost one is looked for among the order's lines. A refused one that isn't there was never made. A lost one that isn't there takes the operator's answer.
- **Issue and completion.** The reply proves nothing. The order's status does, whoever moved it. An order still where it was is offered one more send, and then **leave as it is**. Any other status settles the step as `order_status_changed`.
- **Receipt.** Its reply confirms it when it holds the whole item. Otherwise the lot's barcode is scanned, then its line is read:
  - An item found with the barcode confirms it, even if some has been used since. It must be on this order, or be of the lot's Part and on none once this order was deleted: InvenTree keeps the item and clears its order.
  - An untouched line means nothing was received. The same receipt can be sent once more, which InvenTree refuses if the first one landed after all. After that, and five minutes from the last send, it can be settled as not received.
  - A second send that the reads above stop settles with their reason, once five minutes have passed since the first. Until then it stays unknown, because the first may still land.
  - A deleted line, alone or with its order, settles it as `order_line_differs`.
  - A line with something received, and no item with the barcode, is somebody else's receipt. The lot settles as `order_line_received`.
- **A deleted order** takes its lines with it, so an unknown line, issue or completion ends as `own_record_missing`, or a refused line as `create_not_made`. A step not sent yet is ruled out.
- **A check of a confirmed order** compares its supplier alone, since its number, date and tags are the operator's to change. An unknown order the operator names must also have the batch's tag, number and date.

`effects/order-recovery.ts` gives the one recovery each unknown step offers, from `OrderFacts`. Review's offer, recovery selection, the journal and apply all ask it.

| Fact          | Meaning                                          | Set by                                                 | Cleared by            | Read by                                        |
| ------------- | ------------------------------------------------ | ------------------------------------------------------ | --------------------- | ---------------------------------------------- |
| `sentAt`      | When the latest send was made                    | Each send that may have reached InvenTree              | Never, but moves on   | The five-minute wait of a receipt              |
| `resent`      | The step was sent a second time                  | A send under `resend_receive` or `resend_order_action` | Never                 | Every offer, so there is at most one resend    |
| `refused`     | Every send was answered 400                      | The results of the sends                               | A send with no answer | Whether a line that isn't there was never made |
| `unchangedBy` | The check that found the latest send did nothing | A check made after that send                           | A later send or check | A resend, and each way to end the step         |

None is stored. `effects/order-facts.service.ts` works them out from the journal in the order it was written.

## What a failed step rules out

An order that wasn't made rules out everything on it. A line that wasn't made rules out its own lot. The order is still issued while one lot to be received has its line. An issue that wasn't done rules out the receipts. Any receipt that ends without its stock rules out the completion, so the order stays open.

Each lot ruled out can be prepared again. So can a lot whose receipt was sent and then found to have made nothing (`receivedNothing`). A lot that ends as `order_line_received` or `attribution_key_taken` can't, because its stock may exist.

An order can be prepared again after it ended as `order_differs` or `order_not_unique`, even one that was sent: once someone puts it right in InvenTree, the next round finds it by its tag. One the operator kept as found isn't used again, and lets Batch settings start another.

A note rules out nothing. It goes again only with a new order.

`src/execution/apply.service.purchase-order-sequence.integration.test.ts` changes the order, loses replies and stops the runner between any two requests of a round. Add an event there for anything new that can happen to an order.
