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

InvenTree validates template units, and a refusal names the field: `units`: "Invalid physical unit" (spec "Template units refused"). The create settles as refused (D11), and its result names the refused fields. InvenTree also refuses units on a checkbox template ("Checkbox parameters cannot have units"), so a checkbox draft can't have units.

**Use in a batch.** A Part's capture-side spec names a draft by `{draft_id, kind}` where it would name an observation: its category, a parameter's template and link, and its manufacturer. A `/5` plan's spec names a draft the same way; earlier versions' specs hold observations only, so there Review blocks a Part that uses a draft with `catalogue_draft_unplanned` and the records read marks each draft `catalogue_unapplied` while `catalogue_create` is not admitted. Review offers "create as draft" only when the capability admits creation; otherwise the proposal shows why the deployment can't create it. A category offer is drafted under a parent the operator chooses, starting at the Part's category. Mapping a template across Parts leaves out each Part in a draft category, which has no existing mapping to take, and each Part whose parameter uses a link draft, since the mapping carries no base; the server refuses such a Part unless it is left out (`record_base_missing`).

**Edits from an earlier read.** Every draft update sends the fields it changes (`set`) with the values it read (`base`); the server refuses the whole edit with `catalogue_draft_changed` and the changed fields when a base no longer holds, and a retire sends the version it read. A record edit that chooses or leaves a draft sends the field as it read it (`base`), refused with `record_field_changed`; removing a parameter that names a draft sends the parameter it removes. Review's draft editor keeps each typed field with the saved value it began from, as the stock editor does, so a field saved meanwhile is shown in the fields left alone, and a field the operator typed is kept or taken on its own. Bases compare by value with object keys sorted, as jsonb reorders them. A link is never updated, only retired and drafted again. A draft a Part or another draft names can't be retired (`catalogue_draft_in_use`).

**Rejected.** Writing `categories.yaml`, which Mitch decided against on 2026-12-11.

### D5. Existing-Part changes re-read their expectation before writing

**Choice.** Each change on an existing Part carries the state it expects:

- a parameter value change: the value Review showed;
- a new manufacturer part or supplier part: absence for that company, proved by a complete list.

Preparation reads the expectation, and the executor re-reads it immediately before the write. A mismatch at either point settles without a send. This reuses the `/3` fill pattern (`stage-effects-*`), where a fill expects emptiness. Here the expected value may be non-empty.

**The choice.** Capture stores what the operator confirmed with the state Review showed, per lot and existing Part. It is allowed for every decision that adds to an existing Part, a Part the operator chose included. A value change extends the fill confirmation with the row and value it replaces, so a template has a fill or a change, never both. A company pair has its own table. What Review showed is only the operator's reason: preparation and the executor each read InvenTree again, so a wrong or stale one is refused.

**What Review shows.** A read on request gives the Part's lock, whether it is purchaseable, its parameters, manufacturer parts and supplier parts, and says whether each list was complete. Nothing is stored. A list InvenTree refused is null, never empty, and Review then offers no change and says why.

**Steps.** Three kinds, all admitted as capability kind `existing_part_change`, since state rules, paths and deleted-record checks go by kind. They run after fills and before stock.

| Kind                    | Expects                         | Last read before the write              | Write                          | Conflicts                                                                    |
| ----------------------- | ------------------------------- | --------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------- |
| `parameter_change`      | One row with this PK and value  | The Part's parameter list               | `PATCH` the row's `data`       | `existing_value_changed`, `parameter_missing`                                |
| `add_manufacturer_part` | None for this Part and maker    | Its manufacturer parts for that company | Create, naming a PK or a draft | `manufacturer_part_present`, `company_role_missing`, `part_not_purchaseable` |
| `add_supplier_part`     | None for this Part and supplier | Its supplier parts for that company     | Create, naming the maker's row | `supplier_part_present`, `company_role_missing`, `part_not_purchaseable`     |

- **Values** are compared character for character, as InvenTree returned them.
- **A locked Part, or a value its template won't keep,** is checked before each parameter write, at preparation and in the executor (`part_locked`, `parameter_value_refused`). `/5` fills are checked too; `/3` and `/4` fills are unchanged. A lock doesn't stop company parts (`check_parameter_save`, part/models.py; company/models.py has no such check).
- **A company without the role, or a Part that isn't purchaseable,** can't have the company part: InvenTree refuses its create, and answers its list with a 400 that doesn't say why (`limit_choices_to`, company/models.py). So the company and the Part are read before the list, at preparation and in the executor, by one rule (`effects/company-part-target.ts`). At apply the read that shows it settles the step as `company_role_missing` or `part_not_purchaseable`, and the run goes on to its stock. A new Part's company parts keep stopping the run.
- **Dependencies.** A manufacturer part waits for the manufacturer draft it names. A supplier part waits for the manufacturer part it names. If that one conflicts, is refused or is answered as not made, the supplier part is ruled out as `not_made`; if the operator keeps another record in its place, as `kept_as_found`; and if it is deleted, as `target_deleted` (D11).
- **Refused lists.** Anything but a complete 200 is unknown, never absence. At preparation it gives `absence_unproved`; at apply nothing is sent and the run stops. Both read a page of up to 512 KiB (`LIST_BODY_MAX_BYTES`), fills included. The journal keeps a reply of up to 64 KiB, so a conflict found on a longer one can't name what InvenTree holds.
- **A company that is still a draft** has no records, so preparation reads nothing for it. The executor lists by its new PK.
- **Lost reply.** A change names its row, so its own read settles it, or the operator keeps the value found there. A company part names no record, so it takes the operator's answer (D11).
- **Refused write.** It settles by itself, and the run goes on to its stock (D11).
- **What remains open.** InvenTree has no compare-and-set. A change made between the last read and the write is overwritten, or gains a second company part. The guard is per source, so another batch's run can be that writer.

**Two lots.** Equal choices for one Part become one step. Differing values, or differing numbers for one company, block each lot until the operator picks one.

**Blocked at preparation**, by what is wrong:

- `existing_value_changed`, `part_locked`, `parameter_value_refused` and `absence_unproved`;
- `company_part_present`, naming the number InvenTree already has for that company, so the operator can drop the choice;
- `target_choice_changed`, when the company was deleted or lost its role;
- `part_not_purchaseable`, for a company part, a drafted manufacturer's included;
- `parameter_template_deleted`, when the value has no template left;
- `parameter_choice_required` and `company_part_choice_required`, when lots differ;
- `existing_part_change_unavailable`, below `/5` or in a batch without the Match step, whose validation makes these reads.

A value or pair InvenTree already holds plans nothing. If it holds only the manufacturer part, the supplier part names that row.

**Rejected.** Comparing only at preparation, which leaves the approval-to-run window open; `/3` already closed that window for fills.

### D6. Datasheet placement, page extracts and fetched copies

**Placement.** A lot's datasheet is the PDF selected for its Part in Capture. A `/5` plan attaches it to:

- **a new Part**, commented `Datasheet`. This is the existing `part_attachment` transfer, which gains a comment in `/5` only.
- **the lot's manufacturer part**, also commented `Datasheet`, through a new step kind, `manufacturer_datasheet`.

Which manufacturer part that is depends on the lot:

| The lot's Part                                                           | Manufacturer part                                   | Planned                                                                                         |
| ------------------------------------------------------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| New                                                                      | The one this plan creates with the Part             | Yes, after that create                                                                          |
| Existing, and Records adds a manufacturer part (`add_manufacturer_part`) | The one this plan adds                              | Yes, after that step                                                                            |
| Existing, and the company chosen in Records already has one              | That one                                            | Only when a complete attachment list shows no comment starting `Datasheet`                      |
| Existing, with no company chosen                                         | None: the app doesn't guess which one the lot means | No                                                                                              |
| Created by an earlier approval of this batch                             | None                                                | No. The earlier run placed the PDF selected then. A PDF chosen later stays a Part transfer only |

With a page range, the extract takes `Datasheet` and the whole document takes `Datasheet (full document)` beside it on the same record (CLI `datasheets.py`).

**A document InvenTree can't take.** InvenTree 1.5.0 refuses an upload over 10 MiB, its default (`INVENTREE_UPLOAD_MAX_SIZE`). Data books of that size are the main reason to cut pages, so an extract whose whole document is over the limit is planned alone, and Review says the whole stays only in this app. One function, `wholeDocument`, decides this for preparation, the plan decoder and Review from the size recorded in the plan's evidence. The decoder refuses pages without their book when it would fit, and with it when it wouldn't. An extract over the limit, or a whole PDF chosen as the datasheet, still blocks.

Every page says so before the operator chooses one. The limit is one constant (`INVENTREE_UPLOAD_LIMIT_BYTES`), and one function, `datasheetAdvice`, words the next step for Records and for preparation's block. It looks at what Research gave (an address, a PDF of the batch, both or neither), the file's or its fetched copy's size and state, and whether there is a Part yet. A Part's attachment can be chosen only once the Part is confirmed, so a proposed Part's record says to confirm it first and still offers the fetch. A Part's lots can each have a datasheet, so `foundDatasheet` picks one for the record, the fill and the block: a file, else the first address, else neither. The record always shows the advice, and it says "this record" there and "the Part's record" elsewhere. It names the "Edit shared Part" button in Lots, since no address opens that form.

**Which file is which.** A Part's files are ordered by each selection's first key, then the pages before the whole document, so the two never swap and a plan with one file for each Part keeps its bytes. Ready to add and Added give each file its role, name, source pages and record. The names come from the batch's media, so the sealed preview and the plan don't change.

The limit is part of what a `/5` plan's bytes mean, on the fake deployment and a real one alike. A server set to take larger files still gets no book over 10 MiB, and one set to take smaller files refuses the upload when it is sent. Reading the server's setting would need a new plan version.

**When the manufacturer part isn't made.** Its files are ruled out by D11's one rule, as a supplier part of it is, and a whole document is ruled out with its pages. A manufacturer part or pages deleted since rule them out as a deleted record does. A lost manufacturer part the operator names gets its files. Each upload settles as D11 says an upload does.

