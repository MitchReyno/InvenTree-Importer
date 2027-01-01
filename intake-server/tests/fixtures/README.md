# Intake fixtures

**Purpose** — Model the inventory boundary faithfully when exercising approval and recovery.

**Include** — Owned fake behaviour, fault placement and isolation requirements for browser fixtures.

**Exclude** — See [testing](../../TESTING.md) for tier choice and [execution](../../src/execution/ARCHITECTURE.md) for the production effect contract.

Keep fixture replies inside contract bounds. Cite the server implementation beside simulated state transitions. Pin identities and versions when ordering matters. The fake cannot establish live permissions or concurrency guarantees.

## The fake's InvenTree 1.5.0 behaviour

The owned inventory fake (`tests/fixtures/inventory-fake.ts`) has three behaviours. `owned-fake`, the default, serves tests that only read, such as Match's. No run can write to it, since each has a `/5` deployment.
`inventree-1.5.0` answers as the recorded 1.5.0 server: token authentication with a writer and a reader token, the API root and identity reads, stock creates and reads, barcode scan, link and unlink, and `/api/attachment/`.
No deployment runs on it any more, and only its own test file uses it. [`remove-effects-plan-4`](../../../openspec/changes/remove-effects-plan-4/tasks.md) removes it next.

`tests/fixtures/inventree-1.5.0-fake.ts` builds each reply from its recording in `tests/fixtures/inventree-1.5.0/` and cites it, and `src/inventory/inventree-1.5.0-fake.integration.test.ts` replays the recordings against the fake. Its routes fall into four groups:

- **Recorded routes** (`RECORDED_ROUTES`) answer from the recordings. On them, a request the recordings don't cover gets 501 `fake_unmodelled` rather than a guessed answer.
  Attachment and Part image downloads follow the local stack's media proxy as task 7 recorded it (`sequence_media_proxy_download.json`, `sequence_part_image_proxy_download.json`): any known token, writer or reader, gets the uploaded bytes with `Content-Disposition: attachment`, no token or an unknown one gets the recorded 401, and a missing file gets the recorded empty 404 (`sequence_deleted_attachment_file.json`).
- **The pickers** (`PICKER_ROUTES`, `inventree-1.5.0-pickers.ts`) list seeded and created categories over the whole tree, as `CategoryFilter` in InvenTree's source does and not as recorded, and list and read locations and suppliers as recorded (`location_*.json`, `supplier_list*.json`, `company_read*.json`), for the app's own queries only. `/5`'s fake also lists manufacturers and the templates a Part can use. They also list the companies of one name (`company_list_by_name.json`).
  The lists hold locations 43 and 48, suppliers 602 and 603, and what runs created. Any other PK below the generated range still reads as a record but isn't listed, unless a run made a location in it. These reads don't wait under the `hold_reads` fault.
