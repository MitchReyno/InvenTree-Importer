# Design assessment

## Context and grounding

The app already has every layer this change needs, and `/3` (#316) is a worked example of adding a kind of effect through all of them:

1. a capture value;
2. a records read with a proposed value and a source chip;
3. a confirm action;
4. a fact bound into review;
5. a preparation read of the target;
6. a sealed plan entry;
7. an executor step with committed intent and confirmation;
8. a fake that models the endpoint;
9. a preview row and a result row.

This change adds about a dozen kinds through the same layers. That breadth makes it complex, though few of its decisions are new.

Grounding, from the investigation of 2026-12-11:

- **Capture.**
  - Lot context lives in `capture_context` (migration 0012), with batch defaults in `capture/batch-defaults.service.ts` and selections and history in `capture/capture.service.ts`.
  - Location and supplier drafts (`capture/locations.service.ts`, `capture/catalogue.ts`) are the pattern for catalogue drafts.
  - Examine already proposes `date_code`, `packaging {kind, seal}`, `condition`, `nos_signals` and `nsn` (`contracts/src/processing.ts`, `examine-identity/1`).
- **Records.**
  - Proposed values and the "Not supported yet" texts are in `contracts/src/records-proposed.ts` (`existingPartUnsupported`), `contracts/src/catalogue-assessment.ts` and `contracts/src/records-projection.ts`.
- **Preparation.**
  - `review/stage-plan.service.ts`, `review/effects-plan.service.ts` and `review/preparation/preparation-tree.ts` build the plan.
  - `review/prepare-selection.service.ts:110` refuses a selection whose plan exceeds `MAX_PLAN_EFFECTS` (100) or `MAX_PLAN_BYTES` (262144) from `execution/effects/effects-plan.ts:275-280`.
- **Executor.**
  - Bodies are in `execution/effects/effects-body.service.ts` (`copy_category_parameters: false` for new Parts).
  - Expected-value re-reads exist for `/3` fills (`effects/stage-effects-*`).
  - Attachment responses are bounded at 20 MiB (`execution/response.ts`).
- **Media.**
  - The media decoder uses `pdfjs-dist` 6.4.299, `sharp` and `@napi-rs/canvas` (`media-decoder/package.json`). It renders and reads PDFs but can't write them.
- **Research fetch.**
  - `research/source-policy.ts` canonicalises URLs, pins public DNS answers, refuses protected origins and bounds URL and answer counts. `research/source-fetch.ts` performs the bounded fetch.
- **CLI reference.**
  - `backend/src/invimport/inventree/stock.py` and `stockimport.py`: stock body, tags `PATCH`, status mapping, notes rendering.
  - `parts.py`: category, template and manufacturer creation.
  - `datasheets.py`: placement, page cut, "Datasheet (full document)".
  - `archive.py`: deterministic zip.

## Goals and constraints

The [proposal](proposal.md) defines the outcome. The delta specs define the behaviour: `capture-records`, `review-records`, `approval-preparation`, `apply-execution`, `inventory-target-protection` and `capture-media`.

Constraints:

- **Every written value is confirmed.** Context and proposals never become effects silently (`capture-batch-settings` "Explicit retained settings and context").
- **One approval, one journal.** No new write path outside the executor.
- **Executor guarantees hold.** These are intent before send, one send, unknown kept unknown, and no adoption by search. One exception, BI-042's own-key barcode scan, is unchanged.
- **Retained approvals keep their meaning.** `/1`–`/4` plans keep their bytes and builds.
- **Lands on BI-042.** `/5` extends `/4`: real reply decoding, barcode attribution, stock attachments, manifest gating.

## Decisions and alternatives

### D1. One plan version, `bench-effects-plan/5`, for every new kind

**Choice.** One version adds all the kinds this change brings. It runs under `owned-fake-effects/5` and `inventree-effects/2`, and is built as `bench-effects/5`. Delivery is staged: tasks 5, 10, 11, 6 and 7 each add kinds to the `/5` encoder, decoder, executor and manifests behind a capability that is not provisioned until the last behaviour PR merges, so `/5` is never qualified in a partial state. Until a task adds a kind, a `/5` deployment refuses it at preparation as `/4` does.

**Rejected.**

- **A version per kind (`/5` stock details, `/6` catalogue, and so on).** Each version needs a manifest, a fake mode, a qualification and, with no cutover (BI-042 D8), a wipe and new provisioning of every target on the version before. Five of those cost more than staging the code behind an unprovisioned capability.
- **Extending `/4` in place.** That changes the meaning of retained `/4` approvals, which the plan-version rule forbids.

**Trade-off.** Kinds merged early can't be used until `/5` is provisioned, so their value arrives together at the end.

### D2. Stock details as lot selections, proposed from Examine and context

**Choice.** Each detail is a new selection field on the lot, with the same five modes and immutable history as quantity (`capture-records` "Capture selection modes and history"):

- batch, tags, packaging kind and seal, condition, notes, unit price and currency, approximate mark;
- batch defaults for batch, tags, packaging and currency, as `capture_selection` rows with no subject, like the quantity and location defaults.

**Proposals.** The records read shows each detail's proposed value with its source:

- Examine for date code, packaging, seal, condition, NOS, NSN and, while its quantity estimate stands, the approximate mark;
- lot and batch context for tags, and the lot's and batch's notes;
- Research for stock notes.

Confirm writes a selection with the operator as actor. A value's source is derived, as for Part fields: a field is credited to the step whose current proposal it still matches, and only while the lot holds it as its own (one inherited from a default is the operator's). Examine's free-text condition maps to the nearest of the five through a fixed keyword table, shown with the original text.

