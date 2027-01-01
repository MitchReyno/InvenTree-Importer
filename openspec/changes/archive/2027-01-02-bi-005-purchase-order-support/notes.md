# Implementation notes

## What 1.7.8 does

Recorded on 2026-12-29 from the local InvenTree 1.7.8, on records made for it and removed afterwards. The files are the `*order*` and `sequence_receive*` ones in `intake-server/tests/fixtures/inventree-1.7.8/`. `intake-server/src/inventory/inventree-1.7.8-order-recordings.test.ts` pins each fact.

**As the plan read it from the source**

| Fact                                                                                                                | Recording                                                                            |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| An order keeps its supplier number, date, currency and tag, and InvenTree numbers it                                | `sequence_order_create`                                                              |
| A tag finds its order exactly, apart from letter case                                                               | `sequence_order_lookup`                                                              |
| Lines of one supplier part merge unless told not to. The merged line keeps the first one's reference                | `sequence_order_line_merged`                                                         |
| Issue and complete are refused when repeated or in the wrong state, and the refusal gives the status                | `sequence_order_issue`, `sequence_order_complete`, `sequence_order_complete_pending` |
| A completed order can't be issued or held again                                                                     | `sequence_order_complete`                                                            |
| Two orders can share a supplier number                                                                              | `sequence_order_duplicate`                                                           |
| An order's date can't be changed. The edit is answered 200 and ignored                                              | `sequence_order_edit`                                                                |
| A receive needs a Placed order and a location                                                                       | `sequence_order_issue`, `sequence_receive`                                           |
| The same key is refused, and nothing more is received                                                               | `sequence_receive`                                                                   |
| **Two receives with one key at the same moment make one item**                                                      | `sequence_receive_twice_at_once`                                                     |
| A line can be received past its quantity under another key                                                          | `sequence_receive`                                                                   |
| A receive counts packs, drops a zero price, uses the supplier part's packaging and makes nothing for a virtual Part | `sequence_receive_values`                                                            |
| Automatic completion ends the order with its last receive                                                           | `sequence_order_auto_complete`                                                       |
| Stock can name an order without raising the received count of its line                                              | `sequence_stock_create_on_order`                                                     |
| Both tokens can read the settings                                                                                   | `sequence_order_settings`                                                            |

**New, and now in the plan**

| Fact                                                                                                                                                                    | What changed                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Text read as HTML is refused in an order's description and supplier number: a tag, an entity, `<` before a letter, a no-break space. Other uses of `<` and `&` are kept | D3: uses `storedText` and `readsAsHtml`, and stops a number that can't be sent |
| A duplicate has the tag and number only when the request sends them. InvenTree's page does send them                                                                    | D2: a duplicate made there shares both                                         |
| An edit of a line must name its supplier part                                                                                                                           | D4: one more reason not to edit lines                                          |
| A cancelled order still takes a line                                                                                                                                    | D4: the app reads the order first                                              |
| Asking for a deleted order's lines answers 400, and its own read 404                                                                                                    | D4: the order is read before its lines                                         |
| A create echoes a quantity it then rounds to 5 decimals                                                                                                                 | D4: a line is compared by a read                                               |
| A line with no price gets InvenTree's default currency                                                                                                                  | D4: that currency isn't compared                                               |
| A lost race for a barcode is worded differently, under `non_field_errors`                                                                                               | D5 gives both wordings                                                         |
| A received line can't be deleted, even by an admin                                                                                                                      | None. The app never deletes one                                                |
| A tag over 100 characters gets a 500, as BI-085 found                                                                                                                   | None. The app's tag has 36 characters                                          |

**Read from the source only**

- InvenTree's Duplicate form fills in the order's fields and tags (`PurchaseOrderDetail.tsx`, `PurchaseOrderForms.tsx` and `ApiForm.tsx`). The recorded request was built from that, and not captured from a browser. It also sends the date, which the form doesn't, so a real duplicate is dated the day it is made.
- An edit of a line must name its order as well as its supplier part. Only the refusal for the supplier part is recorded.
- `PURCHASEORDER_AUTO_COMPLETE` is on by default.
- A receive is the only request that raises a line's received count. `received` is read-only on the line.
- An edit of a line that leaves out `auto_pricing` reprices it when its supplier part has price breaks (`order/api.py` `perform_update`). The recorded one had none, and kept its price.
- `PURCHASEORDER_EDIT_COMPLETED_ORDERS`, off by default, lets a completed order take lines. It was off throughout.
- A deleted order's number is used again, since the next number follows the highest one there is.

**Not shown**

- A 400 to a line that InvenTree had stored. None of the five recorded had. The source saves the line and the order apart, so D4 still reads the lines after one.
- Two receives of one line sent by different users, and any plugin.
- A missing permission. The local writer holds every role, so only the reader was refused. Read from the source, orders, lines and order actions need `purchase_order.add`, and an order's note and file need `purchase_order.change`. `WRITE_ROLES` in `intake-server/src/access/manifest.ts` already asks for both.

## Departures

- Task 1 ran on the existing local InvenTree, as Mitch chose, and not on a throwaway one. Its settings and record counts matched the start afterwards. Its internal record IDs have moved on.

- Task 2 leaves `RECORD_FILE_MODELS` alone. Adding an order there would let a provenance file be planned that the database refuses.

- The transport can also read one order line by its primary key. The step that confirms any created record reads it back that way. The spec now says so.

- **Task 3 is split.** The choice between a Part's supplier parts and the placeholder rule do nothing until an order is planned, so they move to a new task 9, delivered by PR-I after task 4. PR-C is only the new supplier, which fixes #1529 by itself.

- **A new supplier outlives the settings that added it.** The settings page sends only what it uses, so changing the supplier would have removed the one a Part names. The server now keeps it. The spec says so.

- **A picker still marks a made supplier as new.** Its record and the Part's say created. Pickers do the same for a manufacturer, so the spec now asks for it only of the records.

- **Received lots keep their stock line in the plan.** `purchaseOrder` names them as received, so Match, approval and the claims read every lot the same way. The step that makes the stock differs.