An existing Part still gets a datasheet only through BI-022's gaps fill ("Datasheet fills are attachments"), unchanged: one file, only when it has no `Datasheet` attachment, and the file may be an extract.

**A datasheet nobody can get.** Research's datasheet blocks a lot only while its Part's attachment is not chosen, for a new Part under `/5` and for a fill alike. The record offers Fetch PDF meanwhile. Dead, redirecting and login-walled links are normal, so choosing "No attachment for this Part" answers it: the lot goes on without the datasheet, and Records stops asking. Another file chosen as the attachment also answers it, and Records still offers the fetch.

The choice belongs to the Part. A lot's own attachment is a different one, for its stock item, and doesn't count. Changing from a file to none makes an earlier review and preparation stale, as any change of file does. Changing from not chosen to none doesn't, since it adds nothing to the plan; approval reads the choice again, so taking it back refuses the approval. Nothing new is stored.

**Extracts.** The media decoder gains `media-extract/1`, which runs `qpdf` 12.4.4 in the decoder image. Task 6 checked `pdf-lib` and refused it: its last release was in 2021 and it has one maintainer, too little for a parser of untrusted files (`notes.md`, PR-F). The operation:

- refuses an encrypted source (`pdf_encrypted`), one `qpdf` can't read (`pdf_malformed`), one over 5,000 pages (`pdf_too_many_pages`), a range past the last page (`page_range_out_of_bounds`) and an extract over 20 MiB or the preview limits (`extract_too_large`);
- copies the pages and keeps only what drawing needs, in the pages and in the document around them, so no script, form or link comes along;
- keeps which layers are off by default, so that a layer the source hides stays hidden;
- reopens the result with `pdfjs-dist`, checks its page count and renders its pages as ordinary previews.

The extract is retained as a derived version of the original, in the crops' derivation table, with recipe `pdf-page-extract/1` naming the range and the source digest. A range is one run of up to 30 pages, the decoder's page limit. The original may be over 30 pages. It then has no previews and its state is `limit_exceeded`, but the decoder has opened it, so one rule (`isUsableVersion`) lets it be linked, cut and chosen whole. Examine's lead, which reads only previews, isn't given it.

**Fetched copies.** Fetch PDF is an operator command:

- the request names the URL the operator saw, and the server refuses it unless it is the one in the lot's current Research proposal, before the fetch and again after it;
- the fetch runs outside any transaction under the research policy, restored from before #1052 (canonical public URL, DNS pinned to a public address, protected origins refused or the fetch stopped when one's name can't be looked up, no redirect followed, 20 MiB and 30 seconds at most);
- three limits end in order, so the reason always reaches the page: the fetch at 30 seconds, its connection at 50 and the browser at 60. The server goes on when the browser has gone, and a repeat of the command answers with the copy it kept;
- it judges the reply by its bytes, since many sites serve a PDF as another type or none. A web page (`text/html`, `application/xhtml+xml`) is refused by its type, and anything else as soon as its first bytes aren't `%PDF-`. The API never launches decoders, so the copy is then decoded like an upload, and one the decoder can't open can't be selected;
- the retained media records the URL and fetch time as its source. It isn't linked to the lot, since a new input would run the lot's agents again; Records offers it by its source instead;
- it doesn't wake Examine's lead either, as it was found for a lot already formed. `isLeadEvidence` and its SQL, `leadEvidenceSql`, leave it out of the lead's manifest, the trigger, Start's wait for a first Examine, and the notices of a removal or restore, unless the lead already knows of it. Once the operator links or groups it, it counts as an upload does. The Map doesn't count it among the files no lot uses.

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

### D11. Settling a refused write, and a create with no record ID (#1244, #1417)

**Status.** Approved 2026-12-24. Tasks 14 and 15 build it.

**Scope, by rule.** Two states, over every supported effect kind:

- **Refused:** any write, create or update, that InvenTree answered 400 and stored nothing for (#1417).
- **Lost:** an effect whose certainty is `unknown` and that has no attributed record. Updates, links and tags always name the record they were sent to, so only a create or an upload can be lost. A lost update keeps its check.

One typed record over every supported effect kind says whether InvenTree 1.5.0 can answer 400 after it saved something. A new kind doesn't compile until it has an entry. D5's three kinds are marked "400 means nothing was stored".

**A refusal settles by itself.**

- **Rule.** A write is refused when every attempt was proven unsent or got a retained 400 whose body is a well-formed JSON object naming no record, no attempt was answered as done, no conflict settled it, and its kind is marked "400 means nothing was stored". Its certainty is then `none`, and it is terminal: never sent again, resumed or offered.
- **Kinds.** Every create and update except the four uploads (`part_attachment`, `stock_attachment`, `datasheet_fill`, `manufacturer_datasheet`). InvenTree saves an attachment's row and file, then saves the row again with plugin validation outside any transaction, so a 400 can follow a kept file. A refused upload takes the operator's answer below. `notes.md` has the evidence for each kind.
- **An update** keeps the ID of the record it was sent to, since that record exists. Its value is as it was, so no read is needed and none is offered. A lost send followed by a refused one isn't refused: the lost one may have landed.
- **A barcode link** is still read back after a refusal, as before. A key found on another item settles as `attribution_conflict` naming it, and a key found on the line's own item confirms. Otherwise the refusal stands, and there is no resend, because InvenTree would refuse it again.
- **Everything else stays unknown:** 401, 403, 404, 429, 5xx, a redirect, a page that isn't JSON, a body over 64 KiB and a lost reply.
- **The run goes on.** The same dispatch continues with the steps that don't need the refused record. Those that do are ruled out. With nothing unknown the run is `settled_incomplete` and frees its source.
- **Nothing is stored.** The state is derived from the retained reply, as `rejected` is now.

**A lost reply takes the operator's answer.** The Added row names the record to look for, by kind and the values sent (#1251), and offers these:

| Answer                                        | Check                                                                                                                                                                                                                         | Result                                                                                                                                                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **"I found it"**, with an ID or its link      | The journalled `verify` read of that ID, compared with the journalled body of the create (`sentCreateBody`). A file is compared by its parent and downloaded bytes. A stock item that is proven older than the send isn't it. | A match confirms the effect with that record, and the run's later steps can be resumed. A mismatch, a 404 or a failed read attaches nothing: the row says what differed and offers the answers again. |
| **"Nothing was made"**                        | Refused until five minutes after the send. For stock, a read of the Part's newest stock first (below).                                                                                                                        | The effect settles as `create_not_made` and is never sent again. A failed stock read records nothing, and the answer is offered again.                                                                |
| **"Keep it as it is"**, only after a mismatch | The latest check read a record of the right model, and the right Part or item, that differs. The operator sees each field that differs. An unknown effect whose ID was known all along gets this answer too (#1328).          | The effect settles as `record_kept_as_found` with that ID. This run writes nothing more to the record. Steps that need it are ruled out.                                                              |

**The stock read can contradict, never choose.** Before "Nothing was made" settles a stock create, the app lists the Part's stock, newest first, up to 100 items, then reads each item that may be the one. An item contradicts the answer when all of these hold:

- its own read equals what was sent;
- no other effect on the target has it;
- it isn't proven older than the send;
- the operator hasn't already said it isn't the one.

The answer is then refused, and the row shows each such item: its ID with a link, quantity, location, batch and creation time as InvenTree's own time. The operator has two true answers. **Use stock item #N** is "I found it" with that ID. **Nothing was made: none of these is it** sends the answer again with every ID shown, kept on the recovery row. Any matching item outside that set contradicts again.

**Proof that an item is older.** Either is enough:

- **A read kept before the send holds its ID.** Preparation keeps the IDs of the Part's stock that Match's validation listed (`manual_list_read_result`), so nothing new is read or stored.
- **Its creation time is more than 12 hours, plus five minutes between clocks, before the send.** InvenTree gives that time to the minute, in the server's own zone, with no offset, so a nearer time proves nothing.

An item's own read counts only when it answers 200 with the item asked for, or 404. If any read of the look fails, the answer settles nothing and the row says so.

**What the list leaves out.** It asks for items created since the day before the send, so it holds none that lacks a creation date. InvenTree dates every item it creates, so an undated one isn't what the create made. Without the day, PostgreSQL lists undated items first, and 100 of them would hide the new one.

**A deleted Part finishes the look.** InvenTree answers 400 for good to a stock list that names a Part it no longer has. When the list isn't a 200, the app reads the Part. Only its own deleted-record 404 counts: InvenTree deletes a Part's stock with it, so nothing is left to contradict the answer. Any other reply is a failed read.

**A comparison allows what InvenTree makes of a value.** From `/4` on, one set of rules (`differingFields`) serves the create's reply, a check, an answer and the stock read:

- a stock item sent with no location may be in any, since InvenTree gives it the Part's default one. The page then says where InvenTree has it;
- a checkbox value sent as `Yes` or `1` is held as `True`, and `No` or `0` as `False`;
- a tag has the spelling InvenTree already had for it, in any case.

Every other sent field must read back as it was sent. `notes.md` lists each write, what InvenTree 1.5.0 can change in it, and the source.

**For every answer:**

- **An ID already attributed** to another effect on the target, for the same model, is refused in the command and again under the target lock before the match is recorded.
- **No answer is a search.** The stock list never picks a record.
- **What a wrong answer does.** "I found it" can attach only a record equal to what was sent. "Nothing was made" can leave an extra record: InvenTree refuses an exact second Part, location, parameter, company part or catalogue record, but not a second stock item, hence the stock read. An extra attachment is a second copy of the same file.

**Later steps.** A refused create, `create_not_made` and `record_kept_as_found` rule out what depends on them on every plan version, through the one `withDependants` pass, so no such step says it is waiting. So does any conflict on a create that names no record, since it made nothing: a manufacturer part the Part already has one of, or a stock line whose barcode is taken. The result says why: its record was deleted, never made, or kept as found.

**Command.** `recover` gains a fifth form, one effect with one answer. It keeps the operator session, fresh access check, idempotency key, `expected_run_revision` and run events. It writes a recovery row with the actor, any named ID and the IDs the operator ruled out, then the runner settles it under the writer claim, as `settle_without_link` works. The runner accepts these while the run is `recovery_required`, and drops one the run no longer offers. A create interrupted before its result is first closed as `transport_loss` with no ID, so the outcome has a result to refer to.

**Preparing again.** A settled run's claim on a lot, Part, draft or upload it never made is released, so the value can be corrected and approved again. D12 has the rule, the cases and the pages.

**Pages.** As built in task 14:

- **Refused:** "InvenTree refused this parameter template's units, so nothing was created. It isn't sent again.", then how else to add it, and the link to where the value is set. Until task 15 that is a new draft or lot; a value for a Part already made is added in InvenTree.
- **Refused update:** "InvenTree refused the new value, so the value wasn't changed. It isn't sent again.", then where to set it instead. A Part image, barcode or tags each say what wasn't changed. What a refused link rules out says the item was never linked to its intake barcode, not that a record was never made.
- **Lost, and every upload InvenTree didn't confirm:** "It isn't known whether InvenTree kept this. Look there for the category "Memory". It is never sent again.", then the ID field with **Check it**, and **Nothing was made**. A 500 or a 403 ends here too, so the text doesn't claim the answer was lost. A template, link, parameter or upload has no page that shows its ID, so the row links InvenTree's own list of them.
- **Not yet:** the server says when "Nothing was made" becomes available, and only its answer opens the button. The page shows that time, rounded up to the minute, and reads the run again just after it. The browser's clock may be wrong, so the page also reads every minute before then, and every ten seconds while the server still says it is too early.
- **Maybe being sent:** "InvenTree may be adding this now. Its result isn't known yet.", with nothing to look for.
- **After an answer:** the usual created text, or "You said nothing was made" or "You kept #42 as it is", each with the time.
- **Counts:** a refusal no longer counts as unknown, and a round with only refusals reads as stopped, not as needing a check. Its item in the needs-you list says "Some changes weren't made", not that a run needs recovery.
- **Company parts:** a supplier part never sent says "its manufacturer part was never added", and a manufacturer part blames its manufacturer.

**Delivery.** Three tasks in this change, before task 8:

- **Task 14, PR-M:** refusals, answers and pages. Migration 0099 widens the recovery kinds and conflict reasons and adds the named and ruled-out IDs.
- **Task 15, PR-N:** released claims on the server (D12). Its own migration puts the run in the claims' keys. Until it merges, PR-M's text says the way on is a new lot or draft.
- **Task 16, PR-O:** the pages that show them.

**Specs changed.** In `apply-execution`: "Apply effect certainty", "Apply unknown outcomes block further creates", "Apply original-run recovery", "Apply attachment confirmation", "Apply real stock attachments", "Apply truthful run results", "An effect on a deleted record settles", and this change's "Apply catalogue creates". In `changes-commit`: "Added". In `approval-preparation`: "Preparation cumulative contribution history", and this change's "Catalogue records created before the Parts that use them". In `inventory-target-protection`: this change's "Target semantic read allowlist". New requirements stand beside them.

**Sequence test.** Extend the catalogue sequence, injecting events between any two calls:

- **Events:** a refusal, lost reply, crash before the result is kept, late landing, each answer, a wrong, taken or deleted ID, an equal item someone adds by hand, a ruled-out ID, an edit between naming and reading, cancellation, the same command delivered twice, a stale revision, a resume, a deleted Part, and a second preparation racing a settle.
- **Invariants:** a write InvenTree answered only with such 400s is never left unknown or offering a check; a create is sent at most once in a run; a lot, Part, draft or upload has at most one live claim; no record is attributed twice; a ruled-out step is never offered or shown as waiting; the source is free exactly when nothing is unknown and no dispatch is active.

**Rejected.**

- **Finding the record by name or barcode.** It would adopt a record someone else made.
- **Closing the whole run on one answer.** It would strand steps that don't depend on it.
- **Sending again under the same run.** A lost create can still land.
- **Settling every 400,** uploads included. The file may be there.

**Decided** (2026-12-24):

- A refusal settles without asking, for every kind but uploads, and for updates as for creates.
- "Keep it as it is" is included and closes #1328.
- "Nothing was made" reads the Part's stock first, for stock only, and the operator can always overrule what it finds.
- Five minutes after the send is long enough, with the late-landing limit below.
- Claims are released on the operator's word as well as on a refusal, in task 15 only.
- All of them come before task 8.

### D12. Preparing again what a settled run never made

**Status.** Approved with changes 2026-12-27. It replaces D11's first outline of released claims. Task 15 (PR-N) builds the rule, the guards, every server reader and the facts the pages need, and changes only the page texts that would become untrue. Task 16 (PR-O) builds [the pages](#what-the-operator-sees-task-16).

**The rule.** A run claims each lot, new Part, new record and upload it was approved for. The claim is live unless the run is over **and** its own step was never made. A run is over when it no longer holds the source and knows what became of every step. Never made means its certainty is `none` and one of these holds:

- InvenTree refused it (`rejected`);
- the operator said nothing was made (`create_not_made`);
- nothing was ever sent for it, and something settled it or ruled it out for good: a conflict found before the send, a record it needs that was deleted, never made or kept as found.

One function of the step's state says so, `neverMade` in `state-rules.ts`. Each of those facts is in the append-only journal and none is ever withdrawn, so a step once never made stays so. Only the last claim of a key can be live: a claim is followed only once released, and stays released though its run later recovers another step. Until it is followed, its run holds it again while recovering. Nothing about the release is stored.

| Outcome of the step in the settled run                       | Lot (stock)                    | New Part                      | New record (location, company, category, template, link) | Upload to a Part                      |
| ------------------------------------------------------------ | ------------------------------ | ----------------------------- | -------------------------------------------------------- | ------------------------------------- |
| Refused with a 400                                           | Released                       | Released                      | Released                                                 | Can't happen: a 400 leaves it unknown |
| "Nothing was made"                                           | Released, and looked for again | Released, for the same name   | Released, for the same name, parent or pair              | Released                              |
| Never sent, ruled out by another record                      | Released                       | Released                      | Released                                                 | Released                              |
| Never sent, stopped by a check (barcode taken, file present) | Released                       | No such check                 | No such check                                            | Released                              |
| Never sent, and can still be resumed                         | **Live:** resume that round    | **Live**                      | **Live**                                                 | **Live**                              |
| Unknown                                                      | **Live,** and holds its source | **Live**                      | **Live**                                                 | **Live**                              |
| Confirmed                                                    | **Live:** never replenished    | **Live:** reused as `prior`   | **Live:** reused as `prior`                              | **Live:** reused as `prior`           |
| Confirmed, and deleted since                                 | **Live**                       | **Live:** choose another Part | **Live:** draft or choose another                        | **Live:** remove the file             |
| Kept as found                                                | **Live:** the item is there    | **Live:** choose that Part    | **Live:** choose that record                             | **Live:** remove the file             |

A plan from before effects plans (`bench-stock-plan/1`, `bench-media-plan/1`) keeps every claim. It has none of these states.

**A partly made run** releases only what it never made. With the Part made and its stock refused, the lot can be prepared again and the Part is reused.

**What has no claim of its own.** A new Part's parameters and company parts follow the Part: planned again only if the Part was never made. A line's barcode, tags and files follow its stock. A change, fill or image for an existing Part travels with its lot, so it can be sent again only while that lot can be approved. When the lot is already in InvenTree, or the Part was made, the way on is InvenTree.

**A partly made round on an existing Part.** Round 1 changes a value and adds a supplier part, then the stock is refused. The lot is released with its changes made and still confirmed. They count as done: the new plan leaves them out, nothing blocks on them, and they are shown as made in round 1. Done is worked out each time, never stored, from two facts:

- a settled round of this lot has the same change, with the same value or number, as `confirmed`;
- InvenTree has that value or number now.

| What the earlier round made   | InvenTree has it now                         | InvenTree has none, or its old value again                      | InvenTree has something else                      |
| ----------------------------- | -------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------- |
| New value for a parameter     | Done                                         | `made_change_undone`                                            | `existing_value_changed`, as for any other change |
| Value for an empty parameter  | Done. Today it blocks as "no longer missing" | `made_change_undone`                                            | `parameter_fill_no_longer_missing`, as now        |
| Manufacturer or supplier part | Done                                         | `made_change_undone`                                            | `company_part_present`, as now                    |
| Datasheet                     | Done, reused as `prior`. Today it blocks     | The file's read before planning says it is gone                 | Files don't change                                |
| Part image                    | Done                                         | Set again: the lot still confirms one, and a Part must have one | As now: an image is never replaced                |

**A manufacturer part's datasheet** has no claim and no confirmation of its own. It follows the PDF chosen for the lot's Part.

| What the earlier round did with it                    | On an existing Part's manufacturer part                                                                             | On a new Part's manufacturer part                          |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Attached it                                           | Done. Not sent again, even if someone deleted it since, and nothing blocks. The way to put it back is InvenTree     | Done                                                       |
| Kept as found, after a lost reply                     | Done, as if attached, whatever its comment says now                                                                 | The same                                                   |
| "Nothing was made", or ruled out                      | Sent again with its whole document. If it had landed, the list read before planning finds it, and nothing is sent   | Sent again only if the Part was never made. Else InvenTree |
| Left it alone, since the manufacturer part had one    | Left alone while that one is there, and sent once it is gone. Nothing blocks                                        | Can't happen: the manufacturer part is new                 |
| Attached the pages, and never made the whole document | The pages count as the datasheet, so no round adds the document alone, and none is offered. The way on is InvenTree | InvenTree                                                  |

On a new Part itself, pages and whole document are two uploads, each with its own claim, so either can be sent again alone.

`made_change_undone` says which round made it and that InvenTree no longer has it. Someone took it out, so sending it again needs the operator to confirm it again. A confirmation made after that round sent it counts as that. Without the rule, a value put back by hand would match what the operator first confirmed over and be overwritten unasked.

**When "Nothing was made" is wrong.** Refusals and unsent steps are certain, apart from D11's plugin limit. The operator's word isn't: the record may be there, or land later. Each kind has its own guard, which counts every earlier round that got that answer, not only the last one:

- **New Part and new record.** InvenTree refuses a second one with the same name, under the same parent for a location or category, or with the same pair for a category link. A new round sending the same one can't double it. It could if the name had changed. Preparation and approval therefore refuse while the name, parent or pair differs from what any such round sent (`claim_name_changed`), and the page says to put it back or draft a new one. Other values can change. It could also be doubled if someone renamed the landed one in InvenTree or gave it an IPN or revision, since InvenTree then no longer refuses the name. That is an accepted limit.
- **Stock.** InvenTree accepts a second identical item. The answer already looks through the Part's stock. The new round runs the same look just before its create, with what the earlier round sent and the IDs the operator ruled out then. A match stops the line unsent as `earlier_stock_found`, naming the item. If it is this lot's, the way on is to leave the lot out. If it isn't, it is to add the lot as a new one. A failed look also sends nothing, and the step can be resumed. So does a Part with more than 1,000 items created since the earlier send, where the look can't be complete. The look compares every field that was sent, so an item that landed and that someone has since moved, used some of or given another batch code isn't recognised, and the lot is added again. That is an accepted limit.
- **Manufacturer or supplier part for an existing Part.** It has no claim. InvenTree refuses the same number twice for one Part and company (`company/models.py:513`, `:639`). A different number isn't refused, so two reads guard it: preparation reads what the Part has from that company, and the executor reads it again just before it sends. Either finds the earlier one and stops, with `company_part_present` or `manufacturer_part_present`/`supplier_part_present`, naming its number. One case is left, as for stock: a request InvenTree has held since the earlier round could land between that last read and the new create. The Part then has both numbers. Both show on the Part, and no stock is doubled.
- **Upload.** A second copy of the same file can result, as D11 accepted. It is stored under a name with a suffix, which the comparison then allows (below).

**A released record someone else makes in InvenTree** before the new round is met by the check for its kind. Nothing is made twice:

| Released                               | Met by                                                                                                     | What the operator is told                                                          |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Category, template, link, manufacturer | Preparation's search for a clashing record (`catalogue_record_exists`)                                     | InvenTree already has this record, by name. Use it instead                         |
| Part, with a number Match searches for | Match's search, run again by preparation (`match_part_not_covered`)                                        | The Part it found, and to decide again in the Match step                           |
| Part, with only the same name          | InvenTree refuses the create, and the claim is released again                                              | Added: InvenTree refused its name. Choose the Part, or rename this one             |
| Location                               | The same: nothing looks for a location before the send                                                     | Added: InvenTree refused its name. Choose the location                             |
| Supplier                               | The same, tracked in [#1378](https://github.com/MitchReyno/InvenTree-Importer/issues/1378) (Pre-existing)  | Added: InvenTree refused its name. Choose the company                              |
| Stock                                  | Nothing after a refusal: another item is not this lot's. After "Nothing was made", the second look (above) | The item found, by ID. With a batch code, Match also asks about it before planning |

**The Part an earlier round made for the lot** isn't someone else's. Match's validation covers it, for every lot on that draft, whether the lot's verdict was clear or it was decided a new Part. Preparation and approval take it from the live claim, as `resolvedTarget` does. Three things still stop the lot:

- another Part Match finds;
- stock on its own Part with the lot's batch code, since it can be this lot's, answered wrongly;
- a New Part decision whose question showed that Part, since the operator then declined it.

**A lot released twice.** Each round's claim names the one before it, so the chain is R1, R2, R3 and only its last claim can be live. The state shown is the last round's, by its number: "Not added in round 2". The look before round 3's create uses every round of the lot answered "Nothing was made", each with what it sent, when, and the IDs ruled out then. A kept name must match what every such round sent. The look can stop round 3 on an item that stopped round 2: it is still there.

**After `earlier_stock_found`.** The line sent nothing, so its claim is released and the lot can be left out or prepared again. The found item stays unattributed, because the operator hasn't said whose it is. Nothing keeps it from being shown for another lot whose create was lost, and nothing needs to:

- it is shown there only if it equals what that lot sent, field for field, so the two lots are for the same stock;
- once an answer gives it to a lot, no other lot can take it;
- it isn't hidden, since it can be the other lot's. Hiding it would let "Nothing was made" pass while it is there, and the stock would be added twice.

What is left is an operator who leaves one lot out because of the item, then gives the same item to another. InvenTree is then one item short. The answer names the item's ID, quantity and place, and no write follows from it.

A lot released on the operator's word can't be split or merged, since its new lots would lose the link to what was sent. It can be edited, moved to another Part, excluded or prepared again.

**One helper.** `execution/claims.service.ts` reads the claims for a set of lots, Parts, drafts or uploads. It gives each one's run, whether it is live, and what became of its step. It throws if two are live. Every reader below asks it, and no other module reads a claim table to decide what is claimed.

| Reader                                     | Now                                                      | With released claims                                                                                                  |
| ------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Reservation                                | Any row for the contribution blocks                      | Any live one does                                                                                                     |
| Preparation and approval (`historyIssues`) | The same                                                 | The same, naming the run that holds it                                                                                |
| Parts and drafts of an earlier round       | The one row; an edited value is refused before its state | The live row; a released one is skipped before its values are compared                                                |
| The run's own index check (`loadRun`)      | The one row for the subject                              | The row of that run                                                                                                   |
| Uploads (`priorPartTransfer`)              | Any unconfirmed row blocks                               | Released ones are skipped; a kept or deleted one blocks, and says to remove the file                                  |
| Capture: exclude a lot                     | Any row blocks                                           | Any live one does                                                                                                     |
| Review: split, merge, move                 | Any row blocks                                           | Any live one does. For a split or merge, so does one released on the operator's word                                  |
| Operator review, lot list and workspace    | `approved` for any row                                   | `approved` for a live one; a released one names its round. Inbox, attention, Ready to add and Batches count from this |
| Match: the lot's own approval              | Any row is a hit                                         | Any live one is. An open question about an approval since released is searched again                                  |
| Match: another batch's lot as a rival      | A lot with any row is left out in SQL                    | A second bounded read takes lots that have a row, and the helper keeps those with no live claim                       |

**Migration `released_claims`.** For each of the four claim tables:

- the unique keys gain the run, so the old run keeps its rows and a new one adds its own;
- a new nullable `replaces_run_id` names the run whose claim this one follows. It is written at reservation and never changed;
- `UNIQUE NULLS NOT DISTINCT` on the claimed key and `replaces_run_id`, with a foreign key to that earlier row.

Today the unique keys stop a second claim even if the code is wrong. Putting only the run in them would lose that. With the last two parts, a key has one first claim and each claim is followed at most once, so two approvals racing for the same released claim can't both commit. It doesn't store that a claim was released: reservation still derives it.

**Reservation.** Under the target lock, then the source guard, as now: refuse while a run is active, `queued` or `recovery_required`; read the claims; refuse if one is live; insert the new rows, each naming the claim it follows. A settle holds the guard until its dispatch ends, so an approval sees either the held source or everything the settle recorded.

**Cases that must stay safe**

| Case                                                 | What happens                                                                                                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two preparations hold the same released lot          | The first approved claims it. The second is refused: `source_history_unsettled` while the first round holds the source, then `original_contribution_already_approved`.                                        |
| A preparation from before the settle                 | It couldn't be approved: preparation blocks while the claim is live.                                                                                                                                          |
| A record used as `prior` is found deleted later      | Approval works the plan out again and refuses it as stale, as now.                                                                                                                                            |
| A second round while the first is being recovered    | Refused: the first holds the source. The first can't be recovered while the second runs, for the same reason.                                                                                                 |
| "Check again" on the old round afterwards            | Only for a record it made, whose claim is still its own. A step never made is offered nothing, and `recover` refuses it.                                                                                      |
| Resuming the old round afterwards                    | Only steps that can still be sent, and those kept their claims, so no later round has them.                                                                                                                   |
| An existing-Part change resumed after a later one    | It reads the value again and stops, as D5 says.                                                                                                                                                               |
| A made Part's refused parameter, corrected in Review | Later lots of that Part are blocked with `prior_part_spec_changed`, as now. The message names the Part, and says to put the value back and add it in InvenTree, or to choose the Part for the lot.            |
| Both prepared before the first round was approved    | Approval works the plan out again from what is claimed and made now, so the second is refused as stale once anything was made. If nothing was, it is the same plan, and the guards above run when it is sent. |
| The barcode of the lot                               | The same in every round. The scan before the create stops the line if any item has it.                                                                                                                        |

#### What the operator sees (task 16)

**Status.** Built 2026-12-27. Every page takes the state from the claim, so they can't differ. `frontend/src/changes/round-words.ts` holds the words for all of them: why a step made nothing, the way on, and the sentence for a lot. Its two tables have a row for every step kind and every conflict reason, so a new one doesn't compile without its words. Advice is given only where the control it names is on for that lot now. A round's number links to its page in Added, or is plain text when `run_id` is null.

**Why a step made nothing,** from the step's facts. Added keeps its longer sentences. The other pages use these:

| Fact                                                                          | Words                                                                                                                        |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `rejected`, with `refused_fields`                                             | "InvenTree refused its currency"                                                                                             |
| `rejected`, no field named                                                    | "InvenTree refused it"                                                                                                       |
| `create_not_made`                                                             | "You said nothing was made"                                                                                                  |
| `earlier_stock_found`                                                         | "Stock item #60 may be this lot’s already"                                                                                   |
| `attribution_key_taken`                                                       | "Stock item #60 already has its intake barcode"                                                                              |
| `image_present`, `datasheet_present`, `parameter_present`, `parameter_filled` | "The Part already had an image", or "a datasheet", or "a value". A manufacturer part's datasheet names the manufacturer part |
| `manufacturer_part_present`, `supplier_part_present`                          | "The Part already had TPS5430DDA from this company"                                                                          |
| `existing_value_changed`                                                      | "InvenTree had 10% by then", or "The value had changed by then"                                                              |
| `parameter_missing`                                                           | "The parameter was gone from InvenTree"                                                                                      |
| `part_locked`, `part_not_purchaseable`                                        | "The Part was locked", "The Part wasn’t purchaseable"                                                                        |
| `parameter_value_refused`                                                     | "InvenTree wouldn’t keep this value as it is"                                                                                |
| `company_role_missing`                                                        | "The company was no longer a supplier", or "a manufacturer"                                                                  |
| `target_deleted`                                                              | "A record it needs was deleted in InvenTree"                                                                                 |
| `ruled_out_by`                                                                | "Its Part wasn’t made: InvenTree refused its name"                                                                           |
| A conflict over a record that was made                                        | What became of it, such as "The stock item was deleted in InvenTree"                                                         |
| None of these                                                                 | "It wasn’t sent"                                                                                                             |

**1. Added.** Each step that was never made keeps its reason and ends with one way on. Today only refusals have one. `prepared_again` wins, then `may_prepare_again`, then neither.

| Step                                                                                        | Way on                                                                                                                                        |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Any, with `prepared_again`                                                                  | "Prepared again in round 3.", linked, and no other way on                                                                                     |
| Refused, or `parameter_value_refused`                                                       | "Correct it in Review, then prepare again.", or in Capture for a new location or supplier                                                     |
| `create_not_made`                                                                           | "Prepare the lot again to send it in a new round."                                                                                            |
| `target_deleted`, `company_role_missing`                                                    | "Choose another in Review, then prepare again."                                                                                               |
| Something already present                                                                   | "Check it in Review, then prepare again."                                                                                                     |
| A manufacturer part's datasheet left alone for another, and the whole document it rules out | "Preparing again sends this only once the other datasheet is gone from InvenTree."                                                            |
| `existing_value_changed`                                                                    | "Confirm it again or clear it in Review, then prepare again."                                                                                 |
| `parameter_missing`                                                                         | A change: "Clear it in Review, then prepare again.", since nothing is left to confirm over. A fill: "Check it in Review, then prepare again." |
| `part_locked`                                                                               | "Unlock the Part in InvenTree, then prepare again."                                                                                           |
| `part_not_purchaseable`                                                                     | "Mark the Part purchaseable in InvenTree, then prepare again."                                                                                |
| `attribution_key_taken`                                                                     | "If that item is this lot’s, exclude the lot. If it isn’t, take the barcode off it in InvenTree, then prepare again."                         |
| `earlier_stock_found`                                                                       | As now: exclude the lot, or add it as a new one. Preparing it again would stop on the same item                                               |
| Not sent because another step made nothing                                                  | "Preparing again sends this too, once what it needs can be made."                                                                             |
| Not sent because a record it needs was kept as found                                        | "Check the record it needs in Review, then prepare again."                                                                                    |
| Any, once every lot it is for is excluded                                                   | "Its lot is excluded, so it isn’t sent unless you include the lot again." In an archived batch, nothing                                       |
| Neither fact, a value for a Part or item, not present there                                 | As now: "Add it to the Part in InvenTree instead."                                                                                            |
| Neither fact, anything else                                                                 | Nothing. A refused supplier can still go with a lot no round has had, so the page never says there is no way on                               |

**"It isn’t sent again"** and "never will be" are left out where the step has either fact. While the round isn't over, whether a lot is freed isn't known yet, so the words are "This round doesn’t send it again." and "Not sent by this round".

The stock line gives the way on for its step: "InvenTree refused this stock item’s currency, so it was not created. Correct it in Review, then prepare again." The step's own row says what happened and links to the lot, so the way on is said once.

"Every lot" leaves out lots that a round added or still has, and retired ones. When only some of the step's lots are left and they are excluded: "The only lot that could still send it is excluded, so it isn’t sent unless you include that lot again."

**Not included,** beside the rounds, lists every lot that no round added or still has and no preparation holds. A lot its round never added is listed once it is released.

**2. Records.** The first row that fits gives the pill. A parameter change reads "Changed", an added company part or datasheet "Added", a fill "Filled" and an image "Set". The facts are `last_planned`, `claimed_by` and, for changes, the page's read of InvenTree. With `confirmed_since`, the rows about a planned round don't apply.

| State                                                  | Pill                                     | Sentence                                                                                                                                                                         |
| ------------------------------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not known (`unknown`)                                  | Warning: "Not known in round 2"          | "It isn’t known yet whether round 2 set 5%. That round shows what can settle it."                                                                                                |
| Not sent yet (`waiting`)                               | Neutral: "Waiting in round 2"            | "Round 2 can still set 5%."                                                                                                                                                      |
| Refused or not made, and a lot can be approved         | Warning: "Not changed in round 2"        | "InvenTree refused 5X. Confirm another value, or prepare again if you fixed it there."                                                                                           |
| The same, with `claimed_by`                            | Warning: "Not changed in round 2"        | "InvenTree refused 5X, and this lot is already added. Change it on the Part in InvenTree."                                                                                       |
| Kept as found (`kept`), and a lot can be approved      | Warning: "Kept as found in round 2"      | "The next round sends 5% again while InvenTree doesn’t have it. Clear it if you don’t want that."                                                                                |
| The same, with `claimed_by`                            | Neutral: "Kept as found in round 2"      | None                                                                                                                                                                             |
| No round planned it, with `claimed_by`                 | Warning: "Can’t be sent from this lot"   | "Round 2 already added this lot. Change it on the Part in InvenTree."                                                                                                            |
| InvenTree is being read (changes only)                 | Neutral: "Confirmed; checking InvenTree" | None                                                                                                                                                                             |
| The page's read failed (changes only)                  | Warning: "Confirmed; not checked here"   | "Preparing checks InvenTree again."                                                                                                                                              |
| Made, and InvenTree has it                             | Green: "Changed in round 2"              | None                                                                                                                                                                             |
| Made, and InvenTree has something else                 | Warning: "Undone in InvenTree"           | "Round 2 set 5%. InvenTree now has 10%. Confirm 5% again, or clear it."                                                                                                          |
| Made, and InvenTree has nothing                        | Warning: "Undone in InvenTree"           | "Round 2 set 5%, and InvenTree no longer has it." Then "Clear it before approving." for a value, whose parameter is gone, or "Confirm it again, or clear it." for a company part |
| Made, and a fill, whose section doesn't read InvenTree | Green: "Filled in round 2"               | "Round 2 set SOT-23. If it’s been taken out in InvenTree since, confirm it again."                                                                                               |
| Deleted since (`gone`)                                 | Warning: "Undone in InvenTree"           | As for "Undone" above                                                                                                                                                            |
| None of these                                          | As now                                   | As now                                                                                                                                                                           |

- **The value confirmed now must be the one planned,** or the round says nothing of it.
- **InvenTree has it already** reads as now, whatever a round that never made it says.
- **While the field is off,** since InvenTree wasn't read or the Part takes no change, a refusal says only "Prepare again if you fixed it there."
- **A fill Match must check again** says that instead of "confirm it again".
- **An image or datasheet** is for every lot that uses the Part. Its pill is "Can’t be sent now", and its sentence says every lot it could go with is in a round already. `claimed_by` is then a round that may still give a lot back, if there is one. "Change it on the Part in InvenTree." is said only once every lot is added.
- **A deleted datasheet** says "The next round adds it again unless the Part has another by then." Preparing plans the selected PDF for any lot that fills what its Part lacks while the Part has none, and needs no new confirmation. A deleted image says the next round sets it again.
- **A record it needs** gives the same way on as in Added, for one never made and for one kept as found.
- **A Part that was locked or not purchaseable** says only "Prepare again." once the page's read shows it isn't now.
- **Another reason** takes the refusal's place: "You said nothing was made. Prepare again to send 5%."
- **A round that has the lot but didn't add it** changes "already added this lot" to "has this lot". It doesn't send the operator to InvenTree, since the round may still give the lot back.
- **With `claimed_by`,** a made value has no "confirm it again", since no round could send it. It says to change it on the Part in InvenTree. The page disables confirming there, and offers no other parameter to change. The server takes it today, and it does nothing.

**Confirming an undone value again.** The editors disable the button for an unchanged value, so today it must be cleared first. For a made step the button reads "Confirm Tolerance again" and is enabled: in `ParameterChangeEditor` and `CompanyPartEditor` when the change is undone, and in `ParameterFillEditor` while the fill is offered. The server records the same value again as a new confirmation. It refuses a fill only once Match has searched again and found it present (`fill_template_not_missing`), and Records then shows no button. `undoneIssue` says "Confirm it again in Records, or clear it." For a fill it adds "If it isn’t offered, check Match again.", which keeps the longest message within 256 characters.

**3. Lot page,** above the decision, from `last_round`:

| Outcome                             | Sentence                                                                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `made`                              | "Round 2 added this lot to InvenTree as stock item #60."                                                                                                                                          |
| `gone`                              | "Round 2 added this lot, and its stock item was deleted in InvenTree. It’s never added again."                                                                                                    |
| `kept`                              | "You kept stock item #60 for this lot in round 2."                                                                                                                                                |
| `unknown`                           | "It isn’t known yet whether round 2 added this lot. That round shows what can settle it."                                                                                                         |
| `waiting`                           | "Round 2 has this lot and can still add it."                                                                                                                                                      |
| `not_made`, still live              | "Round 2 didn’t add this lot, but isn’t finished. Once it is, the lot can be prepared again."                                                                                                     |
| `not_made`, released                | "Round 2 didn’t add this lot: InvenTree refused its currency. Correct it if you need to, then prepare it again."                                                                                  |
| `not_made`, `earlier_stock_found`   | "Round 3 didn’t add this lot: stock item #60 may be this lot’s already. If it is this lot’s, exclude the lot. If it isn’t, add the lot again as a new one."                                       |
| `not_made`, `attribution_key_taken` | "Round 2 didn’t add this lot: stock item #60 already has its intake barcode. If that item is this lot’s, exclude the lot. If it isn’t, take the barcode off it in InvenTree, then prepare again." |

The last two are by rule. Each reason's row says whether preparing misses what stopped it, so that a new round would stop there again unless its advice is followed. The lot page and Ready to add give that advice, also when another step with such a reason ruled the lot out.

An excluded lot, and any lot of an archived batch, has the sentence without what to do next.

The review button's reason follows: "Already added" only for `made`, `gone` and `kept`, else "Round 2 has this lot".

**4. Ready to add.** A released lot is listed with a warning pill "Not added in round 2" and the reason under it, with the same advice as the lot page. The pill isn't a link, since the row is a checkbox's label. Nothing is blocked, since the cause may have been fixed in InvenTree. `ManualWorkspace` passes the operator review's `last_round`.

**5. Match.** No visit is needed: preparation accepts the Part the lot's own round made. If the operator checks Match again, it is found by its number, and "Add stock" is the answer. One text changes: "Its stock was never created." becomes "Its stock hasn’t been created.", since only a live claim is shown there now, and its round may still add it. `match_stock_not_covered` already says to decide again there.

**6. Approve.** The new round makes what was never made, once. The first round's page changes only its way on.

**While a round runs** ([#1482](https://github.com/MitchReyno/InvenTree-Importer/issues/1482), Medium, Pre-existing). The journal calls a run `recovery_required` from a send until its answer.

- `reportedRunState` looks at a running dispatch before the journal, so the run reads `running`. It reads `stopping` only if a cancellation came after what the dispatch was asked for. `selectionRevoked` already tells that for a queued one.
- A queued check, and a dispatch that ended or was interrupted, still give `recovery_required`.
- Attention leaves out a run whose dispatch is running, and the header's inventory step reads as working. `effect_certainty` keeps its value in the contract.
- Added's "uncertain" count, "Needs attention" and warning banner leave out a running round. The row still says "InvenTree may be adding this now. Its result isn’t known yet."
- What is allowed doesn't change. `recovery_allowed`, `recovery_action` and the source history use the journal's state. In `run-commands.service.ts`, start returns early once there is a dispatch, and cancel tests only `settled_complete`.
- A running check would now read "Adding to InvenTree", the fault of [#1211](https://github.com/MitchReyno/InvenTree-Importer/issues/1211). Added's heading and strip both say "Working in InvenTree" instead, which is true for either. That fixes #1211 too.

**Server changes in task 16,** all display: `reportedRunState` with its cancellation fact, attention's filter, and `undoneIssue`'s text.

**Limits.**

- Records can't tell that a fill was undone, since that section doesn't read InvenTree. The sentence says what to do if it was, and preparation blocks it.
- If the runner's process dies, its dispatch stays `running` until it is settled, so the round reads as working until then.
- A dispatch that a fault leaves `running` for good ([#1352](https://github.com/MitchReyno/InvenTree-Importer/issues/1352), Low, Pre-existing) reads as working too, and is no longer listed as needing attention.
- Review offers Split and Merge for a lot released on the operator's word. The server refuses each with the reason, before anything changes.
- "Prepared again in round 3." doesn't say what came of round 3. That round's page does.

**The facts the pages need,** all added by task 15:

- on each lot of the operator review: the last round that claimed it, by number and run, whether that claim is live, what became of the line, the reason, and its item;
- on each result of a round: whether it can be prepared again, or was, and in which round;
- on each fill, change and added part in Records: what the last round to plan it did, by number and run, with the reason, and whether the lot can still be approved.

#### Other parts

**An upload sent again.** InvenTree's storage gives a taken file name an underscore and seven letters or digits before the extension. `attachmentDifferences` takes the app's own name with or without that. The name holds the upload's own key, so no other file fits.

**Sequence test.** Each seed drives two lots, in one of two batches: lots for an existing Part with a changed value, a supplier part and a file, or lots for new Parts whose category, template, link and manufacturer are new too. It takes them through preparing, approving, refusing, losing a reply, landing late, each answer, resuming, checking again, renaming the category, undoing in InvenTree the value a round changed, and a second approval on its own connection at any point of a settle. After every step:

- each key has at most one live claim, a followed one was never made, and what was never made stays so;
- the fake holds at most one record for each lot, Part, draft and upload. Two are allowed only for a second copy of a file after a wrong answer;
- what was made stays claimed, and the source is held exactly while something is unknown or a dispatch is active;
- a change an earlier round of the lot made is sent again only after a later confirmation.

**Rejected.**

- **Storing the release** on the claim or the run. It would be a second record of what the journal says, with its own ways to go stale.
- **Moving the claim to the new run.** The old run's rows are its authority, and `loadRun` checks them.
- **Keeping every claim released on the operator's word.** A lost reply would then always need the lot typed again.
- **Blocking a lot until its refused value is changed.** The cause can be fixed in InvenTree.

## State, authority and failure behavior

### State table

| Field or record                                                                                                                                                                                                 | Meaning                                                                                                            | Set by                                                                                                                                                                                                                                                                                              | Cleared by                                                                                           | Read by                                                                                           | Invariant                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lot stock detail selections (batch, tags, packaging with seal, condition, notes, unit price with optional currency, approximate): `capture_selection` rows with `field` `stock_*` on the lot                    | The operator's choice per detail                                                                                   | A lot edit's `stock` member, sent from Review's stock record or by Confirm and Confirm all, with the operator as actor (`add_tags` adds to the lot's tags as they stand then); a split copies the lot's own selections to each child, and a merge writes each one the lots agree on, else `unknown` | Never; a later selection supersedes                                                                  | Records read; review facts and preparation from task 5                                            | Immutable history; tags stored normalised (`nsn:dddd-dd-ddd-dddd`, no case-insensitive duplicates), at most 32; packaging text fits 50 characters; a set price is stored without trailing fractional zeros, has at most six decimal places and, on an active lot, resolves a currency, its own or the default; only `set` values are planned; an accepted write changes a field only from the base it sent, else the whole edit is refused (`stock_field_changed`); `add_tags` never brings back a tag removed since its base; a split or merge never carries the approximate mark |
| Batch default stock details (batch, tags, packaging, currency): `capture_selection` rows with `field` `stock_*` and no subject                                                                                  | Fallback for inheriting lots; lot tags merge with the default tags                                                 | Batch settings (`batch_settings` `stock_defaults`, every default on each save with its base, an unchanged one writing nothing) or a `defaults` edit                                                                                                                                                 | Never; superseded                                                                                    | Effective-value read                                                                              | A default can't `inherit`; the default currency can't be cleared while an active lot's price relies on it; an accepted save changes a default only from the base it sent, else the whole edit is refused                                                                                                                                                                                                                                                                                                                                                                           |
| `capture_lot.operator_edited` (existing)                                                                                                                                                                        | The operator changed the lot, so the lead session keeps to suggestions for it                                      | Any operator lot edit, now including a stock-only one                                                                                                                                                                                                                                               | Never                                                                                                | Lead session tools, brief `lot_edit` entries                                                      | A lot with operator stock details can't have its observations moved by the lead                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `capture_catalogue_draft_identity` (batch, draft ID, kind)                                                                                                                                                      | A catalogue record the batch may create: category, template, link or manufacturer                                  | A `catalogue_draft` `create` edit, from Review's "create as draft", with the first version in the same revision                                                                                                                                                                                     | Never; an ID is never reused, even after retirement                                                  | Every version insert (foreign key); create refuses a used ID (`catalogue_draft_exists`)           | One kind per identity, fixed for life                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `capture_catalogue_draft` versions (value, `retired`, `version` = the batch revision that wrote it)                                                                                                             | The draft's value as of that revision; the newest unretired version is the draft                                   | `create`, `update` (only the fields in `set`, refused unless each `base` holds) and `retire` (refused unless its base is the newest version, and while a Part or draft names it)                                                                                                                    | Never; a later version supersedes, a retired one ends the draft                                      | Capture snapshot `catalogue_drafts`, records read, Part spec validation, preparation from task 10 | Immutable; parent chain acyclic; a checkbox template has no units; no two active drafts share InvenTree's uniqueness key, and no manufacturer draft shares a supplier company draft's name; a link pairs an existing or drafted template and category and never changes; unused drafts left out of plans                                                                                                                                                                                                                                                                           |
| Part spec draft references (`capture_selection` Part choice `{draft_id, kind}`)                                                                                                                                 | The Part uses a drafted category, template, link or manufacturer                                                   | Capture's Part editor, or a Review record edit sending the field as read; a `create` edit with `then` drafts and chooses in one revision                                                                                                                                                            | Never; a later choice supersedes                                                                     | Records read, review model (`catalogue_draft_unplanned`), match keys (a draft maker's name)       | Names only active drafts of the right kind; a draft parameter's link pairs its template with the Part's category; split and merge keep the spec as other choices                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Datasheet extract (derived media)                                                                                                                                                                               | Pages cut from a retained PDF, as a derived version whose recipe is `pdf-page-extract/1`                           | The media worker, after an operator's page range                                                                                                                                                                                                                                                    | Never; a new range makes a new version                                                               | Capture, Records, preparation                                                                     | Names its source version, source digest and range                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Decode failure reason (`media_decode_result.reason`, migration 0100)                                                                                                                                            | Why an extract failed; null for every other result                                                                 | The media worker, with the result                                                                                                                                                                                                                                                                   | Never; the result is immutable                                                                       | Media snapshot (`derivations[].extract_failure`), Capture                                         | Set only on a failed result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Fetched copy's source (`media_evidence.source_url`, `fetched_at`, migration 0100)                                                                                                                               | The web address and time a retained file was fetched from; both null for an upload                                 | Fetch PDF, with the evidence row                                                                                                                                                                                                                                                                    | Never; removal hides the evidence as usual                                                           | Media snapshot (`evidence[].fetched_from`), Capture                                               | Both set or both null; the bytes started as a PDF                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Manufacturer part's attachment list (validation reads, `ChangeFacts`)                                                                                                                                           | Whether the manufacturer part chosen for an existing Part already has a `Datasheet`                                | A target validation, from one complete list                                                                                                                                                                                                                                                         | A new validation replaces it                                                                         | Preparation, and approval, which rebuilds the plan from it                                        | Only a complete list proves absence; the executor lists again just before the write                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `manufacturerDatasheets` (effects plan `/5`)                                                                                                                                                                    | Which file goes on which manufacturer part, and as what                                                            | Preparation                                                                                                                                                                                                                                                                                         | Never; the plan is sealed                                                                            | Executor, preview, Changes                                                                        | Names an existing manufacturer part or the step that creates one; a full document follows its extract                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `partAttachments[].comment` (effects plan `/5`)                                                                                                                                                                 | What a new Part's file is attached as: `Datasheet`, `Datasheet (full document)`, or null for the artifact comment  | Preparation                                                                                                                                                                                                                                                                                         | Never; the plan is sealed                                                                            | Executor, preview, Changes, and a later run that uses the upload again                            | Set only for a PDF on a Part this batch creates; an extract has its full document beside it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Provenance basis artifact                                                                                                                                                                                       | Inputs for one record's provenance                                                                                 | Preparation                                                                                                                                                                                                                                                                                         | Never; immutable with the approval                                                                   | Executor provenance step                                                                          | Plan references it by digest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Archive artifact                                                                                                                                                                                                | The batch's evidence zip                                                                                           | Preparation                                                                                                                                                                                                                                                                                         | Never                                                                                                | Executor archive step                                                                             | Deterministic for the same evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `deployment_designation` row for an `inventree-effects/2` deployment                                                                                                                                            | A designated target on `/5`                                                                                        | `pnpm apply:designate` for a target with no designation, in the same transaction as its `inventree-effects/2` deployment                                                                                                                                                                            | Never (append-only); a target on `/4` is not moved, its database is wiped and it is designated again | As BI-042: runner identity check, readiness, header, Settings                                     | One designation per target; a target already designated is refused (`designation_exists`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `/5` operation kinds: `stock_tags`, the four catalogue creates (below), `parameter_change`, `add_manufacturer_part`, `add_supplier_part`, `provenance_attachment`, `archive_attachment`                         | Journalled steps                                                                                                   | Executor                                                                                                                                                                                                                                                                                            | Never                                                                                                | Recovery, Added view                                                                              | Intent before send; generated bytes match committed digest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `executor_supported_operation` kinds `create_category`, `create_template`, `create_category_link`, `create_manufacturer`                                                                                        | One catalogue draft's create                                                                                       | Reservation, for each draft the plan's Parts need that no earlier run made                                                                                                                                                                                                                          | Never                                                                                                | Executor, run states, result rows                                                                 | One per draft in a plan, after the creates it names; all admitted as capability kind `catalogue_create`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Plan `catalogue` (`/5` only)                                                                                                                                                                                    | The drafts the plan's Parts need, in creation order, with their stored text and `prior`                            | `/5` plan encoder                                                                                                                                                                                                                                                                                   | Never; immutable with the approval                                                                   | Catalogue creates, their verification, the Parts that name them, preview                          | Exactly the drafts needed, in the one order `orderedCatalogue` gives; text is what InvenTree stores                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `executor_record_identity` kinds `category`, `parameter_template`, `category_parameter`, `manufacturer`                                                                                                         | The create that stands for a draft in its source                                                                   | Reservation                                                                                                                                                                                                                                                                                         | Never                                                                                                | Preparation (`prior`), approval, reservation                                                      | One per draft and source, so a draft is never created twice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `manual_list_read_intent.subject_kind`                                                                                                                                                                          | Whose list read this is: a lot's Match search or a catalogue draft's check, whose identity `lot_id` then holds     | Preparation, with the intent                                                                                                                                                                                                                                                                        | Never                                                                                                | Lot receipts (`lot` only), `requireCatalogueReads` (`catalogue_draft` only)                       | A prepared plan has exactly the reads its new drafts need, each answered                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Preview `catalogue_notes`, `choices`                                                                                                                                                                            | The case-only match for a draft, and a template's choices                                                          | Preparation                                                                                                                                                                                                                                                                                         | Never; immutable with the preparation                                                                | Preparation tree and rows                                                                         | A note holds nothing back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Result `refused_fields`                                                                                                                                                                                         | The fields InvenTree named when it refused a catalogue create or an update                                         | Derived from the retained reply on each read                                                                                                                                                                                                                                                        | Never stored                                                                                         | Changes (task 12)                                                                                 | Only on a refused catalogue create or update                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Review fact `stockDetails` on a lot (`manual-lot-review/3`), only when the lot has a detail to add                                                                                                              | The details and tags the lot's stock item is added with, as the operator reviewed them                             | Derived by `materialize` from the lot's selections, the batch defaults and accepted agent facts each time review facts are built                                                                                                                                                                    | Never stored apart from the review's fingerprint; rebuilt on every read                              | Lot review fingerprint, stock detail gates, preview, `/5` plan encoder                            | Absent for a lot with no detail, so its fingerprint doesn't change; a change to any detail, its default included, voids the lot's review                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Plan stock line `details` and `tags` (`/5` only)                                                                                                                                                                | The sealed values of the stock create's body and of the tags step                                                  | `/5` plan encoder                                                                                                                                                                                                                                                                                   | Never; immutable with the approval                                                                   | Stock create body, its verification, tags step, preview                                           | Only values InvenTree stores as sent; an undecided detail is absent; `/1`–`/4` lines have neither field                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `executor_supported_operation` kind `stock_tags`                                                                                                                                                                | A stock line's one tags step                                                                                       | Reservation, for each `/5` line with tags                                                                                                                                                                                                                                                           | Never                                                                                                | Executor, run states, result rows                                                                 | Depends on its line's create and link; journalled as reads before the update, the update (`create`) and read-backs (`verify`)                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `executor_supported_conflict` reason `tags_conflict`, and `own_record_missing` on a tags step                                                                                                                   | The step settled without its tags confirmed: the item holds other tags, or it was deleted after an update was sent | Executor, naming the read that showed it                                                                                                                                                                                                                                                            | Never                                                                                                | Run states, result rows, recovery selection                                                       | Terminal: no later update is sent. Never recorded on a step already confirmed. `own_record_missing` is never recorded on one never sent                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `executor_supported_recovery` kind `resend_tags`                                                                                                                                                                | The operator chose to send a lost tags update again                                                                | Recovery selection, while `tagsRecovery` offers it                                                                                                                                                                                                                                                  | Never                                                                                                | Executor, journal authorisation, runner dispatch                                                  | Offered only when the newest read-back, taken after the latest update, showed no tags; the update is sent only if a further read still shows none                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `capture_fill_confirmation.expected_row_pk`, `expected_data`                                                                                                                                                    | The parameter row and value Review showed when the operator confirmed a change; both null for a fill               | `confirm_fill` with `expected`, from Review                                                                                                                                                                                                                                                         | Never; the newest row for the lot, Part and template is the choice, and a null value clears it       | Records read, review facts, preparation                                                           | Both set or both null; at most 500 characters, as InvenTree holds; ignored once the lot's target is another Part                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `capture_company_part_confirmation`: lot, Part, role, company or manufacturer draft, number                                                                                                                     | A manufacturer or supplier part the operator adds to an existing Part                                              | Its Capture edit, from Review, with the operator as actor                                                                                                                                                                                                                                           | Never; a later row supersedes, and a null number clears it                                           | Records read, review facts, preparation, `catalogue_draft_in_use`                                 | One current choice per lot, Part and role; only a manufacturer can be a draft; number at most 100 characters; ignored once the lot's target is another Part                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Review fact `existingPartChangesSha256` on a lot, only when it has one                                                                                                                                          | The changes and expectations the operator reviewed                                                                 | Derived from the rows above each time review facts are built                                                                                                                                                                                                                                        | Never stored apart from the review's fingerprint                                                     | Lot review fingerprint, preparation, approval                                                     | Absent for a lot with none, so its fingerprint doesn't change; a new choice or expectation voids the review                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `changes` in a lot's retained Match validation facts (`StageFacts`, in `manual_match_validation.findings_bytes`)                                                                                                | What preparation read of each confirmed parameter and company: a state, and the company part InvenTree has         | Preparation, from Match's third pass, only for a lot with changes, or `/5` fills                                                                                                                                                                                                                    | Never; the next preparation writes its own                                                           | Preparation's plan and issues, and approval's rebuild of the same plan                            | A finding is a state, never a raw reply; one that couldn't be read is `unknown` and blocks; absent for every other lot, so its bytes don't change                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Plan `existingPartChanges` (`/5` only)                                                                                                                                                                          | Each change with its expected state, one per Part and template, or Part, role and company                          | `/5` plan encoder, from preparation's reads                                                                                                                                                                                                                                                         | Never; immutable with the approval                                                                   | Existing-Part steps, their verification, preview                                                  | Absent from `/1`–`/4`; approval rebuilds it from the retained reads and compares bytes; no fill and change share a template                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `executor_supported_conflict` reasons `existing_value_changed`, `part_locked`, `parameter_value_refused`, `manufacturer_part_present`, `supplier_part_present`, `company_role_missing`, `part_not_purchaseable` | The re-read showed another state than the plan expects                                                             | Executor, naming the read that showed it                                                                                                                                                                                                                                                            | Never                                                                                                | Run states, result rows, recovery selection                                                       | Terminal, with no write sent and no recovery offered; never recorded from a refused or incomplete list                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

#### Settling a refused write, and a create with no record ID (D11)

| Field or record                                                                                                  | Meaning                                                                                                             | Set by                                                                                                                         | Cleared by                                                           | Read by                                                                                                                                                 | Invariant                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Refused (derived; result `rejected`)                                                                             | InvenTree answered 400 to a create or update and stored nothing                                                     | Nothing stored: worked out from the retained replies and the kind's entry                                                      | Never; replies are immutable                                         | `supportedStates`, and through it apply, recovery, `resumable`, dependants, guard release, claims and results                                           | Certainty is `none`, only an update names a record, and it is never sent, checked or offered again                                         |
| `executor_supported_recovery` kinds `name_record`, `settle_not_made`, `keep_as_found`                            | The operator's answer, with its actor                                                                               | `recover`, while the run offers that answer                                                                                    | Never; a later cancellation revokes one not yet run                  | The runner's offer check and apply                                                                                                                      | Sends no write; one the run no longer offers does nothing                                                                                  |
| `executor_supported_recovery.remote_pk` (new, nullable)                                                          | The record the operator named, or kept                                                                              | `recover`, with `name_record` or `keep_as_found`                                                                               | Never                                                                | Apply: the `verify` read, or the check that this is still the record it showed                                                                          | Set exactly for those two kinds; naming alone attributes nothing                                                                           |
| `executor_supported_recovery.ruled_out_pks` (new, nullable)                                                      | The matching stock items the operator was shown and said are not the one                                            | `recover`, with `settle_not_made`                                                                                              | Never                                                                | Apply and the result row, when they look for an item that contradicts the answer                                                                        | Set exactly for that kind, empty the first time; each ID was named by the run when it was sent, or ruled out earlier; sorted, at most 1000 |
| Contradicting stock items (derived; result `matching_stock`)                                                     | Stock that may be what a lost create made                                                                           | Nothing stored: worked out from the latest `settle_not_made`'s retained item reads, less attributed, older and ruled-out items | A later answer, or another effect taking the item                    | Apply, the result row and `recover`                                                                                                                     | Only on a stock create still unknown with no record                                                                                        |
| `executor_supported_assessment` `matches` on a create with no ID of its own                                      | The named record is the one this create made                                                                        | Apply, once the read equals what was sent and no other effect has the record                                                   | Never; a later inspection adds a row                                 | `supportedStates` for the effect's record, and every reader of a create's record, including the prior Part check that reads the stored `remote_pks` now | One record per effect, and one effect per record on the target                                                                             |
| `executor_supported_conflict` reason `create_not_made`                                                           | The operator said nothing was made                                                                                  | Apply, on the create's own result, when the wait has passed and the stock read shows no item left to rule out                  | Never                                                                | `supportedStates`, dependants, claims and results                                                                                                       | Terminal, with no record                                                                                                                   |
| `executor_supported_conflict` reason `record_kept_as_found`                                                      | The record exists but differs, and the operator kept it                                                             | Apply, on the read that showed the difference                                                                                  | Never                                                                | `supportedStates`, dependants, claims and results                                                                                                       | Terminal; the ID is the one that read names; the claim is kept                                                                             |
| Claim rows: `executor_operation`, `executor_part_identity`, `executor_record_identity`, `executor_part_transfer` | A run approved this lot, Part, draft or upload                                                                      | Reservation                                                                                                                    | Never deleted; released when the run's step was never made (derived) | One helper, for preparation, reservation, Capture, Review and Match                                                                                     | At most one live claim (D12); the old run's rows stay readable                                                                             |
| `replaces_run_id` on each claim row (`released_claims`)                                                          | The run whose released claim this one follows; null for a key's first claim                                         | Reservation, from the claim it read under the locks                                                                            | Never; written once with the row                                     | The unique key, and Added for "Prepared again in round 3"                                                                                               | Each key has one first claim, and each claim is followed at most once                                                                      |
| `executor_supported_conflict` reason `earlier_stock_found` (`released_claims`)                                   | An item equal to what an earlier round sent for this lot is in InvenTree, though the operator said nothing was made | Apply, on the look just before the line's create                                                                               | Never                                                                | `supportedStates`, dependants, claims and results                                                                                                       | Nothing was sent; the item is named, never attributed                                                                                      |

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
| Fetch policy                                                                                     | Tests of the restored research policy (protected origin, redirect, HTML reply, size, time)                                                                                                                                                              | Fetch command         |
| Real server behaviour                                                                            | BI-042's local qualification script extended with the `/5` kinds                                                                                                                                                                                        | Local InvenTree 1.5.0 |

The fake proves only behaviour it models. Real-server claims rest on the local qualification.

## Migration, rollout and recovery

- **Migrations** (from the next free number after BI-042's):

  - stock detail selection columns or tables, and batch default columns;
  - catalogue draft tables;
  - the extract failure reason, the source of a fetched copy, and the `manufacturer_datasheet` operation kind (0100);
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
- **Datasheets (task 6, deferred limits).** One run of pages per extract, not the CLI's lists (`3, 5-6`). A PDF with only an owner password is refused, where the CLI cuts it. Both are for the operator to weigh; neither has an owner yet.
- **Plan size.** The 300 limit covers the catalogue effects of one preparation, which holds at most ten lots, so a 20-lot batch is at least two. Measured for ten lots, each with its own new Part of nine parameters: 130 catalogue effects and about 125 KiB of plan (`notes.md`, PR-E). Task 10 measured the costliest catalogue case, ten lots each with its own new category, manufacturer and nine new category links: 230 effects and 134 KiB. Without a new category the same lots take 130. Task 11's steps replace a lot's new-Part steps, since a lot has one target. Ten existing-Part lots, each changing nine parameters and adding a drafted manufacturer and both company parts, project to 120 effects and 65 KiB (`notes.md`, PR-J), so 300 stays. Both limits refuse the selection and ask for fewer lots.
- **Case-only twins (decided 2026-12-24).** A draft whose name differs from an existing category or company only in case gets a note and doesn't block (D4).
- **Category permission.** `/5` creates categories and category links, which need InvenTree's `part_category.add`. The shared roles list doesn't ask for it, since `/4` never uses it. Task 8 adds it when it designates `/5`.
- **Refused catalogue creates.** A template with units InvenTree doesn't know, or a record deleted or created by someone else between the last check and the send, is refused with a 400. The create settles as refused, and what needs it is never sent (D11). The corrected value can be prepared again from task 15 (D12).
- **Parameter values.** A value that doesn't fit its template's units, or an existing template's choices, is refused only when it is sent (#1380).
- **A draft that settled without its record.** A draft whose create was sent and then proved deleted, or that a finished run never sent, keeps that run's claim. Later rounds that need it block with `prior_record_unconfirmed`, and the way on is a new draft. D12 releases the claim of a draft that was refused, answered as not made, or ruled out. A deleted one, and one that could still be resumed, keeps it.
- **A create that lands after "Nothing was made" (accepted limit, D11).** The app stops waiting after five seconds, but InvenTree can finish later, and its 90-second Gunicorn timeout doesn't bound one request on a threaded worker. Five minutes makes this unlikely, not impossible. The result is an extra record without the intake barcode, and the row says this round won't know of it. Preparing the lot again looks for such an item first, and a new Part or record can only be sent again under the name InvenTree would refuse twice (D12). What is left is an item that lands between that look and the create sent straight after it.
- **A plugin that refuses after the save (accepted limit, D11).** A third-party InvenTree plugin with its own `post_save` handler could answer 400 after a parameter, template, link, category or location row was saved, or after any update was. InvenTree 1.5.0's own code can't. The refused record would then exist, and InvenTree would refuse a second one as a duplicate. A refused update would have changed its value while the page says it didn't.
- **A tags update lost and then refused (accepted limit, D11).** It stays unknown, since the lost send may have landed. It offers another read or resend, and not "Keep it as it is", which tags don't take.
- **An item's age can't always be proven (accepted limit, D11).** InvenTree 1.5.0 answers `creation_date` as `%Y-%m-%d %H:%M` in the server's own zone (`InvenTree/settings.py:514`, `:735`), with no offset and no read that gives the zone.
  - "I found it" can accept an equal item someone added up to about 12 hours before the send, on the operator's word.
  - "Nothing was made" can be contradicted by such an item, which the operator rules out by its ID.
  - An ID from a read kept before the send closes this only for a Part that Match listed stock for, which leaves out a Part the same run created.
- **Offered currencies.** InvenTree refuses a currency it doesn't offer and creates nothing, so the line settles as refused and the run goes on with its other lines (D11). Batch, packaging and notes that read as HTML are refused the same way (`strip_html_tags`, `clean_markdown`), so preparation blocks what `strip_html_tags` would refuse (`stock_text_unsupported`). Rarer Markdown in notes, such as a footnote, a link title or an `h6` heading, still reaches it. `/5` reaches this more easily than `/4`, whose stock create sends no operator text. Preparation doesn't check the currency: on the local stack, `XAU`, absent from the keys of `GET /api/currency/exchange/`, was refused, and `AUD` and `USD`, present, were accepted, but nothing proves that read lists exactly the accepted choices, so blocking on it could refuse a valid price.
- **Merged stock tags past 32.** A lot's own tags and the batch's default tags are each limited to 32, but the stock item takes both merged. Preparation blocks a lot whose merged tags exceed 32 (`stock_tags_limit`), naming the lot and the tags over the limit, and never drops one.
- **Undecided stock details.** A detail merged lots disagreed on is `unknown`, which can also be the operator's final answer, so it doesn't hold preparation. The plan writes nothing for it and the preview shows it as not set.
- **Media downloads on the local stack.** The local development InvenTree serves no media files itself: a download of an uploaded attachment with the writer token is redirected (302 to `/web`), and without it is refused (401). Attachment confirmation compares downloaded bytes, so BI-042's task 7 (PR-F, merged) added an authenticating media proxy in `tooling/inventree-dev`, and BI-042's task 8 (PR-G) qualifies attachment confirmation through it. This change's task 8 relies on that proxy.
- **Overlap with BI-022.** Both modify `review-records` "Unsupported record changes are honest"; this change syncs after BI-022's archive and rebases its block then.