A detail the operator has decided is never re-proposed: a different value makes the proposal a suggestion, which Confirm all leaves out. Tags follow the same rule as a whole: once the lot's own tags are set, cleared or unknown, proposed tags are suggestions. A tag's Confirm sends `add_tags`, which the server adds to the lot's own tags as they stand when it applies, refusing past 32 (`tags_too_many`). Confirm all never drops a tag: one past the 32 a lot holds is listed by name as not fitting, and the operator confirms the ones they want. The approximate mark's Confirm also sets Examine's estimate as the quantity, as Confirm all does, since the mark describes that count.

**Edits from an earlier read.** No accepted write changes a stock field away from a value its writer didn't see. The server enforces this per field, so it holds for every client path:

- Each field a stock edit sends carries its `base`: the lot's own selection, or the default, it was edited from (`tags` for `add_tags`). An edit without one is refused (`stock_base_missing`).
- Inside the batch's locked transaction the server reads the values as they stand. A sent field whose value would change but no longer holds its base refuses the whole edit (`stock_field_changed`, 409), naming those fields in the error's `fields`, and nothing is written. A sent field already holding the value sent writes nothing, whatever its base.
- `add_tags` still merges with the tags as they stand, but only while tags were only added since its base. A tag removed, or tags cleared, since the Confirm was shown refuses it, so a removed tag never comes back.
- Review's stock editor takes each field's base when the operator starts editing it. When the batch is read again with that field saved otherwise, the editor shows "Changed since you started editing: now X." beside the field, and Save waits until the operator takes the new value or keeps their own, which sends it with the new value as its base. An edit the saved value has caught up with is done. A Confirm's base is the proposal state it was shown against.
- Batch settings send all four defaults with their bases: the defaults as the fields last took them (on load, on following a newer save, and on each acknowledged save). The base is added as the save is sent, so a save acknowledged in between moves it on. A refusal reads the batch, and the panel shows each changed default the same way; keeping or taking one resends the settings at the same revision.

The revision check (`revision_conflict`) still refuses a write made against an earlier revision; the base check covers what an explicit "Keep my edits" or "Load current values, keep this draft" sends over a newer one.

A split's children start with the lot's own stock details, and a merged lot with each detail the source lots agree on, else `unknown`, as a merge treats context: a value the lots disagree on is one the operator must choose, and inheriting the default would hide that. Neither carries the approximate mark: a child's or merged lot's count is the one the operator typed, which is exact. A detail left `unknown` adds nothing, so Review says it is undecided rather than showing the batch default: the stock record lists it as such, and the editor shows it beside the field, with a way to take the default (`inherit`). Emptying it is an edit too, as the editor compares selections, not text. In Batch settings, only defaults the operator changed can conflict; one they left alone follows the value saved since.

**Lead session.** A stock-only lot edit marks the lot operator-edited, as any other lot edit does. Otherwise the lead could move the lot's observations away from the batch, price or tags just set, leaving them on items they don't describe. The brief's `lot_edit` entry follows from the mark, so the lead is told of the edit.

**Plan.** Preparation reads confirmed selections only, and binds them into the lot's review facts, so an edit needs review again.

**Rendering (CLI `stockimport.py`).**

- Packaging: `"<kind>, <seal>"`; one that doesn't fit 50 characters is refused (`packaging_too_long`), never truncated.
- Notes: Markdown as the CLI renders them: this stock's own notes as bullets (the lot's notes, the batch's notes, Research's stock notes), then Examine's markings; only when non-empty.
- Status: as in the spec.

**Create body (task 1 recordings).** Unlike tags, a 1.5.0 stock create stores batch, packaging, status, notes, purchase price and currency, and a `PATCH` stores them too (`sequence_stock_create_details.json`, `sequence_stock_patch_details.json`). So the stock create carries every detail but tags. InvenTree's handling of these fields shapes what the plan may send:

- **Status.** InvenTree accepts an unknown status code with 201 and replies with status 10 (`stock_create_status_invalid.json`), so the plan sends only the four codes the condition mapping names.
- **Price.** InvenTree rounds a price to six decimal places without refusing it (`0.1234567` comes back as `0.123457`) and replies with a JSON number, where the schema declares a decimal string. Capture therefore refuses a unit price with more than six decimal places (`price_too_precise`), and the `/5` decoders accept a number and compare it as a decimal. Trailing fractional zeros carry no precision, so `1.50` is stored as `1.5`. A zero price is allowed: the CLI takes any number as a unit price, and a free part has one.
- **Currency.** A price sent without a currency is stored in the server's default currency (USD on the local stack). A currency the server doesn't offer is refused with `"<code>" is not a valid choice.` and creates nothing.
- **Lengths.** Packaging over 50 characters and batch over 100 are refused, not truncated.

**Rejected.**

- **Reading Examine values straight into the plan.** That breaks the confirmed-values constraint.
- **Using the existing lot context `tags` column as the stock tags.** Context is human input that "MUST NOT silently become approved effects". It stays context and is proposed.

### D3. Stock tags are a separate step after the barcode link

**Choice.** The `/5` stock line is create → link (BI-042) → `PATCH /api/stock/<pk>/?tags=true {tags}` → read-back.

**Why separate.** BI-042 task 1 recorded that a 1.5.0 stock create echoes `tags` in its reply but never stores them, with or without `?tags=true`; only a `PATCH` stores them, and only a read with `?tags=true` shows them (`sequence_stock_tag_writes.json`). A create can't set tags, and its reply can't confirm them. The CLI sets them with a separate `PATCH` for the same reason.

**Confirmation.** Only a read with `?tags=true` showing the planned set; the `PATCH` response alone never confirms. The read is compared with the plan as a set, ignoring order and case, because task 1 recorded that:

- a tags `PATCH` replaces the item's whole set, and sending the same set again leaves it unchanged;
- a read lists tags in its own order, not the order sent;
- a tag that already exists on the server in another case keeps the server's spelling, so `BI043-…-MIXED` reads back as the existing `bi043-…-Mixed` (`sequence_stock_tags_replace.json`).

An exact comparison would settle a planned `NOS` as `tags_conflict` on any server that already holds `nos`.

**Read before the update.** Each update, first or resent, follows its own read with `?tags=true`. An update replaces the item's whole set, so one sent to an item that already holds a tag would erase it. A read showing any tag before the first update settles the step as `tags_conflict`, with nothing sent. The CLI doesn't read first: it tags an item it created moments earlier. The app can resume the step much later.

**Limit.** InvenTree has no conditional update. Tags someone adds between that read and the update are replaced, and nothing shows it. A lost first update can also land late, over tags someone set after a read-back found none.

**Recovery.** The step's newest read-back decides:

- No tags at all: offer `resend_tags`. A late commit of the first update sets the same tags as the resend. The resend reads first and sends only while the item still has none; if it already holds the planned set, it only reads back.
- The planned set: confirmed.
- Any other set: `tags_conflict`, terminal for the step. This includes an item holding only tags the plan doesn't name, since a resend would erase them.
- An unreadable reply: still unknown, with another check offered.
- Item deleted: `own_record_missing`, terminal, by the rule every create follows. Tags are a field of the item, so its deleted-record 404 is the proof. An update never sent gets no conflict; it is marked as never to be sent.

Resends aren't limited in number, unlike a link's. Each needs a newer read-back showing no tags, and repeating one is harmless.

**Rejected.** Tags in the create body: InvenTree drops them, while the reply suggests otherwise.

### D4. Catalogue drafts and their creates

**Choice.** Drafts follow the location and supplier draft pattern: a draft table per kind with a draft identity, revision checks and immutable versions.

- **Categories** name a parent by InvenTree PK or draft identity, with cycles refused.
- **Templates** carry name, units, choices and checkbox.
- **Links** pair a template and a category, each by PK or draft identity.
- **Manufacturers** carry a name.

**Preparation.** Preparation includes a draft only when a selected lot uses it, directly or through a parent chain. It orders the creates as a dependency graph: parent → child, category/template → link, all → Part. It checks each draft against InvenTree's own uniqueness rule and blocks a clash with `catalogue_record_exists`.

The rules, recorded in task 1, differ by kind:

| Kind         | InvenTree refuses a create when                                                                                                                    | Refusal                                                                                                                    | Preparation's read                                                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Category     | the same name, in the same case, exists under the same parent; the top level counts as a parent                                                    | `non_field_errors`: "Duplicate names cannot exist under the same parent"                                                   | category list with `parent` (or `top_level=true`) and `name`; `name` matches the whole name in the same case (a prefix finds nothing), and `parent` lists only direct children |
| Template     | a template of the same name exists anywhere, in any case                                                                                           | `name`: "Parameter Template with this Name already exists." or, for another case, "Parameter template name must be unique" | template list with `search`, which ignores case, compared by name ignoring case; the `name` filter matches the whole name in the same case and misses a case-only clash        |
| Link         | the category and template are already linked                                                                                                       | `non_field_errors`: "The fields category, template must make a unique set."                                                | the existing category parameter read for the category                                                                                                                          |
| Manufacturer | a company of the same name, in the same case, has the same email, whatever its roles, so a supplier-only company clashes too; a draft has no email | `non_field_errors`: "The fields name, email must make a unique set."                                                       | company list with `name` and no role filter, matching the whole name in the same case, checking for an empty email                                                             |

InvenTree accepts a category or company whose name differs from an existing one only in case.

**Within a batch.** The same rules hold among a batch's own drafts. Template names are compared after JavaScript's `toUpperCase`, as InvenTree's case-insensitive check compares them in upper case. For letters whose full case mapping differs from a per-letter one, such as `ß`, the database may compare differently; InvenTree's refusal at create time remains the last check. A manufacturer draft and a supplier company draft from Batch settings become one InvenTree company, so neither can take the other's exact name (`company_draft_name_taken`), whichever is drafted first (`manufacturer_create_clashes_with_supplier.json`). A proposal Review offers uses the batch's active draft with the same key rather than drafting a twin.

**Text.** InvenTree cleans every string of these creates and refuses HTML-like text (`CleanMixin`, InvenTree/mixins.py; `SAFE_FIELDS` is empty for all four kinds). The plan therefore holds each name, unit and choice as InvenTree will store it, by the rule PR-E uses for stock text. Text it would refuse, an emptied value, two choices that become one, and units or choices on a checkbox block the lot with `catalogue_draft_refused`, naming the draft. Two drafts that become one record once cleaned, or once a draft they name has been created, block with `catalogue_draft_repeated`. A Part's value that isn't one of its drafted template's choices blocks with `catalogue_value_refused`.

**Reads.** Each list is read in full, at most five pages of 100, before a missing record counts as missing. A refused, partial or unreadable list blocks with `inventory_read_unavailable`, naming the draft. A category that a list was filtered by is then read itself, because the link list of a deleted category holds every category's links. A name that more than 500 records match can't be checked, and the message says so.

**Records an earlier run made.** Each one the plan uses is read again, and blocks naming its draft when it can't be read (`inventory_read_unavailable`) or can no longer be used (`target_choice_changed`), such as a disabled template. Its name isn't compared, since someone may rename it in InvenTree. A draft changed since that run (`prior_record_spec_changed`), or whose record that run hasn't confirmed (`prior_record_unconfirmed`), is named too.

**Names that differ only in case.** InvenTree accepts a category or company beside one whose name differs only in case, so this never blocks. The draft's preview row notes the existing record: "InvenTree already has “Memory”, which differs only in case". A read that fails leaves no note.