- **The round's settings are asked for twice, and read once.** Preparation reads InvenTree outside the locks, then works out again what the batch asks for. Approval plans from the kept reading. So a lot added to the batch since doesn't make it stale, unless it shares a selected lot's new Part, and whether the round finishes the order is kept as it was chosen.

- **An order found by its tag** keeps its create step, which takes it up at apply. It has to match the supplier, number and date. One whose ID is known has to match only the supplier, since InvenTree lets people change the rest.

- **An order is planned only when nothing else stops the round.** Its messages would otherwise be about lots that aren't going anywhere.

- **A lot with a received line says only that.** Whatever else is wrong with it doesn't matter until someone has looked.

- **An approved order with no known ID can't be left.** Nothing says what became of it. Its round's page settles that first.

- **A read takes at most five seconds,** as every read of InvenTree does, within the preparation's thirty.

- **A supplier part made up for a Part InvenTree has** is planned as an addition, and its provenance says its number was not recorded.

- **What a deployment can do comes first.** One without the `purchase_order` gate gets `order_unavailable`, and `executeRun` refuses any plan with an order until task 5.

- **The browser journey moves to PR-H.** The journeys run against the built app, which refuses an order until the switch is on. PR-F tests the whole page flow in `App.purchase-order.feature.test.tsx` instead, and task 8.5 adds the journey.

- **The connection check's reply changed too.** Whether a batch can ask for an order is also in the answer to `POST /connection-status/check`, so PR-F raises the client level as well as the read level.

- **A round's page says what it last read of the order**, with the time, from its own journal. It never asks InvenTree when a page opens.

- **Batch settings shows an order that is on wherever the app writes**, so it can be turned off. The server takes that save only with the order settings hook, which reads whether the order ended. Without it, every save with an order is refused, and no batch can have one. PR-H passes the hook always, whatever the switch says.

- **The archive's zip is written by the app itself**, so its bytes can't change with a package. D12 has the comparison. The plan's second archive, for a build that made other bytes, has no case left and is gone.

- **An archive holds originals only.** Crops are cut from them, and go on the records.

- **The plan names the archive's list whenever the operator wants one**, even when the order has it already. Only the check just before the send decides, since an earlier round's archive may still be on its way.

- **A round that only links stock to an order that is already complete attaches nothing to it**, as for provenance files.

- **`sendOrderFile` is removed.** Task 2 added it for the archive, which goes with the provenance files' own send.

- **The choice names what it was made for in full.** The design said the lot's Part and number. The row also holds the supplier, and every number a label gave, since adding one can change which was meant.

- **Records asks the server what a lot goes on as.** The page could not work it out from the records, because it depends on supplier parts that only InvenTree has. The read prepares the lot alone, by the rules a preparation uses, and keeps nothing.

- **A choice of one InvenTree has settles a confirmed number only while InvenTree has another from that supplier.** If the chosen one has gone, the lot is asked about again, whatever its numbers match.

- **Records answers for every lot of the Part prepared together.** A number that another lot adds is offered, and said to be that lot's. Prepared without that lot, a choice of it stops with a message that says so.

- **A lot in a round isn't asked about,** since its line is already planned or made.

- **Older effects versions, 2027-01-02.** [BI-011](../2027-01-02-bi-011-remove-unused-legacy-code/), as it was archived, took the removed effects versions and the media plan out of three requirements here: "Target effect capability gating", "Target semantic read allowlist" and "Apply unknown outcomes block further creates". The purchase order wording is unchanged.

## Open items

- **Introduced:** #1895, Batch settings doesn't say that a read-only app can't make an order that is already on. Left because such an app can't add anything, so preparation stops for every batch, and it takes a change of the app's setup. #1666 introduced it.
- **Pre-existing:** #1896, the `order_unavailable` message can no longer be shown to anyone. #1854 removed the case it was for.

\#1378 and #1603, listed here earlier, are fixed.

Limits that stay, each by decision and none a defect:

- An order made outside the app can't be added to. Owner: [receive-against-existing-orders](../../receive-against-existing-orders/README.md).
- Extra costs aren't on the order (design, risks).
- An order line's price, more than one currency and packs aren't covered by the qualification. Single requests with each were recorded on a real InvenTree. The [execution architecture](../../../../intake-server/src/execution/ARCHITECTURE.md) lists them as not qualified.
- An archive that someone deletes in InvenTree isn't sent again until the evidence changes.
- An issue that did nothing twice and was left as it is isn't marked as able to go again, though the next round plans it.

## Review rounds

**PR-A, own pass before round 1.** Tried to break the corrections against the recordings.

- InvenTree rounds a quantity and a price without saying so, which could make a correct line look edited. It can't: Capture refuses a price over 6 decimals, and D9 stops a pack that doesn't divide exactly.
- An HTML tag in the supplier number was read from the source and not recorded. Recorded it, along with a plain `<`, which is kept.
- The local writer holds every role. Read each request's permission in the source and compared it with `WRITE_ROLES`.

**Round 1 (`60727dfe3`, Claude Opus 5.6).** Five blocking findings, all right, and four minor ones. Every case was recorded again in one run, so all files come from one state of the server.

- The notes said a duplicate never copies the tag. InvenTree's page does copy it. Recorded and corrected.
- The linked stock creates ran before the order had a line, so they couldn't show that its line stays as it was. The line now comes first.
- One file joined two runs, with two orders holding one number. No number is now held by two orders in any file.
- A test named the refused field and didn't check it. This and the other weak checks are now exact.
- The design said everything not recorded was marked, and it wasn't. Most of those cases are now recorded, and the rest are listed above.
- Minor: D3 had lost the rule for stored text, completing a Pending order was refused for its lines and not its state, and the setting that unlocks completed orders wasn't named. All fixed.
- Found while recording: D4 said any edit overwrites a line's price. It does only with price breaks.

**Own pass before round 2.** Read every changed statement against the new files. Checked by script that no order number is held by two orders across them, and that the refused texts are those `storedText` or `readsAsHtml` catches.

**Round 2 (`9619546c5`, Claude Opus 5.6).** Nothing blocks, and every round 1 finding is resolved. Three minor points on wording, fixed in the text: the page's duplicate form has no date, only half of what an edited line must name is recorded, and two facts were missing from the source-only list.

