# Intake fixtures

**Purpose** — Model the inventory boundary faithfully when exercising approval and recovery.

**Include** — Owned fake behaviour, fault placement and isolation requirements for browser fixtures.

**Exclude** — See [testing](../../TESTING.md) for tier choice and [execution](../../src/execution/ARCHITECTURE.md) for the production effect contract.

Keep fixture replies inside contract bounds. Cite the server implementation beside simulated state transitions. Pin identities and versions when ordering matters. The fake cannot establish live permissions or concurrency guarantees.

## The fake's InvenTree 1.5.0 behaviour

The owned inventory fake (`tests/fixtures/inventory-fake.ts`) has three behaviours. `owned-fake`, the default, is the one `/1`–`/3` runs and their tests use.
`inventree-1.5.0` answers as the recorded 1.5.0 server for the endpoints `owned-fake-effects/4` adds or changes: token authentication with a writer and a reader token, the API root and identity reads, stock creates and reads, barcode scan, link and unlink, and `/api/attachment/`.
`manualFixture({ fourth: true })` provisions a `/4` deployment on it, and `pnpm dev`'s mock runs it (`src/dev/fake-main.ts`).

`tests/fixtures/inventree-1.5.0-fake.ts` builds each reply from its recording in `tests/fixtures/inventree-1.5.0/` and cites it, and `tests/inventory/inventree-1.5.0-fake.integration.test.ts` replays the recordings against the fake. Its routes fall into three groups:

- **Recorded routes** (`RECORDED_ROUTES`) answer from the recordings. On them, a request the recordings don't cover gets 501 `fake_unmodelled` rather than a guessed answer.
  Attachment and Part image downloads follow the local stack's media proxy as task 7 recorded it (`sequence_media_proxy_download.json`, `sequence_part_image_proxy_download.json`): any known token, writer or reader, gets the uploaded bytes with `Content-Disposition: attachment`, no token or an unknown one gets the recorded 401, and a missing file gets the recorded empty 404 (`sequence_deleted_attachment_file.json`).
- **The `/3` scope's other routes** (`OWNED_FAKE_ROUTES`: Match's reads, record and catalogue reads, Part, parameter, company and location creates, Part image and parameter `PATCH`) keep the owned fake's answers, each noted with what is unrecorded or differs.
  A Part create stores its tags as recorded.
- **Every other route** gets 501 `fake_unmodelled`.

### The `/5` behaviour

`inventree-1.5.0-fifth` adds the requests `/5` sends, and checks the writes it shares with `inventree-1.5.0` more strictly. `/4`'s behaviour answers 501 on the routes only `/5` has: the category and template lists and creates, the link create, the company list and a stock `PATCH`. It also refuses stock details in a create, and attachments on manufacturer parts, supplier parts and companies.
On the shared routes it keeps its own answers, such as storing any company create or parameter `PATCH`.
`manualFixture({ fourth: true, fifthFake: true })` runs a `/4` deployment on it, for tests that send `/5` requests themselves: the database admits no `owned-fake-effects/5` deployment yet.
`tests/inventory/inventree-1.5.0-fifth-fake.integration.test.ts` replays the recordings against it.

- **Catalogue** (`inventree-1.5.0-catalogue-fake.ts`): category, parameter template, category-template link and manufacturer creates with each kind's uniqueness rule and refusal, and the category, template and company lists.
- **Stock details and tags** (`inventree-1.5.0-stock-details.ts`): the details in a create, the recorded six-field `PATCH`, and a tags `PATCH` that replaces the whole set and keeps a tag's existing spelling. `fake.holdTag(name)` has another record hold a tag.
  Tag reads are ordered by name, which matches the one pair recorded and is no evidence of InvenTree's order: compare longer lists as sets.
- **Other writes** (`inventree-1.5.0-owned-writes.ts`, `inventree-1.5.0-parameters.ts`): Part, location, supplier company, manufacturer and supplier part and parameter creates, and Part image and parameter `PATCH`es.
  The older handlers store them once `checkOwnedWrite` finds the request recorded, or one the app sends for `/4`, with values and records InvenTree could take.
- **Lists and attachments** (`inventree-1.5.0-fifth-fake.ts`): manufacturer and supplier part lists include the ones the run created. Attachments also go on manufacturer parts, supplier parts and companies; categories and locations are refused. Attachment lists cover Parts, stock items and manufacturer parts.

**Seed what a write names.** Seed categories, links, Parts and existing company parts with `fake.seedMatch`, templates and companies with `fake.seedCatalogue`. These get 501 when a record they name isn't held: a link, a child category, a manufacturer or supplier part, an attachment on one, on a company or on a stock item, a parameter create or `PATCH` (its template), and a list with `part_detail`.
Reads of unseeded categories and templates below PK 14001, and companies below 12001, still give the owned fake's placeholders, such as "Resistors", and a create under a placeholder's name gets 501. The Part and stock lists show only seeded records.

**Left out of replies.** `part_count`, `parts_supplied`, `parts_manufactured`, `data_numeric` and `updated_by` are recorded, but the fake doesn't work them out for other records, so it leaves them out. `in_stock` for a status other than 10 and `tracking_items` after a `PATCH` were never recorded.

**Refused with 501**, because nobody recorded InvenTree's answer: units other than `ohm` on a new template (except the two recorded refusals, `bogons` and units on a checkbox), a partial detail `PATCH`, a repeated Part, parameter or company part, and an attachment whose file name is taken. Record the real answer before modelling one.
A few answers come from 1.5.0's source instead, each cited as not recorded: a unit price of zero is stored and read back as `0`, and a template's choices, checkbox and `ohm` values.