**Executor.** Creates use the ordinary record-create rules:

- the PK from the reply;
- unknown on a lost reply, blocking dependants;
- never adopted by name.

InvenTree validates template units, and a refusal names the field: `units`: "Invalid physical unit" (spec "Template units refused"). The create stays unknown, as any refused create does (#1244), and its result names the refused fields. InvenTree also refuses units on a checkbox template ("Checkbox parameters cannot have units"), so a checkbox draft can't have units.

**Use in a batch.** A Part's capture-side spec names a draft by `{draft_id, kind}` where it would name an observation: its category, a parameter's template and link, and its manufacturer. A `/5` plan's spec names a draft the same way; earlier versions' specs hold observations only, so there Review blocks a Part that uses a draft with `catalogue_draft_unplanned` and the records read marks each draft `catalogue_unapplied` while `catalogue_create` is not admitted. Review offers "create as draft" only when the capability admits creation; otherwise the proposal shows why the deployment can't create it. A category offer is drafted under a parent the operator chooses, starting at the Part's category. Mapping a template across Parts leaves out each Part in a draft category, which has no existing mapping to take, and each Part whose parameter uses a link draft, since the mapping carries no base; the server refuses such a Part unless it is left out (`record_base_missing`).

**Edits from an earlier read.** Every draft update sends the fields it changes (`set`) with the values it read (`base`); the server refuses the whole edit with `catalogue_draft_changed` and the changed fields when a base no longer holds, and a retire sends the version it read. A record edit that chooses or leaves a draft sends the field as it read it (`base`), refused with `record_field_changed`; removing a parameter that names a draft sends the parameter it removes. Review's draft editor keeps each typed field with the saved value it began from, as the stock editor does, so a field saved meanwhile is shown in the fields left alone, and a field the operator typed is kept or taken on its own. Bases compare by value with object keys sorted, as jsonb reorders them. A link is never updated, only retired and drafted again. A draft a Part or another draft names can't be retired (`catalogue_draft_in_use`).

**Rejected.** Writing `categories.yaml`, which Mitch decided against on 2026-12-11.

### D5. Existing-Part changes re-read their expectation before writing

**Choice.** Each change on an existing Part carries the state it expects:

- a parameter value change: the value Review showed;
- a new manufacturer part or supplier part: absence for that company, proved by a complete list;

Preparation reads the expectation, and the executor re-reads it immediately before the write. A mismatch at either point settles without a send. This reuses the `/3` fill pattern (`stage-effects-*`), where a fill expects emptiness. Here the expected value may be non-empty.

**Rejected.** Comparing only at preparation, which leaves the approval-to-run window open; `/3` already closed that window for fills.

### D6. Datasheet placement, page extracts and fetched copies

**Placement.** For a Part with a confirmed datasheet, the plan attaches it to:

- the Part, commented `Datasheet`;
- the lot's manufacturer part, when there is one, also commented `Datasheet`.

With a confirmed page range, the extract takes `Datasheet` and the whole document takes `Datasheet (full document)` (CLI `datasheets.py`). An existing Part still gets a datasheet only through BI-022's gaps fill ("Datasheet fills are attachments"), unchanged: one file, only when it has no `Datasheet` attachment, and the file may be an extract. A URL-only datasheet blocks, as BI-022 says, and the record offers Fetch PDF. `/5` adds the new-Part pair, the manufacturer part copy and extracts.

**Extracts.** The media decoder gains a `pdf-page-extract` operation using `pdf-lib`:

- copy the requested pages into a new document, with no rendering, scripts, forms or annotations;
- reopen the result with the existing `pdfjs-dist` and check the page count.

The extract is retained as a derived version of the original (the same derivation table as crops, migration 0005), naming the range and the source digest.

Task 6 confirms `pdf-lib`'s license (MIT), release activity and encrypted-PDF behaviour. An encrypted PDF fails with `pdf_encrypted` and keeps the whole document. `qpdf` in the decoder image is the fallback if `pdf-lib` fails those checks.

**Fetched copies.** Fetch PDF is an operator command:

- it runs the research source fetch with its policy (`source-policy.ts`: canonical URL, public pinned DNS, protected origins refused, bounded redirects and size);
- it retains the body only if it starts with `%PDF-` and the decoder opens it;
- the retained media records the URL and fetch time as its source.

It never runs without the operator's action, and only from a Research datasheet URL on the record.

**Rejected.** Fetching during preparation or apply. That makes approval depend on a third-party server's response and puts external reads inside the executor's window.

### D7. Provenance: sealed basis, generated bytes

**Choice.**

- **Preparation** seals, per created or changed record, a provenance basis: the values written with their sources, operator edit revisions, evidence versions, web pages with read time, and the lots. It is retained as an artifact and referenced in the plan by digest, so it adds a fixed amount to plan bytes.
- **At run time,** after the record is confirmed, the executor builds the final document from the basis plus the run's confirmed PKs (the record's own and those it names), as canonical JSON. It commits the digest in the upload intent, then uploads.
- **Recovery** regenerates from the same basis and journal, and refuses with `generated_bytes_changed` if the digest differs.

File name: `provenance-<batch>-<kind>-<pk>-<digest8>.json`. Comment: `Import provenance`.

Attachments can't be made on locations or categories. Their provenance goes into the provenance of the Parts and stock that use them, under "created with".

**Rejected.**

- **Building the full document at preparation.** It needs the PKs, which exist only after the creates.
- **Inline provenance in the plan.** It would exceed `MAX_PLAN_BYTES` on a modest batch.

### D8. The import archive

**Choice.**

- **Built at preparation** as a store-only zip with fixed timestamps (1980-01-01), sorted paths and no extra fields. It holds:
  - present originals and crops;
  - notes;
  - observations and proposals as JSON;
  - the approval bytes.