**PR-B, own pass before round 1.** Tried to get each send to do something the spec forbids, and to find where the fake is kinder than the server.

- The transport could read a line by its key, and neither the spec nor the fake knew that read. Both now do.
- A received item's serial number is empty text, and a created item's is null. The replay caught the fake giving null to both.
- The fake starts with automatic completion on, as InvenTree does. A test that forgets the setting sees the order close.
- Two refusals at once, two lines in one receipt and an entity without its semicolon were never recorded, so each gets a 501.
- The `/5` manifests are compared field by field in `effects-capability.test.ts`, by a test this change leaves alone, so their digests are the same.
- Stock notes and order notes share one table. The delete of an item's notes now names its model, so an order with the same key keeps its own.
- The test of the gating table left out four of the fifth version's kinds, this one among them. It now checks every kind.

**Round 1 (`ece6afa29`, Claude Opus 5.6).** Nothing in the app's code blocks. All findings were right and are fixed.

- A test helper was copied into three more files. The tests now share one, and two older copies are gone as well.
- A sentence above said a test file hadn't changed when it had.
- The fake could word a refused barcode in only one of InvenTree's two ways. The `order_receive_raced` fault gives the other, and task 5 now names both.
- Minor: an import in two parts, a comment on the order of a list, and a date in year 0.
- Not changed: a description with half of a surrogate pair passes the check all stored text shares. Normal input can't hold one.

**Round 2 (`9b6757744`, the same reviewer).** Nothing blocks. With the new fault, a repeat of the receipt that completed an order was refused for the order's status. InvenTree loaded the order before that receipt, so it refuses the barcode instead. Fixed, with a test. The commit's impact record says a fault clears itself after one request. It doesn't; each test clears it first.

**PR-C, own pass before round 1.** Walked the whole flow in a browser on the fake InvenTree, at 1440 and 390 px, and tried to lose, double or misplace a new supplier.

- An existing Part's new supplier was refused in a batch with no catalogue draft, since the server only asked whether it may create records when there was one. It now asks for a new supplier too.
- Kept suppliers counted towards nothing, so a batch could pass its limit of 16 new records and then fail to load. A save over the limit is refused.
- After a round made the supplier, its record still said to change it in Capture. It no longer does.
- A round can now make several suppliers, and Added called them all "Create new supplier company". Each now has its name.
- Typing the name of a supplier the batch still holds made a second one, which stops the preparation. It now chooses the one held, which is also how one that only Parts use is edited.
- The plan digest tests pass unchanged, so a plan without such a supplier keeps its bytes.
- Not changed: a browser page left open from an older build can't read a batch once a Part names a new supplier, as with new categories and manufacturers. It needs a reload.

**Round 1 (`3ea17308a`, a fresh Opus reviewer).** No way found to write a supplier twice, to the wrong record or without approval. One finding met the bar, and all five are fixed, each but the wording with a test.