- **The other routes** (`OWNED_FAKE_ROUTES`: Match's reads, Part and catalogue reads, Part, parameter, company and location creates, Part image and parameter `PATCH`) keep the owned fake's answers, each noted with what is unrecorded or differs.
  A Part create stores its tags as recorded. A created Part reads with numeric PKs and every field Match reads.
  Match's stock list holds the stock runs created beside the seeds. Its other lists leave out the Parts and company parts runs created ([#1357](https://github.com/MitchReyno/InvenTree-Importer/issues/1357)).
- **Every other route** gets 501 `fake_unmodelled`.

### The `/5` behaviour

`inventree-1.5.0-fifth` answers the requests `/5` sends, including those it shares with `inventree-1.5.0`. `manualFixture()` runs an `owned-fake-effects/5` deployment on it, and `pnpm dev`'s mock runs it too (`src/dev/fake-inventory.ts`).
`src/inventory/inventree-1.5.0-fifth-fake.integration.test.ts` replays the recordings against it. `inventree-1.5.0` answers 501 on the routes only this one has.

It answers as InvenTree 1.7.8, and its replay test reads `inventree-1.7.8/`. Its files keep `1.5.0` in their names because both behaviours share most of them, and most replies are the same on both. The differences are the version, a company's fields, the `notes` and `tracking_items` that stock no longer has, and notes as records of their own.

Four rules hold for every request, so a new one needs only its row, its handler and its replay:

1. **One table admits requests.** `FRONT_DOOR` (`inventree-1.5.0-fifth-fake.ts`) lists each method, path, content type and query, and cites the app code, recording or design decision each comes from. Anything else gets 501 `front_door` before a handler or SQL runs, so an ignored filter or a wrong content type can't pass for an answer. Handlers then check the body's fields and values.
2. **Requests take turns.** `inTurn` runs each request, with its fault, and each change a test makes through the `fake` helpers, one after another in the order they arrive. Each write is one transaction, and a lost reply is lost after it commits.
   Turns belong to the pool: listeners sharing one take turns, but a second process, or a second pool on the same database, would not. A `hold_*` fault keeps back only the reply, after the turn has ended, so it blocks no later request.
3. **Lists and reads include the run's records.** A create is stored beside the seeds, or a view (`fake_listed_*`, `fake_known_company`) joins the two. PKs are numbers, except in a barcode link refusal, which spells every value as text, as recorded.
4. **A seed can't take a generated PK.** Seeding at or past a model's first generated PK (`FIRST_PKS`) throws `fake_seed_pk_generated`.

The handlers are in `inventree-1.5.0-catalogue-fake.ts` (categories, templates, links and companies), `inventree-1.5.0-pickers.ts` (location lists and reads, and the supplier and category lists the pickers send), `inventree-1.5.0-records.ts` (Parts, company parts and location creates), `inventree-1.5.0-parameters.ts`, `inventree-1.5.0-stock-details.ts`, `inventree-1.7.8-notes.ts`, `inventree-1.7.8-orders.ts` (orders, their lines and actions, and the settings they read), `inventree-1.7.8-receive.ts`, `inventree-1.7.8-order-links.ts` (how a stock item names an order) and `inventree-1.5.0-uploads.ts`. Rows without a handler are answered by `inventree-1.5.0-fake.ts`.

**Seed what a write names.** Seed categories, links, Parts and existing company parts with `fake.seedMatch`, and templates and companies with `fake.seedCatalogue`. `fake.holdTag(name)` has another record hold a tag. These get 501 when a record they name isn't held: a link, a child category, a manufacturer or supplier part, an attachment on one, on a company or on a stock item, a Part image, a parameter create or `PATCH` (its template), a category list's unseeded parent below the generated range, and a list with `part_detail`.
Reads of unseeded Parts, categories, templates, links, companies and locations below the generated ranges still give the owned fake's placeholders, such as "Resistors", and a create under a placeholder's name gets 501. A Part in the generated range that no create made is missing: its read is a 404 and a stock create on it a 400.
A create under a held tag, in any case, stores and answers InvenTree's spelling of it, for a Part as for a stock item.
A deleted category, template, category link, location, company, manufacturer part or supplier part is missing too, as is one in the generated range that no create made: its read is a 404, recorded for a location and a company. A create that names a missing record in a related field gets DRF's 400 `Invalid pk`. To reach a 501 for an unseeded record, name a PK below the generated range.
`fake.deleteCatalogue(model, pk)` deletes a category, template, category link or company as InvenTree does (`inventree-1.5.0-catalogue-delete.ts`, read from the source): a category's Parts and children move to its parent, and what InvenTree cascades goes too. `fake.renameCatalogue(model, pk, name)` renames a category, template or company.
`fake.lockPart(pk, locked)` locks a Part, whose parameter writes then get the 400 of `check_parameter_save` (part/models.py, read from the source). `fake.setCompanyRoles` changes whether a seeded company is a manufacturer or supplier.
`fake.setPurchaseable(pk, purchaseable)` changes whether a Part can be bought. Its detail says so, except for a Part a run made on the owned fake, and the company part lists refuse one that can't. Only `/5` creates refuse it too (`limit_choices_to`, company/models.py, read from the source).
`fake.changeOrder(pk, action)` issues, completes, holds or cancels an order as someone would in InvenTree, and `fake.deleteOrder(pk)` deletes it with its lines, notes and files, leaving its stock. `fake.setOrderSetting(key, value)` changes one of the four settings an order reads. They start at InvenTree's defaults, so the last receipt completes an order until a test turns that off.
`fake.packSupplierPart(pk, pack, packaging)` says how many pieces a supplier part's pack holds, and `fake.makeVirtual(part)` marks a Part virtual, so receiving it makes no stock. `fake.orders()` gives every order with its tags and lines.
The supplier list holds only seeded and created companies. The location list holds what `inventree-1.5.0`'s does.
A stock item or attachment seeded with `seedMatch` is listed, but its detail read gets 501, since the seed holds too little for one.

**A list filter that names no such record** gets the 400 of 1.5.0's `ModelChoiceFilter`, read from the source and not recorded: `part` for a deleted or never-made Part, or for a company part list one that isn't purchaseable, `manufacturer` or `supplier` for a company without that role, and `parent` for a never-made category. An unseeded PK below the generated ranges counts as a record. To make a Part missing, delete it with `fake.deletePart`: the `part_not_found` fault changes only its detail read. A link list for a category InvenTree doesn't have isn't filtered at all, so it holds every link. A parameter or attachment list doesn't look its record up, so it holds whatever rows name it, usually none. A manufacturer part deleted with its Part leaves its attachments, and one deleted by itself takes them.

**The tag list** (`GET /api/tag/`) holds each spelling on any record once, by name. It was read from `TagList` (common/api.py), not recorded, and its PKs are only places in the list.

**Approximations.** A list search (`inventree-1.5.0-search.ts`) finds rows holding every word in the fields the fake keeps, where InvenTree searches more fields. Tag reads are ordered by name, which matches the one pair recorded and is no evidence of InvenTree's order. So are the tags in a Part image's or stock details' `PATCH` reply, which 1.5.0's source suggests come in the order they were added. Compare tags as sets. An image's file name is the fake's own.

**Left out of replies.** The fake leaves out counts and records it doesn't work out, rather than guess. Compared with the recordings:

| Reply                                                        | Leaves out                                                                                                                                                                                                              |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Category read and list row                                   | `part_count`                                                                                                                                                                                                            |
| Company read and list row                                    | `parts_supplied`, `parts_manufactured`                                                                                                                                                                                  |
| Link list row                                                | `category_detail`. Also `template_detail` for a template that isn't held                                                                                                                                                |
| Seeded link's read, when its category or template isn't held | `category_detail`, `template_detail`                                                                                                                                                                                    |
| Parameter, every reply                                       | `data_numeric`, `note`, `updated`, `updated_by`, `updated_by_detail`. Also `template_detail` for an unseeded template                                                                                                   |
| Stock create, `PATCH` and read                               | `part_detail`, `location_detail`, `location_path`, `supplier_part_detail`. Also `in_stock` for a status other than 10, which was never recorded                                                                         |
| The item in a barcode reply                                  | `part_detail`, and `in_stock` for a status other than 10                                                                                                                                                                |
| Stock list row                                               | All but `pk`, `part`, `batch`, `quantity`, `location` and `part_detail`                                                                                                                                                 |
| Attachment list row                                          | `filename`, `thumbnail`, `is_image`, `file_size`, `upload_user`, `user_detail`                                                                                                                                          |
| Part, every reply                                            | All but `pk`, `name`, `IPN`, `description`, `category`, `image`, `active` and `variant_of`, with `tags` on a write or when asked for, `link` when seeded, and `locked` and `purchaseable` on a read or an image `PATCH` |
| Manufacturer part                                            | All but `pk`, `part`, `MPN` and `manufacturer`                                                                                                                                                                          |
| Supplier part                                                | All but `pk`, `part`, `SKU`, `supplier` and `manufacturer_part`                                                                                                                                                         |
| The details in a company part list row                       | All but `pk` and `name` of the company, and `pk`, `name`, `IPN`, `description`, `image` and `active` of the Part. A stock list row's Part is the same                                                                   |
| Location read and list row                                   | `items`, `sublocations`                                                                                                                                                                                                 |
| Purchase order, every reply                                  | `total_price`, `updated_at`, `supplier_detail`                                                                                                                                                                          |
| Purchase order line, every reply                             | `total_price`, `order_detail`                                                                                                                                                                                           |

Category, template, link, company and location creates, attachment uploads and attachment reads are whole.

**Writes answer more than reads.** InvenTree puts every optional field in a write's reply, and in a read's only those asked for or on by default (`is_field_included`, InvenTree/serializers.py; read from the source). So a category's `path` or a company's `tags` come back from its create and not from a plain read.

**Refused with 501**, because nobody recorded InvenTree's answer: a note whose text InvenTree would change, units other than `ohm` on a new template (except the two recorded refusals, `bogons` and units on a checkbox), a partial detail `PATCH`, an order line that may merge or be priced by InvenTree, two lines in one receipt, a completion that accepts outstanding lines, two refusals at once on an order, and a repeated Part, parameter, company part or location. Record the real answer before modelling one. An attachment whose file name is taken is stored under the name with `_` and seven characters, as recorded for a stock item (`stock_attachment_upload_same_name.json`) and here counted (`_copy001`, `storedFilename`).
A few answers come from 1.5.0's source instead, each cited as not recorded. Besides the filters above, a unit price of zero is stored and read back as `0`, and a template's choices, checkbox and `ohm` values. A checkbox's value is stored as `True` or `False`, as `str2bool` reads the word sent. A value outside a template's choices, and a company part for a company without the role or a Part that isn't purchaseable, get InvenTree's 400.

These faults store the write, then lose its reply: `category_create_lost`, `template_create_lost`, `category_link_lost`, `manufacturer_create_lost`, `manufacturer_part_create_lost`, `supplier_part_create_lost`, `parameter_update_lost`, `stock_tags_lost`, `stock_note_lost`, `order_create_lost`, `order_line_create_lost`, `order_issue_lost`, `order_receive_lost`, `order_complete_lost`, `order_note_lost`, and `attachment_drop_<model_type>` for one kind of record where `attachment_drop` takes every upload. A refused request answers as it would without the fault.

`attachment_refused_<model_type>` answers that upload with a plugin's 400 and stores nothing. `attachment_refused_kept_<model_type>` stores it first, as `Attachment.save` does before the save a plugin can refuse.
`category_malformed`, `template_malformed`, `category_link_malformed`, `maker_malformed`, `stock_note_malformed`, `order_malformed`, `order_line_malformed` and `order_note_malformed` store the create and answer with its `pk` alone, so the record's key is kept but nothing confirms it.
`stock_tags_deferred` loses the reply and holds the update until `fake.commitDeferredTags()` lands it or `fake.dropDeferredTags()` drops it. `stock_tags_partial` leaves the last tag out of tags reads.
`order_receive_raced` refuses a receipt whose key is taken in the words InvenTree uses when two receipts race.
`reject_stock_tags` refuses a tags `PATCH` with the 400 a validation plugin causes, read from the source, not recorded. `reject_stock_note` refuses a note naming its `content`, in the words recorded for one that is too long.
`parameter_changes_after_read` answers the next parameter detail read, then changes the value to another its template takes and clears itself; with no such value it answers 501.
Every `/5` list, but not the connection probe `GET /api/part/?limit=1`, also takes two of the owned fake's faults: `list_count_ahead` counts one row more than any page will hold, and `list_duplicate_first` repeats the first row in place of the rest.
The other behaviours ignore the names above, except `attachment_drop`, which `inventree-1.5.0` has too.
`hold_reads` keeps back the reply to every GET, and `hold_response` the reply to a stock create, until the fault changes. The request has been answered by then, so nothing behind it waits.

The `/5` tables live in a test's own database:

| Table                                | Set by                                                                                    | Cleared by                                                    | Read by                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `fake_template`                      | `seedCatalogue`, a template create                                                        | Never                                                         | Template lists and reads, link and parameter checks                    |
| `fake_selection_entry`               | `seedCatalogue`                                                                           | Never                                                         | Selection list entries, parameter creates and `PATCH`                  |
| `fake_company`                       | `seedCatalogue`, a manufacturer create                                                    | Never                                                         | Company lists and reads, company and attachment checks                 |
| `fake_stock_detail`                  | A stock create, a detail or tags `PATCH` (marks it edited)                                | The item's deletion                                           | Stock and barcode replies                                              |
| `fake_stock_tag`                     | A tags `PATCH`, a deferred one when it lands                                              | The next tags `PATCH` on the item, the item's deletion        | Tags reads, tag spelling                                               |
| `fake_tag` (every tag name ever put) | A tags `PATCH`, a deferred one when it lands, `holdTag` (marks it held by another record) | Never                                                         | Tag spelling, the tag list                                             |
| `fake_deferred_tags`                 | A tags `PATCH` under `stock_tags_deferred`                                                | `commitDeferredTags`, `dropDeferredTags`                      | `commitDeferredTags`                                                   |
| `fake_note`                          | A note create, `editNote`                                                                 | `deleteNote`, the deletion of the item, its Part or the order | Note reads, `fake.notes(model)`                                        |
| `fake_locked_part`                   | `fake.lockPart(pk)`                                                                       | `fake.lockPart(pk, false)`                                    | Part detail reads, parameter creates and `PATCH`                       |
| `fake_unpurchaseable_part`           | `fake.setPurchaseable(pk, false)`                                                         | `fake.setPurchaseable(pk, true)`                              | Part detail reads, company part lists and creates                      |
| `fake_deleted_catalogue`             | `fake.deleteCatalogue`                                                                    | Never                                                         | Catalogue reads and lists, creates that name one                       |
| `fake_order`                         | An order create, its actions, `changeOrder`                                               | `deleteOrder`                                                 | Order and tag lists, reads, lines, receipts, an item's links           |
| `fake_order_line`                    | A line create, a receipt (raises `received`)                                              | The order's deletion                                          | Line lists and reads, receipts, completing an order                    |
| `fake_order_setting`                 | `setOrderSetting`                                                                         | Never                                                         | Settings reads, order and line creates, receipts                       |
| `fake_supplier_pack`                 | `packSupplierPart`                                                                        | Never                                                         | Supplier part lists and reads, receipts, a stock create that names one |
| `fake_virtual_part`                  | `makeVirtual`                                                                             | Never                                                         | Part detail reads, receipts                                            |

### The records `pnpm dev`'s mock starts with

`mock-catalogue.ts` seeds these at each start, and a record a run changed keeps the change. `src/dev/mock-catalogue.integration.test.ts` applies lots on them, under the role and with the seeds the mock really has.

| Record              | IDs                | For                                                                |
| ------------------- | ------------------ | ------------------------------------------------------------------ |
| Part                | 29                 | Match, and a Part image                                            |
| Categories          | 81, 82             | A new Part, or a new category's parent                             |
| Parameter templates | 201, 202           | A new Part's parameters. They have no units, so any value is taken |
| Category links      | 301, 311, 312, 313 | Which templates each category has                                  |
| Companies           | 601, 602, 603      | A manufacturer, a supplier and one that is both                    |

The mock answers 501 when a round names a record nobody seeded or made, or drafts a name it already holds. It takes only the units and values `convertible` in `inventree-1.5.0-catalogue-fake.ts` lists, each put through 1.7.8's own conversion code. The others also get a 501.

### What InvenTree changes before it answers

Both 1.5.0 behaviours do what `StockList.create` and its filters do, read from the source and not recorded:

- `fake.setDefaultLocation(part, location)` gives a Part a default location, where a stock create that sends `null` puts its item. Deleting the location clears it.
- One Part's newest stock is refused with a 400 once the Part is deleted. It is never an empty list.
- `fake.addItem` takes `created: null` for an item with no creation date. PostgreSQL lists those first, and `created_after` leaves them out.

A reply that only repeats what was sent hides a comparison that is too strict. When a write gains a field, check what InvenTree makes of it first.

### Faults and changes by others

Faults on the `fake_control` row exercise the executor's steps: `drop_response`, `stock_two_rows`, `scan_unreadable`, `scan_lost`, `key_taken`, `link_lost`, `link_deferred` (the link's reply is lost and it commits only when `fake.commitDeferredLinks()` runs, as InvenTree would on arrival, or never when `fake.dropDeferredLinks()` drops it), `attachment_drop`, `attachment_wrong_bytes` (a download serves other bytes), `attachment_redirect` (a download redirects to another host), `attachment_large_404` (a download answers 404 with a page over 64 KiB, which is not recorded and stands for another proxy's error page), `read_unavailable` and `endpoint_not_found` (a stock item or Part read answers the recorded unknown-route 404).
`fake.keyItem(pk, data)` puts another writer's barcode on an item, `fake.tagItem(pk, tags)` gives it another writer's tags, `fake.itemTags(pk)` reads the tags it holds, `fake.takeFromItem(pk)` changes its quantity and `fake.deleteItem(pk)` and `fake.deletePart(pk)` delete a record with its attachments and, under `/5`, its notes; a Part also takes its parameters, stock items and manufacturer and supplier Parts, under the `owned-fake` behaviour too.
`reject_parameter` refuses a parameter's create or `PATCH`, and `reject_part_image` a Part image's `PATCH`, under every behaviour. Each stores nothing and answers 400 naming the field.
A link to a deleted item is refused with DRF's 400 `Invalid pk`, read from the source.
The `part_read_*` and `own_read_*` faults (`detailReadFault`) answer a Part read, or a read of any other record, with something that doesn't say whether the record exists.
An attachment or parameter whose create names a deleted Part is stored all the same, on no record, and a deleted Part's stock items leave their attachments behind; both are read from 1.5.0's source, not recorded.
`fake.deleteOwnRecord(model, pk)` deletes one attachment, parameter, manufacturer or supplier Part, location or company, and `fake.ownRecordExists(model, pk)` says whether it is still held. A manufacturer Part takes its supplier Parts with it, and a location's stock and sub-locations move to its parent. An existing location, such as 43, can be deleted too. `fake.changeOwnRecord(model, pk)` edits an attachment or parameter.
A read of a missing stock item, Part or attachment answers the recorded 404 with DRF's "No <model> matches the given query." detail (`stock_read_deleted.json`, `part_read_deleted.json`, `attachment_read_deleted.json`); any other missing record's names its model the same way, read from the source, not recorded.
A manufacturer or supplier Part create that names a deleted record is refused with DRF's 400 `Invalid pk`, also read from the source.
`src/execution/apply.service.stock-line-sequence.integration.test.ts` injects these between every pair of calls an attempt makes, including after a send and before its result is retained (the `response_received` checkpoint), and between attempts, along with a supervisor stop that proves a committed intent unsent, a late link landing between a settle's scan and its record, and changed or deleted items and Parts.
`src/execution/deleted-part-effects-sequence.integration.test.ts` does the same for Part attachments, Part images and gaps fills whose Part is deleted, along with their own records being deleted, edited or left on no Part (`DELETED_PART_SEEDS`, `DELETED_PART_FIRST_SEED`, `DELETED_PART_TRACE`).
`src/execution/deleted-created-records-sequence.integration.test.ts` does it for the records a run creates, deleting any of them between two calls (`CREATED_RECORD_SEEDS`, `CREATED_RECORD_FIRST_SEED`, `CREATED_RECORD_TRACE`).
`src/execution/apply.service.existing-parts-sequence.integration.test.ts` does it for changes to an existing Part, whose values, lock, purchaseable flag, templates, company parts and companies others change (`EXISTING_PART_SEQUENCE_SEEDS`, `EXISTING_PART_SEQUENCE_FIRST_SEED`, `EXISTING_PART_SEQUENCE_TRACE`).
`src/review/prepare-selection.service.released-sequence.integration.test.ts` does it across rounds: it prepares and approves again what a run never made, with a second approval racing a settle (five fixed openings, then `runs('intake/released-rounds')` seeds).
Every offered recovery that runs without an injected stop, crash or cancel must add to the run's journal (an intent, a receipt or a conflict), and a run holds at most one unknown effect.
After the attempts it clears faults, lands every lost link and applies offered recoveries until the run settles, asserting that it does or that only unknowns with no attributed PK remain, which InvenTree alone can settle; verifying a confirmed step and changing or deleting an item are extra events that don't count as progress, and some resends are stopped before they are sent, which must leave the resend offered.
`STOCK_LINE_SEQUENCE_SEEDS` widens its seed search, and `STOCK_LINE_SEQUENCE_FIRST_SEED` starts it later, so a wide search can run as several processes.
`STOCK_LINE_SEQUENCE_PROFILE=lost_links` keeps every link send lost until a late commit, so seeds reach a lost resend and a label that stops one; run the search in both profiles.
`STOCK_LINE_SEQUENCE_TRACE=1` prints each passing seed's events, to check what a profile reaches.

## Recorded InvenTree 1.7.8

`inventree-1.7.8/` holds every request recorded from 1.5.0, sent again, and the requests 1.7 adds. Template creates, attachment deletes and the scan history are now sent by a superuser, and stock details no longer include `notes`. The `/5` behaviour answers from it. `src/inventory/inventree-1.7.8-recordings.test.ts` pins what the app has to follow.

- `minimal` is a non-staff writer with the roles designation asks for, plus add and change on part categories, and nothing else. Record a new write with it, so any other missing permission shows. The purchase order recordings are the exception: they were made on the local stack, whose writer holds every role.
- Purchase orders are in the `*order*` and `sequence_receive*` files. `src/inventory/inventree-1.7.8-order-recordings.test.ts` pins what they show.
- `docs/InvenTree API.yaml` is 1.7.8's schema. The 1.5.0 tests read the statuses its schema declared from `inventree-1.5.0-statuses.json`.

## Browser fixtures

Use only an explicitly owned test sandbox and a free port. Avoid retained services and real credentials. Verify the fixture’s cleanup and process ownership before starting it. Scripted responses demonstrate rendering and interaction. Check real transactions separately.

## VM pairing fixtures

Pre-generated test-only mTLS pairings live under [vm-pairing](vm-pairing/README.md).