- **Planned** as one attachment on the batch's supplier company, commented `Import archive`.
- **Not planned** when there is no supplier company or the archive is over 10 MiB, InvenTree 1.5.0's upload limit (BI-042 task 1), with the reason shown in the preview.
- **Written by a small module** (`execution/effects/archive-zip.ts`) with a golden-bytes test.

**Rejected.** `yazl`: deterministic only with care over options. A store-only writer is short and fully pinned by its test. Revisit if the module grows past a short file.

### D9. Plan size

**Choice.**

- **Per-version effect limit.** `/5` sets it to 300, because a lot can now carry up to a dozen effects: create, link, tags, image, two datasheets times two records, and provenance per record.
- **Plan bytes.** Stay at 262144, since bases and the archive are referenced by digest.
- **Earlier versions.** Keep 100.
- **Selection guard.** The existing guard in `prepare-selection.service.ts` still refuses an oversized selection, so the operator approves fewer lots.

Task 5 measures a realistic 20-lot batch from a fixture and records the effect count in `notes.md`. Tasks 10 and 11 check the limit again with their kinds.

**Rejected.** Splitting one approval into several plans. That breaks "one approval, one plan".

### D10. Fake behaviour for `/5`

The owned fake gains `/5` behaviour, each with a source citation (task 1 of BI-042 or of this change, the API yaml, or upstream source). Task 1's fixtures are in `intake-server/tests/fixtures/inventree-1.5.0/`, pinned by `inventree-1.5.0-parity-recordings.test.ts`.