- **Fixed, met the bar:** a supplier that only an existing Part's supplier part names was kept and made, but Records didn't list it and no other Part could choose it. Those choices aren't in the batch snapshot, so the rule missed them. The pickers now offer every new supplier the batch has, and Records also counts those choices.
- **Fixed:** a supplier only Parts name that couldn't be used again stopped the whole request, naming neither it nor a lot. It is now an issue on a lot that needs it.
- **Fixed:** such a supplier from an earlier round, later found missing, held every line's stock. Each supplier part create reads its company first, so stock no longer checks it.
- **Fixed, wording:** "draft a new one" can't be followed for a supplier, because typing its name finds the same draft. It says to choose another. A name taken by a new supplier no longer says it is in Batch settings, where it may not be.
- **Taken from `main` (#1597):** a new supplier's text is planned, and compared in Records, as InvenTree stores it, whichever way it is named. The refusal of its text says "that Parts use" when it isn't in the settings.
- **Checked before round 2:** every reader of `refused`, of the supplier lists and of `reusedRecordsUsable`. Limiting the repeated-name check to suppliers still to be made would have missed a twin of one a made Part names, so it still covers all of them.

**Round 2 (`6c1c5e741`, the same reviewer).** Nothing blocks. Three small findings, all from this change and all fixed.

- The issue for a supplier that can't be used again could name a lot whose Part an earlier round had already made. It now names the first lot that needs the supplier, by the same rule as the one for a deleted record.
- `effects.md` still said stock waits for every reused supplier.
- That issue had no link. It opens the Part that chose the supplier.

**Round 3 (`93eb56a28`, the same reviewer).** Nothing new.

**PR-D, own pass before round 1.** Read every new file against the spec's scenarios, and tried to get an order planned twice, planned from something InvenTree no longer shows, or planned with a lot in the wrong place.

- **Fixed:** every read of an order was refused, because each was given the whole of the preparation's time and the transport allows five seconds.
- **Fixed:** a new order was stopped by the number of one that was lost or returned, though the app had just said to start a new one. Only cancelled orders were left out. One rule now says which orders have ended.
- **Fixed:** the prepare route dropped the reader of orders, so every order would have been unavailable outside the tests.
- **Fixed in the fake:** its supplier parts had no pack and its Parts didn't say whether they are virtual. Both are in the recordings.
- **Fixed:** the new table had no owner in the server's table map, and the reading's error wasn't one of the server's own kind. The policy tests for each package say so.
- **Readers checked:** the search for a lost stock item reads every kept read of a preparation, and takes only stock reads from them. A lot's receipts and the catalogue's are asked for by kind, so an order's reads don't reach them.
- **Checked, right as it is:** two windows approving a first round, since the second finds the first one's claim. An order deleted, completed, put on hold or copied between rounds. A line received by hand, then the lot split, linked, moved to another supplier or prepared with the setting off. A lot added to the batch between preparation and approval. A Part shared by lots with different numbers.
- **Not covered here:** a change in InvenTree between approval and the writes. Task 5 reads the order again before each.

**Round 1 (`2f8173684`, a fresh Opus reviewer).** No way found to plan a second order or line, or to change a plan without an order. Two findings met the bar. All seven are fixed.

- **Fixed, met the bar:** two lots with separate proposals for one Part in InvenTree, neither with a number, made preparation fail with no reason. One made-up number was kept for the Part, but each lot named the step of its own proposal. The first lot's now makes it for all.
- **Fixed, met the bar:** a lot whose supplier is unknown went on the order with nothing said. A merge of lots from two suppliers makes one. Only a lot that follows the batch's supplier or names it is on the order now, and the rest are named.
- **Fixed, minor:** the guides said a lot added since never makes a preparation stale. One that shares a selected lot's new Part does.
- **Fixed, minor:** a number over 100 characters, kept from before this change, was searched for first, and the message blamed the reading. It now says the number can't be used.
- **Fixed, small:** a round with no lot on the order said that no order existed. What Research found counted as the supplier's number, though nothing says whose it is. The batch's orders were compared in the order the database gave them.
- **Checked before round 2:** the other values planned once for several lots. A new Part's placeholder and an addition chosen in Records are looked up by the Part, not by the lot's proposal. Nothing else in Review or apply reads a lot's own supplier. Search also reads the batch's, and only when it is set.

**Round 2 (`affa261c8`, the same reviewer).** Nothing blocks, and every round 1 finding is resolved.

- **Fixed, minor, from the round 1 fix:** a lot left for later whose supplier is unknown no longer counted as one still to add. So the order was offered as finished, and nothing warned that it would close without the lot. Whether a lot is on the order now and whether it could still be are now told apart. A lot marked No supplier, or with another one, is the only kind that never comes back.
- **Fixed, small:** two comments still named only lots of another supplier.
- **For task 5:** no integration test prepares a second round of an order that exists, because nothing makes one yet.

**PR-E, own pass before round 1.** Read each write against D11, and tried to get a second order, line or item, a write to an order someone had changed, or a step with no way to end.

- **Fixed:** a received lot's photo was never sent. The upload waited for the lot's barcode link, and a received item has none. It now waits for whatever steps it names. Tags and notes already did.
- **Fixed:** a round that wrote to an order, and to each of the five other kinds of record, failed to prepare. The count of provenance files allowed five kinds. The limit is now the number of kinds.
- **Fixed:** the pages didn't say that an order's note goes again when the order was never made. It now goes with the order.
- **Departure:** the seeded test has no split or excluded lot. Both happen in Capture, which an approved round never reads. Preparation's tests cover them.
- **Departure:** `apply-purchase-order` has only its server side in the register, since a flow's page side must arrive with its test. PR-F adds it.
- **Limit for PR-F:** a later round that only links stock to an order an earlier round made doesn't name the order when InvenTree deleted it. The lot says that its Part, or a location it needs, has gone. PR-F owns the pages' words for orders.
- **Accepted:** an issue that did nothing twice, and was left as it is, isn't marked as able to go again, though the next round does plan it. Its lots are.

**PR-E, round 1** (`395a67f8d`, a fresh Claude Opus 5.6 reviewer). One finding blocked. All seven were introduced here and are fixed.

- **Blocking:** checking an order the app made always said it had changed, because InvenTree leaves tags out of a plain read. Later rounds were then blocked. A check now asks for the tags, and compares only the supplier once the order is known to be ours.
- **A second receipt skipped the reads a first one makes.** It could then be received on a changed line, or complete an order meant to stay open. It now makes them all. One they stop ends with the reason, and its lot can be prepared again.
- Checking an order or line that was found, not sent, failed each time.
- A receipt that landed was called someone else's when its order was then deleted.
- A provenance file and the page said this round made an order it had only found.
- A create that stopped after its reply named a record left what needed it waiting.
- Two sentences of the guide were wrong about a lost receipt.

**Own pass before round 2.** Listed every reader of `neverMade`, `saidNotMade`, `createIntentId` and `replyRules`, and looked for what the fixes break.

- **Fixed:** a line, Part or supplier part that a check found changed could never be read again before a second receipt, so that receipt could never end.
- **Fixed:** a lot freed by a stopped second receipt could be split, which loses the link to what was sent. It is now refused as after "not received".
- **Fixed in the seeded test:** a run that stopped just as it finished kept the batch. The runner frees it, and the test now does too.
- The seeded test now checks confirmed steps, renames the order, stops most rounds just before a receipt, and changes InvenTree between choosing a second one and sending it.
- **Departure:** its seven fixed seeds no longer require linked stock or a refused line. Longer searches reach linked stock, and each has its own tests.

**PR-E, round 2** (`752d95ed1`, the same reviewer). All seven fixes hold. Two new findings, both introduced here.

- **Blocking, fixed:** an order whose reply was lost, and which someone then edited or copied, was later called deleted. Putting it right as the page asks never helped, and the only way on was a second order. Its claim is now released, so the next round finds it by its tag.
- **For PR-F:** a second receipt stopped within five minutes of the first says nothing about why, or that it can be ended later. The step is right to wait. PR-F owns the pages' words for orders.

**Own pass before round 3.** The fault was one rule read two ways: a step that was sent and then stopped was taken to mean "deleted". Listed every reader of that outcome, and every kind and reason that gives it.

- **Fixed:** an order the operator kept as found could be neither added to nor left. Batch settings now lets go of it, and preparing says why it isn't used.
- **Fixed:** a lot whose lost receipt found its line received, or its barcode taken, was said to be added and then deleted. It now says that its stock may be there.
- **Fixed in the tests:** both order promises are also checked for an order that was sent. The seeded test loses more order creates, then has someone rename or copy the order, and put it right before the next round. CI runs a fixed list of seeds, since no short run of them reaches every outcome.
- **For PR-F:** a lot ruled out by an order kept as found is told to choose another record. For an order that means starting a new one.

**PR-E, round 3** (`42241b0c1` and the merge of `main`, `dc6457065`, the same reviewer). Nothing blocking. Round 2's fix held under two longer sequences. Three small findings, all introduced here.

- **Fixed:** after an order was deleted, or kept as found, and the batch's settings then changed, preparing said to set them back, which couldn't help. It now says what became of the order and how to start another.
- **Fixed:** a code comment and the guide misdescribed a step that was sent and then stopped.
- **For PR-F:** Review and Records still say "already added" of a lot whose lost receipt can't be told apart from one received by hand. It is right to hold the lot.

**PR-E, CI.** Three new unit files were over the speed budget. Nothing in them stands out: each in-memory round costs about 100 ms of query building, and they run up to 15. They are split by topic, with their shared steps in `tests/support/order-changes.ts`.

**PR-F, before round 1.** What the PRs before left to these pages is done:

- each refused save has words, and what was changed is put back;
- What will change draws the order and its lines;
- a second receipt that waits says why, and when it can be ended;
- a lot ruled out by an order kept as found is told to start a new one;
- a lot whose receipt can't be told from another's is said to be possibly in InvenTree, not added;
- a round that only links stock names the order that was deleted.

My own pass read each page against the server's rules for the same setting, looked for readers of the changed state, and tried each control twice and in the wrong order. It found and fixed:

- an order that ended, turned off and on again before the first save was answered, kept its old ID and was refused;
- a number that is too long, once the order was turned off, stayed hidden and stopped every other setting from saving. It goes back to the saved one;
- an order that was on couldn't be turned off where the app can't make one, though the refusal said to;
- the round's order read the execution journal's tables from Review. Execution now has a service for it (`effects/order-last-read.service.ts`);
- ticking a lot or This finishes the order by keyboard lost the focus, since the box was disabled while the page prepared again. The lots' boxes did so before this change;
- a doubled comma in what a lot says when its order was deleted.

**PR-F, round 1** (`6f5ad8beb`, a fresh Claude Opus 5.6 reviewer). Four blocking findings and seven minor ones, all right. All introduced here, apart from the parts marked #1611. All fixed:

- **Blocking:** a round that left its order open went on saying so after a later round finished it. Only the round that read the order last says how it was left, and in the past tense.
- **Blocking:** a round with none of its lots on the order was shown making a new one. The preview always describes an order (#1611), so the page now looks at its lots.
- **Blocking:** an order that InvenTree completes by itself was said to stay open. The warning was also missing when no lots remain (#1611).
- **Blocking:** an order cancelled in InvenTree, which no round had read since, was refused with no reason when turned off and on quickly. That refusal now starts another order. This is the second case of the class my own pass found, a decision made on what the page last read. The rule is now that the server's answer decides, and the page's read only saves a trip.
- Any 404 was read as a deletion. Only InvenTree's own reply is, by the rule every other step uses.
- A refused order setting also put back the choices beside it. Only what was refused goes back.
- Text being typed when another window approved the round was shown as what the order was made with. It goes back to the saved value.
- What will change gave an order InvenTree has the number and date from the settings.
- The choice to leave an order open was lost on a reload, and followed the operator to another selection.
- The feature test's replies weren't ones the server sends. They now follow a real round's.
- The note above said an order can always be turned off. It now says what that needs, and task 8.3 does it.

**My own pass before round 2.** Searched each rule's other readers: every place that turns a 404 into a deletion, every use of an order's last read and of `order_plan`, and every sentence that says an order is or stays open. Then followed the new settings code through a save already on its way when the round is approved elsewhere, a refusal that arrives after another change, and an order that hasn't ended. The server's answer settles each. Found and fixed: a round with none of its lots on the order still listed the order's outstanding lines.

**PR-F, round 2** (`4401d090e`, the same reviewer). Nothing blocking, one minor finding and three nits. All introduced here, apart from the part marked #1611. All fixed:

- A new supplier being edited when another window approved the round wasn't put back. A cleared name then held every later save, out of sight, and a renamed one was saved. The page now puts the supplier's saved draft back with it. The server compared only the draft's ID (#1611), so a rename sent before the page read the round was kept. It now compares the name too.
- A comment had moved off its function, D10 still said the closing warning needs lots to remain, and the feature test's round left out three empty lists the server always sends.

**My own pass after round 2.** Searched each reader of the supplier's draft and of `changedOrderFields`. Tried a rename with only spaces added, one of a draft's other fields, a form that holds another draft such as a location, a refusal of the rename, and a batch with an existing supplier or none. `main` had taken client level 14, so this PR takes 15.

**PR-F, round 3** (`1b95f47f6`, the same reviewer). Nothing blocking, and one nit from the round 2 fix, fixed: the supplier's draft was put back at the end of the list, which the save queue took for a change. It goes back in its own place. The list's other readers find a draft by its ID.

**Merging `main` after round 4.** It had taken read level 24, so this PR takes 25. It also shows a record as gone once any round, or the pass that attaches files, finds it deleted. An order's last read follows the same rule across rounds, but doesn't count that pass's read. Until it does, a round can show an order's status as it was just before the pass found it deleted, with the time of the older read. PR-G changes that pass, so task 7.4 does it. Nothing reaches it before PR-H.

**PR-G, own pass before round 1.** Read every reader of a record's latest file, of the files due, and of the sender's result, and tried to break each part.

- **Fixed:** no preparation with an archive could be kept, since the count of its files was a number and a kept preview holds only text. The test of the whole path found it.
- **Tried, and held:** a zip one kilobyte under the limit, sent and read back; the same zip whose reply was lost, found by its own round and by the next one; an unreadable photo; an order deleted before the send; new evidence between two rounds; a photo removed after preparing; ticking each of the page's two boxes after the other, and another choice of lots after both.
- **Sequence test:** ten seeds over two rounds of one order, nine over three since round 1. A lost reply, a refusal, an unreadable photo, a stop and a crash land between any two requests. The order ends with one zip for each list.
- **Siblings:** `outcomes_digest` means the list for an archive, and only `selectConfirmedArchive` reads it as that. `dueRecords` reads it for provenance files, which `fileKey` now keeps apart. The page's Stop and Try again count the archive too, and the line on provenance files doesn't.
- **Accepted:** an archive deleted in InvenTree isn't sent again while the evidence stays the same. The guide says so.

**PR-G, review round 1.** One blocking finding, three minor ones and a gap in the tests. All were introduced by this PR but the timeout, and all are fixed.

- **Blocking: a round's page changed after a later round.** A round that sent no archive keeps no row, so its page works out each time whether the order has it. It asked about the order's last archive alone. So once a later round attached other evidence, the page said the archive wasn't attached and offered Try again. It now asks for any confirmed archive with the same list. The rule: what a finished round says can't rest on something a later round changes.
- **Minor: a media store that didn't open stopped every file of the round,** since the child opened it before sending. It is now opened only to build an archive.
- **Minor: a large file had five seconds.** Its upload now gets a second more for each 512 KiB, up to 25 seconds in all for InvenTree's largest file. This was so before for a large datasheet or photo, and it covers those too. Round 2 did the same for downloads.
- **Minor: a left-out file removed before approval** was still named. Approval now refuses, as for a file the archive holds. A file removed after approval is still sent, and the guide says so.
- **Tests:** the seeded sequence has three rounds, and checks after every step that no round takes back that the order has its archive. It fails at seed 1 with the old rule.

**PR-G, own pass before round 2.** Checked what the fixes changed:

- **Readers of the changed rule** (`archiveHeld`): preparation, the sender's last check and a round's page. All three want any confirmed archive. When evidence goes back to an earlier set, no archive is sent, and the page says the order has it.
- **Siblings that ask for a last row:** `latestFiles` is of one round's own files, and a round makes one archive only. `orderLastRead` is of one round's own reads.
- **Order of events:** apply opens the store at the point it did before. A stop or a waiting dispatch waits for the request that is out, so up to 25 seconds rather than five when a large transfer stalls. Review's reads of files keep their own limit of five.

**PR-G, review round 2.** One blocking finding and one minor one. Both are fixed.

- **Blocking: the same cause again, for a round with an archive of its own.** Its zip was refused or its reply was lost, and a later round then attached the same zip. The first round's page went on saying it wasn't attached. Round 1's fix asked whether the order has the zip only for rounds that had made none. `orderArchive` now answers that for every round with the list, and the sender uses the same answer. This was the second finding of one kind, so the sequence test now checks the rule itself: after every step, each round says the order has its zip exactly when some round confirmed it.
- **Minor: the download that checks a file still stopped after five seconds,** in `inventoryBody`, which reads the reply. One function, `transferTimeoutMs`, now gives the time to a request, to a file's download and to a body. A Part's image has it too.

**PR-G, own pass before round 3.** Searched for every use of `roundFiles`, `latestFiles`, `runFiles` and `inventoryBody`.

- **`roundFiles`** has two readers, a round's page and the runner's check for anything left to do. Both leave out a round's own archive once the order has it from another, so Try again isn't offered and the request ends as `done`.
- **`latestFiles`** is read by the sender, which skips that archive, and by the runner's progress count, which only looks for a change.
- **An unknown step:** a round resumed after its files were sent isn't settled. Its order then comes from its own archive's row, not from its steps, which can't be read yet. A unit test of each reader caught this.
- **A round whose own archive found the order deleted** keeps saying so. That is final, whatever another round confirmed before.
- **`inventoryBody`** has seven callers. The time follows from the most each may read, so a small reply still has about five seconds, and the request's own limit is never longer than before for it.

**PR-G, review round 3.** Nothing blocking. One minor finding and one nit, both fixed with words alone.

- **Minor:** when an order is deleted before a later round's files are sent, that round said the order already has the zip. It now says that another round attached it, which stays true.
- **Nit:** the contract's comment still said an earlier round, and it can be a later one.

**PR-G, first full CI run.** Two failures of its own, both in tests that hadn't been run locally. Ready to add's line about an earlier round's zip wasn't written through `PROMISES`, which a policy test requires. An older test's direct insert of a record file had no `purpose`. A third, a web process that stopped as it started, matches #1491. Its log doesn't say why it stopped.

**PR-I, own pass before round 1.** Searched for every use of a supplier part's number, every reader of the lot's own numbers, and every event that can land between a read of the choice and its save.

- **An unsaved choice was lost** when InvenTree failed to answer after another edit, because the editor went with the reading. The last reading now stays, and nothing can be saved until a new one succeeds.
- **Two messages worded a supplier part's number without saying it was a placeholder,** both about a supplier part InvenTree already has. The search was `sku`, `SKU` and `.number` over the three packages. What's left passes the number on, compares it, or is an input.
- **A choice against each thing that can change first.** A seeded sequence mixes choices with changes of the lot's number, and compares what Records and preparation say after each. Another Part, another supplier, a removed supplier part, a choice made elsewhere since and a lot no longer on the order are tested one by one. A removed lot is refused by the check that guards every edit of one.
- **Preparation reads the choice twice,** with the lot's numbers, so one saved between the two makes the preparation stale. Approval works it out again as well.
- **Records and preparation share one rule** (`availableParts` and `chooseSupplierPart`), so they decide alike from the same supplier parts. Round 1 found that they weren't given the same ones.
- **Three database tests failed once,** in the first run after the read was split in two, and the output wasn't kept. They have passed in every run since, five so far, also beside other files. The cause isn't known.

**PR-I, review round 1 (`0932b1b26`, Claude Opus 5.6).** Two blocking findings, two to settle before merge and five minor ones. All were introduced here, and all are fixed.

- **Blocking: Records and a preparation of two lots disagreed.** When one lot adds a supplier part to a Part that has none, the other lot goes on it, but Records didn't know of it. Records now reads what every other lot of the Part adds. A test prepares both lots and compares.
- **Blocking: a stopped step's reason showed a placeholder as the supplier's number,** in the words lots share in Changes and Review. Fixed, with the same in the company part editor.
- **A deleted choice was passed over** when the lot's own number matched something else. It is now asked about, as a case of its own.
- **A split or merge lost the choice.** Both now keep it. A merge keeps it only when its lots agree.
- **Minor:** the picker looked empty once a round had made the chosen part. Records blamed InvenTree for a failure of the app's own, and called a part that was only planned "no longer on the Part". It didn't say that the Part isn't purchaseable. A comment in the contracts client was on the wrong function.
- The reviewer found no cause in the code for the three tests that failed once. A slow read of InvenTree on a loaded computer would give the same failure.

**PR-I, own pass before round 2.** Searched for every use of `chooseSupplierPart`, of a counted choice, of `existing_record` and of `carryStock`.

- **The new case `gone`** is handled in both places that decide, preparation and Records. It keeps the code `order_supplier_part_unclear`, so Changes still links to the stock item.
- **Lots that can't be prepared** don't add to the options: removed ones and those left out of the batch. A lot of another supplier's still counts, because its addition is planned whether or not it is on the order.
- **Moving a lot to another Part** keeps its ID and its row, and the choice stops counting because the Part differs.

**PR-I, review round 2 (`f7d1ec894`, Claude Opus 5.6).** Nothing blocking. All were introduced here, and all are fixed but the one listed last.

- **Records and preparation were given different inputs in four more cases,** the class round 1 found. So the design changed instead of each case: both now use one decision (`decideSupplierPart`) and one read of the Part (`readPart`), and what other lots add leaves out those InvenTree has. A seeded test compares what Records says with what a preparation does, over 400 generated lots. It fails when any of three of the rules is broken on purpose. The cases were a Part an earlier round made, a Part that isn't purchaseable with a new supplier or with placeholders, and a lot already added whose supplier part was then deleted.
- **A deleted choice on a Part that isn't purchaseable** was said to be gone, though the app couldn't tell. Both now say that the Part isn't purchaseable, which is an outcome of its own.
- **Records didn't say what happens to a lot prepared before the one that adds its supplier part.** It now does, and lets the operator choose that supplier part so that the lot waits for it.
- **A merge compared numbers more strictly than a choice does,** so lots read with other spacing lost theirs.
- **Kept as it is: a split's lots count the choice only once they have the same numbers.** A split doesn't carry a confirmed company part, for any use of one, and that was so before this change. Records asks again when a lot needs a choice, but one whose read number is a supplier part's goes on that without being asked. The spec, README and state table say so.

**PR-I, own pass before round 3.** Searched for every caller of `supplierPartOf`, `readPart`, `availableParts` and `carryBoughtAs`, and every reader of the outcome.

- **A preparation's refusals are the same** but for one: a Part that isn't purchaseable is refused as that before anything else about its supplier part. A confirmed number on such a Part was already refused, earlier, with the same code.
- **A Part that wasn't shown** still stops a preparation as before, and Records still says that the supplier parts weren't read.
- **Several lots adding different numbers** aren't in the generated cases, because a preparation refuses them before it plans the order. Records offers each.

**PR-I, review round 3 (`515d20309`, Claude Opus 5.6).** One blocking finding and two minor ones, all introduced here and all fixed. The reviewer compared the shared decision with the old one case by case, and found no preparation it changes wrongly.

- **Blocking: Records said that a waiting lot's choice was gone while the lot it waits for was being added.** A lot counted as added from its approval, which was my fix for round 2. It now counts once InvenTree has the lot. A test looks after approval, after adding and after deleting. It needs an order that exists: while a round is making the batch's order, Records doesn't show the section, because no lot can be prepared for that order yet.
- **On a Part that isn't purchaseable, Records was stricter than a preparation of the lot alone.** Another lot can't add a supplier part there, so none is offered.
- **With several supplier parts still to be added, Records didn't say what happens before that.** It now does.
- The generated lots now have only numbers a new Part can have, and some have a new supplier.

**PR-I, own pass before round 4.** Went through each outcome a claim can have, and each point at which Records can read.

- **The claims are read before InvenTree,** so a lot that is added in between shows its supplier part as InvenTree's. The other order could have shown neither.
- **A stopped round, or one with an unknown result,** still counts as adding, because it can go on.
- **A round that was given up** has no live claim, so its lot can be prepared again and still counts.
- **The sentence "after that one is added"** in Changes is true before approval, while a round runs and after it.

**PR-H, own pass before round 1.** Searched for every reader of `purchaseOrders`, every place that said orders were off, every caller of the settings hook, and every fixture deployment that can order.

- **Batch settings said that the app can't make orders while it was still finding out,** on every server, until the first connection reading arrived. It now says that it is still checking. The older words were true either way, so this only matters now.
- **A setting kept from a server that could order** is taken by one that can't. Preparation then stops with `order_unavailable`, and the page still lets it be turned off.
- **The end-to-end server read InvenTree with the earlier fake's token.** It passed because that fake took any. It now uses the fixture's own.
- **The fake answers for a Part no test seeded with only its ID and name.** The order's reads refuse that, as they should, so the end-to-end server seeds its Part.
- **A lost reply to the order's note** isn't found by the app itself, unlike every other write of an order. The operator names the note, and the rest is resumed one step at a time. The qualification does the same.
- **A stack seeded before this change still completes orders by itself.** The two-round check now fails on that by name, and the qualification guide asks for the setting to be off.
- **The lost-replies check stands in front of InvenTree for everyone,** so an order that someone else makes on the stack then can lose a reply too. The guide says so.

**PR-H, review round 1 (`71c93c7be`, Claude Opus 5.6).** Two blocking findings, four minor ones and seven nits. Nothing blocking was found in turning orders on. All were introduced here except where it says, and all are fixed but the last.

- **Blocking: the qualification's guide named five purchase orders, and a run adds six.** The sixth, from PR-E, tries files on an order. It now has a number of the run's too.
- **Blocking: an order's zip sent twice, or without the photos, would have passed.** The check now reads each file of the zip and compares it with the photos, after both rounds.
- **A setting that can't be put back** is now said to be left on, and no longer hides what stopped the check. It is read again instead of trusting the reply to the change.
- **Orders that only link their stock** are now checked for every write and for not being placed.
- **The second proxy has a name of its own,** printed before it starts.
- **Purchase orders are listed as not qualified** until task 8.2 passes.
- **Nits:** a reply cut short ends at once, the page says that the app doesn't know yet instead of that it is checking, the guide lists supplier parts and tags, a refusal no longer says "yet", and `pnpm dev`'s mock leaves orders open as the seeded InvenTree does. The last two were there before.
- **Left:** a Capture service made without its checks takes any order settings. The only one in the app looks up catalogue records and saves no settings.

**PR-H, own pass before round 2.** Searched for every use of `unzip`, every check in the qualification that named less than it claimed, and every place that starts, stops or changes something on the stack.

- **The zip's photos are the batch's originals,** which the app's own media list marks, so crops can't stand in for them. Each order's batch has photos on every lot before its first round, so both rounds have one list.
- **The largest zip is sent after both checks,** so it isn't counted as the app's.
- **A second proxy that fails to start** leaves nothing to stop, and its name was printed in case it did start.
- **Every other claim of the guide's new checks** has a check of its own: the order's note, barcode, lines, statuses, provenance files and the warning.

**PR-H, review round 2 (`0d87bc69c`, Claude Opus 5.6).** Nothing blocking. Two minor findings and three nits, all introduced here and fixed.

- **`pnpm dev`'s mock can't start on data made between plan 5 and purchase orders,** because its order tables are missing. The development guide says to start with a fresh `INTAKE_APP_STATE`.
- **The qualification's guide said that everything but stock carries the run's code.** Files and the placeholder supplier part don't, and it now says so.
- **Nits:** a second proxy that Docker reports as failed is stopped in case it did start, and two sentences in these notes and the PR were corrected.

**PR-H, review round 3 (`f0a69c9e4`, Claude Opus 5.6).** Nothing blocking or minor. One wording nit in the qualification's guide, fixed.

**PR-H, merge of `main` after round 3.** `main` made plan 5 the fixtures' default, renamed the local InvenTree's commands and changed its proxy.

- **Four files conflicted over two merges:** the development guide and three test helpers. `main`'s versions are kept, with the mock still able to change its port for the lost replies.
- **The stack's proxy now also sends people back to the app after they sign in.** The qualification's second proxy doesn't, because nothing signs in through it.
- **The deep contract comparison timed out once in this PR's CI.** `main` already has the fix (#1727).

**PR-H, the qualification (task 8.2).** It took three runs. The first two each failed one check that wasn't InvenTree's doing.

- **The first was refused a Resume with `revision_conflict`.** After each dispatch the runner sends provenance files, even with steps left to resume, and their end is a new revision. The program sent its next Resume while they went out. It now waits for them first. The double finished its files at once, so no test saw it. It now takes two reads, and three tests fail without the wait.
- **In the second, one preparation met the API's 10-second limit** while the computer was busy with other work. The app's own database poll failed in the same seconds.
- **The third run passed,** all 173 checks at `f6e884a2d`, with the output on #1721. That commit has the fix and the newest `main`.

**PR-H, review round 4 (`7ea3fa619`, Claude Opus 5.6).** Nothing blocking. Two minor findings and two nits, all introduced here and fixed.

- **Naming the note could be refused like the Resume was.** With a step unknown, the runner changes the run once more and nothing in its state says so. The answer is now sent again at the new revision. The double makes that change too, and tests fail without the fix. The qualification hasn't run again since, as it passed without meeting this.
- **The list of what isn't qualified left out parts of purchase orders:** a line's price, more than one currency, packs, and the other answers to a lost reply.
- **Nits:** provenance files are one from each round, and the order's note and zip are named among what was qualified.
- **Own pass on the fixes.** The note is the only command sent again, and only on `revision_conflict`. Sent twice it still names the same record. Resume isn't sent again, because it follows files that have ended, after which the runner leaves the run alone.

**PR-H, review round 5 (`e9e3e1d71`, Claude Opus 5.6).** Clean. Two wording nits in the execution architecture, introduced by shortening it, are fixed.

**PR-H, merge of `main` after round 5.** Fifty commits and ten conflicts. Among them: one effects plan version, one place that registers the web app, and one table for each kind of record in the mock.

- **`main` held orders back with two switches:** an `orders` part that each web registration gave as false, and a constant in `apply-target.service.ts` "until orders are qualified". Both are removed. With one plan version left, an app that can write can make an order, so nothing asks what its capability admits.
- **The rest of the code follows `main`.** The sentence for an app that can't make orders keeps this PR's words.
- **The qualification's result still stands for `/5`,** whose plan bytes #1854 left unchanged and pinned. It names the commit it ran on.
- **Own pass.** Searched source, tests and docs for both switches, the old table names and plan `/4`. Two tests still expected orders off, one of them functional, and were corrected. A read-only app still gets no offer, and preparation refuses a kept setting there.

**PR-H, review round 6 (`463874e9a`, Claude Opus 5.6).** Clean. Three wording nits are fixed in PR-Z: a seeding sentence in the development guide, introduced by PR-H, and the design's `CAPABILITY_GATES` and a test comment, both pre-existing. #1721 merged as `972512e74`. Its Test speed check named two files it doesn't touch, tracked by #1879 and #1888, both pre-existing.

**PR-Z, before syncing.** Compared each modified requirement with the main spec. Three changes that archived first had already rebased these deltas, and only this change's additions differ. The settings delta didn't say what an app that can't make orders shows, so that is added from the delivered behaviour.

**PR-Z, review round 1 (`caae35837`, Claude Opus 5.6).** Three blocking findings and five smaller ones, all introduced. The sync had undone nothing, and the links and metadata were right.

- **The specs said a lost completion can be left open at once.** The code and the recovery table in the design offer one more send first, and then leaving it. The requirement, its scenario and a stale row of the design are corrected.
- **The text added before syncing was wrong for an order already on.** Such an app shows the usual settings then. Corrected, and the missing notice is #1895.
- **"Apply real stock attribution" still said that every stock line is linked.** A received lot isn't. It is now modified, as is the list of recovery actions.
- **Smaller:** the order lines' own group, which supplier part comes first, several numbers on a Part with none, and two accepted decisions missing from the list above.
- **Left:** the formatting hook re-aligned tables in two older archived plans. The meaning is the same, and the hook would do it again.
- **Own pass.** Read `orderRecovery`, `chooseSupplierPart`, `stockSteps` and the panel against each new sentence. That found one more gap: the recovery list also left out settling a receive as not received. A script compared every added and modified delta with its main spec, and all are equal.

**PR-Z, review round 2 (`77b927c8d`, Claude Opus 5.6).** One blocking finding, introduced by the fixes of round 1, and three smaller ones.

- **Preparation never stops with `order_unavailable`.** The reviewer had proposed that sentence and I kept it without tracing its callers. An app with no writer stops earlier, with `unsupported_capability`, for any batch. Corrected in the spec, the guide, the list above and #1895. Earlier rounds in these notes describe the message as it was before #1854. The unused message is #1896.
- **Smaller:** a chosen supplier part that is gone is asked about again, and By type names the order lines.
- **Own pass.** Followed every caller that passes `deployed`, and searched source, docs and specs for the code.