These faults store the write, then lose its reply: `category_create_lost`, `template_create_lost`, `category_link_lost`, `manufacturer_create_lost`, `manufacturer_part_create_lost`, `supplier_part_create_lost`, `parameter_update_lost`, `stock_tags_lost`, and `attachment_drop_<model_type>` for one kind of record where `attachment_drop` takes every upload. A refused request answers as it would without the fault.
`stock_tags_deferred` loses the reply and holds the update until `fake.commitDeferredTags()` lands it or `fake.dropDeferredTags()` drops it. `stock_tags_partial` leaves the last tag out of tags reads.
`parameter_changes_after_read` answers the next parameter detail read, then changes the value to another its template takes and clears itself; with no such value it answers 501.
The earlier behaviours ignore these names, except `attachment_drop`, which `/4` has too.

The `/5` tables live in a test's own database:

| Table                                | Set by                                                      | Cleared by                                             | Read by                                                |
| ------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| `fake_template`                      | `seedCatalogue`, a template create                          | Never                                                  | Template lists and reads, link and parameter checks    |
| `fake_company`                       | `seedCatalogue`, a manufacturer create                      | Never                                                  | Company lists and reads, company and attachment checks |
| `fake_stock_detail`                  | A stock create, a detail or tags `PATCH` (marks it edited)  | The item's deletion                                    | Stock and barcode replies                              |
| `fake_stock_tag`                     | A tags `PATCH`, a deferred one when it lands                | The next tags `PATCH` on the item, the item's deletion | Tags reads, tag spelling                               |
| `fake_tag` (every tag name ever put) | A tags `PATCH`, `holdTag` (marks it held by another record) | Never                                                  | Tag spelling                                           |
| `fake_deferred_tags`                 | A tags `PATCH` under `stock_tags_deferred`                  | `commitDeferredTags`, `dropDeferredTags`               | `commitDeferredTags`                                   |

### Faults and changes by others

Faults on the `fake_control` row exercise the `/4` steps: `drop_response`, `stock_two_rows`, `scan_unreadable`, `scan_lost`, `key_taken`, `link_lost`, `link_deferred` (the link's reply is lost and it commits only when `fake.commitDeferredLinks()` runs, as InvenTree would on arrival, or never when `fake.dropDeferredLinks()` drops it), `attachment_drop`, `attachment_wrong_bytes` (a download serves other bytes), `attachment_redirect` (a download redirects to another host), `attachment_large_404` (a download answers 404 with a page over 64 KiB, which is not recorded and stands for another proxy's error page), `read_unavailable` and `endpoint_not_found` (a stock item or Part read answers the recorded unknown-route 404).
`fake.keyItem(pk, data)` puts another writer's barcode on an item, `fake.takeFromItem(pk)` changes its quantity and `fake.deleteItem(pk)` and `fake.deletePart(pk)` delete a record with its attachments; a Part also takes its parameters, stock items and manufacturer and supplier Parts, under the `owned-fake` behaviour too. The owned fake's `/3` stock attachments, a protocol InvenTree doesn't have, go with their items.
The `part_read_*` and `own_read_*` faults (`detailReadFault`) answer a Part read, or an attachment or parameter read, with something that doesn't say whether the record exists.
An attachment or parameter whose create names a deleted Part is stored all the same, on no record, and a deleted Part's stock items leave their attachments behind; both are read from 1.5.0's source, not recorded.
`fake.deleteOwnRecord(model, pk)` and `fake.changeOwnRecord(model, pk)` delete or edit one attachment or parameter, and `fake.ownRecordExists(model, pk)` says whether it is still held.
A read of a missing stock item, Part or attachment answers the recorded 404 with DRF's "No <model> matches the given query." detail (`stock_read_deleted.json`, `part_read_deleted.json`, `attachment_read_deleted.json`); a missing parameter's names "Parameter" the same way, read from the source, not recorded.
`src/execution/apply.service.fourth-effects-sequence.integration.test.ts` injects these between every pair of calls a `/4` attempt makes, including after a send and before its result is retained (the `response_received` checkpoint), and between attempts, along with a supervisor stop that proves a committed intent unsent, a late link landing between a settle's scan and its record, and changed or deleted items and Parts.
`src/execution/deleted-part-effects-sequence.integration.test.ts` does the same for `/3` and `/4` Part attachments, Part images and gaps fills whose Part is deleted, along with their own records being deleted, edited or left on no Part (`DELETED_PART_SEEDS`, `DELETED_PART_FIRST_SEED`, `DELETED_PART_TRACE`).
Every offered recovery that runs without an injected stop, crash or cancel must add to the run's journal (an intent, a receipt or a conflict), and a run holds at most one unknown effect.
After the attempts it clears faults, lands every lost link and applies offered recoveries until the run settles, asserting that it does or that only unknowns with no attributed PK remain, which InvenTree alone can settle; verifying a confirmed step and changing or deleting an item are extra events that don't count as progress, and some resends are stopped before they are sent, which must leave the resend offered.
`FOURTH_SEQUENCE_SEEDS` widens its seed search, and `FOURTH_SEQUENCE_FIRST_SEED` starts it later, so a wide search can run as several processes.
`FOURTH_SEQUENCE_PROFILE=lost_links` keeps every link send lost until a late commit, so seeds reach a lost resend and a label that stops one; run the search in both profiles.
`FOURTH_SEQUENCE_TRACE=1` prints each passing seed's events, to check what a profile reaches.

## Browser fixtures

Use only an explicitly owned test sandbox and a free port. Avoid retained services and real credentials. Verify the fixture’s cleanup and process ownership before starting it. Scripted responses demonstrate rendering and interaction. Check real transactions separately.