- category and template create, category-parameter link create and manufacturer create, with each kind's uniqueness rule and refusal wording from D4's table;
- template units refused as `Invalid physical unit`, and units on a checkbox refused;
- `PATCH` stock with `?tags=true`, replacing the whole set and keeping an existing tag's spelling in any case;
- read with `?tags=true`, ordered by name, which matches the one pair recorded;
- stock details in the create: an unknown status answered as 10, a price rounded to six places and returned as a number (zero included, read from 1.5.0's source), an unoffered currency refused;
- a `PATCH` of all six stock details at once, with values InvenTree keeps as sent, which is all task 1 recorded;
- parameter update, for values the template takes (choices, checkboxes and `ohm` read from 1.5.0's source);
- the category, template and company list reads with D4's filters, and the manufacturer and supplier part lists with `count` and `next`;
- manufacturer part, supplier part and company attachments; category and location attachments refused.

A request the recordings don't cover gets 501 `fake_unmodelled`, never a guessed answer. The behaviour is `inventree-1.5.0-fifth`, and answers the routes `/4` uses too. `/4`'s behaviour is unchanged and refuses the routes only `/5` has. Four rules keep the fake from misleading a test:

- one table lists every request it answers, by method, path, content type and exact query, and refuses the rest before any handler runs. A new `/5` request needs a row there;
- requests, and the changes a test makes, run one at a time in the order they arrive, so a fault that holds a request open is refused;
- replies have numeric IDs, except the barcode link refusal, recorded as text, and no plain read holds a field that 1.5.0 puts only in a write's;
- a seed can't take a PK a create could be given.

`intake-server/tests/fixtures/README.md` describes its seeds, faults and limits.

## State, authority and failure behavior

### State table

| Field or record                                                                                                                                                                              | Meaning                                                                                                            | Set by                                                                                                                                                                                                                                                                                              | Cleared by                                                                                           | Read by                                                                                           | Invariant                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lot stock detail selections (batch, tags, packaging with seal, condition, notes, unit price with optional currency, approximate): `capture_selection` rows with `field` `stock_*` on the lot | The operator's choice per detail                                                                                   | A lot edit's `stock` member, sent from Review's stock record or by Confirm and Confirm all, with the operator as actor (`add_tags` adds to the lot's tags as they stand then); a split copies the lot's own selections to each child, and a merge writes each one the lots agree on, else `unknown` | Never; a later selection supersedes                                                                  | Records read; review facts and preparation from task 5                                            | Immutable history; tags stored normalised (`nsn:dddd-dd-ddd-dddd`, no case-insensitive duplicates), at most 32; packaging text fits 50 characters; a set price is stored without trailing fractional zeros, has at most six decimal places and, on an active lot, resolves a currency, its own or the default; only `set` values are planned; an accepted write changes a field only from the base it sent, else the whole edit is refused (`stock_field_changed`); `add_tags` never brings back a tag removed since its base; a split or merge never carries the approximate mark |
| Batch default stock details (batch, tags, packaging, currency): `capture_selection` rows with `field` `stock_*` and no subject                                                               | Fallback for inheriting lots; lot tags merge with the default tags                                                 | Batch settings (`batch_settings` `stock_defaults`, every default on each save with its base, an unchanged one writing nothing) or a `defaults` edit                                                                                                                                                 | Never; superseded                                                                                    | Effective-value read                                                                              | A default can't `inherit`; the default currency can't be cleared while an active lot's price relies on it; an accepted save changes a default only from the base it sent, else the whole edit is refused                                                                                                                                                                                                                                                                                                                                                                           |
| `capture_lot.operator_edited` (existing)                                                                                                                                                     | The operator changed the lot, so the lead session keeps to suggestions for it                                      | Any operator lot edit, now including a stock-only one                                                                                                                                                                                                                                               | Never                                                                                                | Lead session tools, brief `lot_edit` entries                                                      | A lot with operator stock details can't have its observations moved by the lead                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `capture_catalogue_draft_identity` (batch, draft ID, kind)                                                                                                                                   | A catalogue record the batch may create: category, template, link or manufacturer                                  | A `catalogue_draft` `create` edit, from Review's "create as draft", with the first version in the same revision                                                                                                                                                                                     | Never; an ID is never reused, even after retirement                                                  | Every version insert (foreign key); create refuses a used ID (`catalogue_draft_exists`)           | One kind per identity, fixed for life                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `capture_catalogue_draft` versions (value, `retired`, `version` = the batch revision that wrote it)                                                                                          | The draft's value as of that revision; the newest unretired version is the draft                                   | `create`, `update` (only the fields in `set`, refused unless each `base` holds) and `retire` (refused unless its base is the newest version, and while a Part or draft names it)                                                                                                                    | Never; a later version supersedes, a retired one ends the draft                                      | Capture snapshot `catalogue_drafts`, records read, Part spec validation, preparation from task 10 | Immutable; parent chain acyclic; a checkbox template has no units; no two active drafts share InvenTree's uniqueness key, and no manufacturer draft shares a supplier company draft's name; a link pairs an existing or drafted template and category and never changes; unused drafts left out of plans                                                                                                                                                                                                                                                                           |
| Part spec draft references (`capture_selection` Part choice `{draft_id, kind}`)                                                                                                              | The Part uses a drafted category, template, link or manufacturer                                                   | Capture's Part editor, or a Review record edit sending the field as read; a `create` edit with `then` drafts and chooses in one revision                                                                                                                                                            | Never; a later choice supersedes                                                                     | Records read, review model (`catalogue_draft_unplanned`), match keys (a draft maker's name)       | Names only active drafts of the right kind; a draft parameter's link pairs its template with the Part's category; split and merge keep the spec as other choices                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Datasheet extract (derived media)                                                                                                                                                            | Pages cut from a retained PDF                                                                                      | Extract derivation after a confirmed range                                                                                                                                                                                                                                                          | Never; a new range makes a new version                                                               | Records, preparation                                                                              | Names its source digest and range                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Fetched datasheet (retained media)                                                                                                                                                           | A PDF fetched from a Research URL                                                                                  | Fetch PDF command                                                                                                                                                                                                                                                                                   | Removal, as other evidence                                                                           | Records, preparation                                                                              | Bytes are a PDF the decoder opens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Provenance basis artifact                                                                                                                                                                    | Inputs for one record's provenance                                                                                 | Preparation                                                                                                                                                                                                                                                                                         | Never; immutable with the approval                                                                   | Executor provenance step                                                                          | Plan references it by digest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Archive artifact                                                                                                                                                                             | The batch's evidence zip                                                                                           | Preparation                                                                                                                                                                                                                                                                                         | Never                                                                                                | Executor archive step                                                                             | Deterministic for the same evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `deployment_designation` row for an `inventree-effects/2` deployment                                                                                                                         | A designated target on `/5`                                                                                        | `pnpm apply:designate` for a target with no designation, in the same transaction as its `inventree-effects/2` deployment                                                                                                                                                                            | Never (append-only); a target on `/4` is not moved, its database is wiped and it is designated again | As BI-042: runner identity check, readiness, header, Settings                                     | One designation per target; a target already designated is refused (`designation_exists`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `/5` operation kinds: `stock_tags`, the four catalogue creates (below), `existing_part_change`, `provenance_attachment`, `archive_attachment`                                                | Journalled steps                                                                                                   | Executor                                                                                                                                                                                                                                                                                            | Never                                                                                                | Recovery, Added view                                                                              | Intent before send; generated bytes match committed digest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `executor_supported_operation` kinds `create_category`, `create_template`, `create_category_link`, `create_manufacturer`                                                                     | One catalogue draft's create                                                                                       | Reservation, for each draft the plan's Parts need that no earlier run made                                                                                                                                                                                                                          | Never                                                                                                | Executor, run states, result rows                                                                 | One per draft in a plan, after the creates it names; all admitted as capability kind `catalogue_create`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Plan `catalogue` (`/5` only)                                                                                                                                                                 | The drafts the plan's Parts need, in creation order, with their stored text and `prior`                            | `/5` plan encoder                                                                                                                                                                                                                                                                                   | Never; immutable with the approval                                                                   | Catalogue creates, their verification, the Parts that name them, preview                          | Exactly the drafts needed, in the one order `orderedCatalogue` gives; text is what InvenTree stores                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `executor_record_identity` kinds `category`, `parameter_template`, `category_parameter`, `manufacturer`                                                                                      | The create that stands for a draft in its source                                                                   | Reservation                                                                                                                                                                                                                                                                                         | Never                                                                                                | Preparation (`prior`), approval, reservation                                                      | One per draft and source, so a draft is never created twice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `manual_list_read_intent.subject_kind`                                                                                                                                                       | Whose list read this is: a lot's Match search or a catalogue draft's check, whose identity `lot_id` then holds     | Preparation, with the intent                                                                                                                                                                                                                                                                        | Never                                                                                                | Lot receipts (`lot` only), `requireCatalogueReads` (`catalogue_draft` only)                       | A prepared plan has exactly the reads its new drafts need, each answered                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Preview `catalogue_notes`, `choices`                                                                                                                                                         | The case-only match for a draft, and a template's choices                                                          | Preparation                                                                                                                                                                                                                                                                                         | Never; immutable with the preparation                                                                | Preparation tree and rows                                                                         | A note holds nothing back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Result `refused_fields`                                                                                                                                                                      | The fields InvenTree named when it refused a catalogue create                                                      | Derived from the retained reply on each read                                                                                                                                                                                                                                                        | Never stored                                                                                         | Changes (task 12)                                                                                 | Only on a refused catalogue create                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Review fact `stockDetails` on a lot (`manual-lot-review/3`), only when the lot has a detail to add                                                                                           | The details and tags the lot's stock item is added with, as the operator reviewed them                             | Derived by `materialize` from the lot's selections, the batch defaults and accepted agent facts each time review facts are built                                                                                                                                                                    | Never stored apart from the review's fingerprint; rebuilt on every read                              | Lot review fingerprint, stock detail gates, preview, `/5` plan encoder                            | Absent for a lot with no detail, so its fingerprint doesn't change; a change to any detail, its default included, voids the lot's review                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Plan stock line `details` and `tags` (`/5` only)                                                                                                                                             | The sealed values of the stock create's body and of the tags step                                                  | `/5` plan encoder                                                                                                                                                                                                                                                                                   | Never; immutable with the approval                                                                   | Stock create body, its verification, tags step, preview                                           | Only values InvenTree stores as sent; an undecided detail is absent; `/1`–`/4` lines have neither field                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `executor_supported_operation` kind `stock_tags`                                                                                                                                             | A stock line's one tags step                                                                                       | Reservation, for each `/5` line with tags                                                                                                                                                                                                                                                           | Never                                                                                                | Executor, run states, result rows                                                                 | Depends on its line's create and link; journalled as reads before the update, the update (`create`) and read-backs (`verify`)                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `executor_supported_conflict` reason `tags_conflict`, and `own_record_missing` on a tags step                                                                                                | The step settled without its tags confirmed: the item holds other tags, or it was deleted after an update was sent | Executor, naming the read that showed it                                                                                                                                                                                                                                                            | Never                                                                                                | Run states, result rows, recovery selection                                                       | Terminal: no later update is sent. Never recorded on a step already confirmed. `own_record_missing` is never recorded on one never sent                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `executor_supported_recovery` kind `resend_tags`                                                                                                                                             | The operator chose to send a lost tags update again                                                                | Recovery selection, while `tagsRecovery` offers it                                                                                                                                                                                                                                                  | Never                                                                                                | Executor, journal authorisation, runner dispatch                                                  | Offered only when the newest read-back, taken after the latest update, showed no tags; the update is sent only if a further read still shows none                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Rows not listed are unchanged: approvals, runs, intents, witnesses and BI-042's designation tables.

### Authority and failures

- Every new send goes through the manifest gate: `inventory-target-protection` "Target effect capability gating".
- Every new confirmation read is a named semantic read in "Target semantic read allowlist": tagged stock, Part parameters, manufacturer and supplier parts, and attachments on those records and companies.
- Unknown outcomes block dependants.
- Conflicts on expected-state changes are terminal for the step, with no send and no recovery offered. They don't fail the run.
- Archive and provenance failures never hide confirmed records (`apply-execution` "Apply attachment confirmation").

### Compatibility

- `/1`–`/4` are unchanged.
- Review shows the new kinds as "Not supported yet" with the reason on deployments without `/5` (spec "New category on an earlier capability").
- No cutover from `/4` to `/5` and no compatibility path, following BI-042's D8 (Mitch, 2026-12-21: development data is wiped, not migrated). `/5` is provisioned only in a new namespace or a new designation. `pnpm dev`'s mock starts in a fresh namespace on `/5`; an older mock namespace fails setup's normal validation (`invalid_dev_profile`), with no dedicated refusal (BI-042, Mitch, 2026-12-22).

### Security

- A fetched datasheet comes only from a URL already on the record, under the research policy.
- PDF extraction runs in the existing decoder sandbox, with no rendering for extraction.
- Provenance contains no secrets and no token, only names and values the operator saw.

## Verification strategy

| Outcome or risk                                                                                  | Check                                                                                                                                                                                                                                                   | Boundary              |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Stock details captured with history and defaults                                                 | PG tests on capture edits                                                                                                                                                                                                                               | Repository            |
| Proposed values appear and are confirmed with their source; unconfirmed context is never planned | Records read tests; frontend tests                                                                                                                                                                                                                      | Records read, UI      |
| NOS gate, catalogue order, existing-value expectation, plan size                                 | Preparation PG tests over fixture batches                                                                                                                                                                                                               | Preparation           |
| Each new executor step: confirmation, lost reply, conflict                                       | PG tests against the `/5` fake per step                                                                                                                                                                                                                 | Executor and fake     |
| Ordering and recovery across steps                                                               | Seeded sequence test injecting crash, cancel, fake faults and Review edits between create, link, tags, attachments and provenance, checking: no duplicate create, no tag or attachment on an unconfirmed record, generated bytes stable across recovery | Executor              |
| Deterministic archive and provenance bytes                                                       | Golden-bytes unit tests                                                                                                                                                                                                                                 | Builders              |
| Page extract correctness and safety                                                              | Decoder tests with a multi-page, an encrypted and a malformed PDF                                                                                                                                                                                       | Media decoder         |
| Fetch policy                                                                                     | Tests reusing research policy cases (protected origin, redirect, HTML reply)                                                                                                                                                                            | Fetch command         |
| Real server behaviour                                                                            | BI-042's local qualification script extended with the `/5` kinds                                                                                                                                                                                        | Local InvenTree 1.5.0 |

The fake proves only behaviour it models. Real-server claims rest on the local qualification.

## Migration, rollout and recovery

- **Migrations** (from the next free number after BI-042's):

  - stock detail selection columns or tables, and batch default columns;
  - catalogue draft tables;
  - the derivation kind for extracts and the media source kind for fetched copies;
  - `/5` operation kinds and result codes, each in the task that adds the kind;
  - manifest rows;
  - `/5` deployments, in task 5, since its executor tests provision them. Without it a `/5` deployment can't be inserted, because the database names the `/4` capabilities literally:
    - `executor_deployment_capability_check` (last replaced in `0070_owned_fake_fourth_effects.sql`) is replaced again to admit `owned-fake-effects/5` and `inventree-effects/2`.
    - Two build bindings pair each with `bench-effects/5`, like `0070`'s `executor_deployment_owned_fourth_build` and `0069_designated_inventree.sql`'s `executor_deployment_designated_build`.
    - Every designated-capability test in `0069` that compares with `'inventree-effects/1'` is replaced to accept `inventree-effects/2` as well: `deployment_designation_bound()` (a designation names a designated deployment), the `WHEN` clause of the `executor_deployment_designated` constraint trigger (a designated deployment commits only with its designation), and the `designated` flag in `executor_deployment_origin_target()` (designated capability exactly on a `designated-inventree` target, and its origin rules).
    - `target_profile_check` and `target_profile_bound()` name profiles, not capabilities, and stay as they are.

  All are additive or widen a check; no row changes.
- **Rollout:** behaviour PRs merge with `/5` unprovisioned. Task 8 provisions `pnpm dev`'s mock on `owned-fake-effects/5` in a new namespace, where an older mock namespace fails normal validation, and makes designation grant `inventree-effects/2`. A target already designated on `inventree-effects/1` is not moved: designating it again refuses with `designation_exists`, so it reaches `/5` only once the intake database holding its designation is wiped and it is designated again. The local stack does this with `pnpm inventree:dev reset --yes --database-server`; an external server needs Mitch's go-ahead.
- **Rollback:** before task 8, nothing uses `/5`. After it, moving back to `/4` means wiping the namespace or designation and provisioning `/4` again; earlier runs are not kept (BI-042 D8).
- **Retained effects** in InvenTree are not removed by rollback.

## Risks and open decisions

- **IPN numbering (deferred limit).** The app sets an IPN only when given. Automatic numbering needs category prefixes the app doesn't hold. Owned by a follow-up backlog item to be captured when this change's plan PR merges; listed in the plan PR body.
- **Cross-tool duplicates (inherited from BI-042).** A Part or stock item imported by the CLI is not found by the app's own-key scan. Unchanged by this change.
- **Purchase orders (BI-005).** The archive attaches to the supplier company until orders exist. BI-005 moves it to the order.
- **Descriptions (BI-015).** Manufacturer part, supplier part, new category and new template descriptions stay "Not supported yet" until BI-015.
- **`pdf-lib` fitness.** Confirmed in task 6; `qpdf` is the fallback.
- **Plan size.** The 300 limit covers the catalogue effects of one preparation, which holds at most ten lots, so a 20-lot batch is at least two. Measured for ten lots, each with its own new Part of nine parameters: 130 catalogue effects and about 125 KiB of plan (`notes.md`, PR-E). Task 10 measured the costliest catalogue case, ten lots each with its own new category, manufacturer and nine new category links: 230 effects and 134 KiB. Without a new category the same lots take 130. Task 11 adds an estimated eight a lot, so 300 fits ten such lots only when some share a category or have fewer parameters. Its measurement decides whether that is enough. Both limits refuse the selection and ask for fewer lots.
- **Case-only twins (decided 2026-12-24).** A draft whose name differs from an existing category or company only in case gets a note and doesn't block (D4).
- **Category permission.** `/5` creates categories and category links, which need InvenTree's `part_category.add`. The shared roles list doesn't ask for it, since `/4` never uses it. Task 8 adds it when it designates `/5`.
- **Refused catalogue creates.** A template with units InvenTree doesn't know, or a record deleted or created by someone else between the last check and the send, is refused with a 400. The create stays unknown and its run waits for #1244, as any refused create does. Task 8 already needs #1244 fixed before `/5` is provisioned.
- **Parameter values.** A value that doesn't fit its template's units, or an existing template's choices, is refused only when it is sent (#1380).
- **A draft that settled without its record.** A draft whose create was sent and then proved deleted, or that a finished run never sent, keeps that run's claim. Later rounds that need it block with `prior_record_unconfirmed`, and the way on is a new draft.
- **Offered currencies.** InvenTree refuses a currency it doesn't offer and creates nothing, but the executor keeps any 400 on a create as unknown, so the run waits for a manual check and nothing after that line is sent (#1244). Batch, packaging and notes that read as HTML are refused the same way (`strip_html_tags`, `clean_markdown`), so preparation blocks what `strip_html_tags` would refuse (`stock_text_unsupported`). Rarer Markdown in notes, such as a footnote, a link title or an `h6` heading, still reaches it. `/5` reaches this more easily than `/4`, whose stock create sends no operator text. Preparation doesn't check the currency: on the local stack, `XAU`, absent from the keys of `GET /api/currency/exchange/`, was refused, and `AUD` and `USD`, present, were accepted, but nothing proves that read lists exactly the accepted choices, so blocking on it could refuse a valid price.
- **Merged stock tags past 32.** A lot's own tags and the batch's default tags are each limited to 32, but the stock item takes both merged. Preparation blocks a lot whose merged tags exceed 32 (`stock_tags_limit`), naming the lot and the tags over the limit, and never drops one.
- **Undecided stock details.** A detail merged lots disagreed on is `unknown`, which can also be the operator's final answer, so it doesn't hold preparation. The plan writes nothing for it and the preview shows it as not set.
- **Media downloads on the local stack.** The local development InvenTree serves no media files itself: a download of an uploaded attachment with the writer token is redirected (302 to `/web`), and without it is refused (401). Attachment confirmation compares downloaded bytes, so BI-042's task 7 (PR-F, merged) added an authenticating media proxy in `tooling/inventree-dev`, and BI-042's task 8 (PR-G) qualifies attachment confirmation through it. This change's task 8 relies on that proxy.
- **Overlap with BI-022.** Both modify `review-records` "Unsupported record changes are honest"; this change syncs after BI-022's archive and rebases its block then.
