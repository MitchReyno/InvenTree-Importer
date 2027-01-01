# Purchase orders in preparation

**Purpose** — Say how a batch's purchase order is read, planned, checked again at approval, and kept as it was made.

**Include** — Who decides what, what is kept and what makes it stale.

**Exclude** — [Writing a purchase order](../../execution/purchase-orders.md) covers the plan's steps, and the change's design why each rule was chosen.

## One order for a batch

The settings hold a `draft_id`. Every round with it adds to one order, found through the claim on its create step (`claimsReader.orders`), never by its number. Turning the setting off keeps the ID, and an order that ended needs a new one.

Batch settings offers one where the app's writer can add orders (`apply-target.service.ts`). A setting kept from elsewhere can be turned off. An app with no writer prepares nothing, with an order or without (`unsupported_capability`).

## Preparation

1. `askedRound` runs in the first transaction. It gives what the batch asks for (`order-request.ts`), which lots are on the order (those that follow the batch's supplier or name it), and the part numbers each has.
2. `readOrder` reads InvenTree outside the locks: the settings, the order and its lines, the Parts and their supplier parts, and orders with the same number. Any read that fails stops the preparation.
3. The last transaction works `askedRound` out again. A difference makes the preparation stale.
4. `planOrder` is a pure function of the request, the reading and the plan's own lines. It gives the plan, what the page shows, or the issues that stop it. It runs only when nothing else stops the round.

## Which supplier part a lot was bought as

`decideSupplierPart` (`lot-supplier-part.ts`) settles it from the lot's own number, or from what the operator said in Records, for a preparation and for Records alike. `GET /api/v1/batches/:id/lots/:lot_id/bought-as` (`lot-bought-as.service.ts`) prepares that one lot in a read and gives what it goes on the order as and the supplier parts it could be. It decides as if every lot of the Part that InvenTree doesn't have yet were prepared together.

Capture keeps the answer with the Part, supplier and numbers it was given for (`capture/bought-as.service.ts`), and it counts only while all three are the same. One that the Part no longer has is asked about again. The lots of a split keep it, and so does a merge of lots that agree, but it counts only once the new lot has the same numbers. Choosing one InvenTree has settles a confirmed number that InvenTree can no longer take.

A placeholder number identifies nothing. Match never searches for it, and every page shows it with `shownSku`.

## What is kept

`manual_order_reading` holds the request, the numbers, the reading and whether this round finishes the order, with a digest. Approval works out the request and numbers again and refuses as stale if they differ, then plans from the kept reading. A lot added to the batch since changes only warnings, with one exception. If it shares a selected lot's new Part, that Part's number no longer says which lot it is, so the preparation is stale.

A preparation that looked at no order has no row.

When the round writes to the order, `evidence-archive.service.ts` also plans [its archive](../../execution/record-files.md#the-import-archive), unless the operator left it out. The page shows what it holds, what it leaves out and whether the order has it already. Approval refuses when a listed file was removed since.

## What a round's page says of its order

`round-order.service.ts` gives the order's number, what became of the step that makes it, and its status when the round last read it, with the time. All of it comes from the round's own journal, so opening the page asks InvenTree nothing.

## Settings of an order already made

From the approval of a round that makes the order, its supplier, number and date can't change, and it can't be left, until InvenTree shows that it was cancelled, lost, returned or deleted. An order InvenTree refused holds nothing. One with no known ID can't be left, because nothing can say what became of it.
