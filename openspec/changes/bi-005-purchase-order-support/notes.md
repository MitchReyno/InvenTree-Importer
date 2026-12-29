# Implementation notes

## What 1.7.8 does

Recorded on 2026-12-29 from the local InvenTree 1.7.8, on records made for it and removed afterwards. The files are the `*order*` and `sequence_receive*` ones in `intake-server/tests/fixtures/inventree-1.7.8/`. `intake-server/src/inventory/inventree-1.7.8-order-recordings.test.ts` pins each fact.

**As the plan read it from the source**

| Fact                                                                                                                | Recording                                         |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| An order keeps its supplier number, date, currency and tag, and InvenTree numbers it                                | `sequence_order_create`                           |
| A tag finds its order exactly, apart from letter case                                                               | `sequence_order_lookup`                           |
| Lines of one supplier part merge unless told not to. The merged line keeps the first one's reference                | `sequence_order_line_merged`                      |
| Issue and complete are refused when repeated, and the refusal gives the status                                      | `sequence_order_issue`, `sequence_order_complete` |
| A receive needs a Placed order and a location                                                                       | `sequence_order_issue`, `sequence_receive`        |
| The same key is refused, and nothing more is received                                                               | `sequence_receive`                                |
| **Two receives with one key at the same moment make one item**                                                      | `sequence_receive_twice_at_once`                  |
| A line can be received past its quantity under another key                                                          | `sequence_receive`                                |
| A receive counts packs, drops a zero price, uses the supplier part's packaging and makes nothing for a virtual Part | `sequence_receive_values`                         |
| Automatic completion ends the order with its last receive                                                           | `sequence_order_auto_complete`                    |
| Stock can name an order without changing its lines                                                                  | `sequence_stock_create_on_order`                  |
| Both tokens can read the settings                                                                                   | `sequence_order_settings`                         |

**New, and now in the plan**

| Fact                                                                                                 | What changed                                                       |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| An HTML tag in an order's description or supplier number is refused. A `<` that makes no tag is kept | D3: left out of the title, and an order number with one is stopped |
| InvenTree's own duplicate doesn't copy the tag                                                       | D2: two orders share a tag only by hand                            |
| A cancelled order still takes a line                                                                 | D4: the app reads the order first                                  |
| Asking for a deleted order's lines answers 400, and its own read 404                                 | D4: the order is read before its lines                             |
| A create echoes a quantity it then rounds to 5 decimals                                              | D4: a line is compared by a read                                   |
| A line with no price gets InvenTree's default currency                                               | D4: that currency isn't compared                                   |
| A lost race for a barcode is worded differently, under `non_field_errors`                            | D5 gives both wordings                                             |
| A received line can't be deleted, even by an admin                                                   | None. The app never deletes one                                    |
| A tag over 100 characters gets a 500, as BI-085 found                                                | None. The app's tag has 36 characters                              |

**Not shown**

- A 400 to a line that InvenTree had stored. None of the five recorded had. The source saves the line and the order apart, so D4 still reads the lines after one.
- Two receives of one line sent by different users, and any plugin.
- A missing permission. The local writer holds every role, so only the reader was refused. Read from the source, orders, lines and order actions need `purchase_order.add`, and an order's note and file need `purchase_order.change`. `WRITE_ROLES` in `intake-server/src/access/manifest.ts` already asks for both.

## Departures

- Task 1 ran on the existing local InvenTree, as Mitch chose, and not on a throwaway one. Its settings and record counts matched the start afterwards. Its internal record IDs have moved on.

## Open items

- Task 2 can start.

## Review rounds

**PR-A, own pass before round 1.** Tried to break the corrections against the recordings.

- InvenTree rounds a quantity and a price without saying so, which could make a correct line look edited. It can't: Capture refuses a price over 6 decimals, and D9 stops a pack that doesn't divide exactly.
- An HTML tag in the supplier number was read from the source and not recorded. Recorded it, along with a plain `<`, which is kept.
- The local writer holds every role. Read each request's permission in the source and compared it with `WRITE_ROLES`.
