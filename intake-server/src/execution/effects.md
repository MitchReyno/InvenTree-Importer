# Execution effects

**Purpose** — Check which effects a plan can request and when the executor can confirm them.

**Include** — Attachment children, supervised record creation, gap fills, barcode attribution and failure handling by plan version.

**Exclude** — Verify the [target profile and writer](ARCHITECTURE.md#designated-targets) separately before dispatch. Use [cutover](cutover.md) for switching writers.

## Additive retained attachment children

`media-plan.ts` adds `bench-media-plan/1` and `owned-fake-media/1` without reinterpreting
stock-v1 bytes. Its supporting evidence and explicit attachment destinations are sealed
and pinned inside original approval reservation. No current media pointer can reconstruct
missing approved scope. Before any stock request, apply checks every supporting blob.

`attachments/attachment-apply.service.ts` and its journal/state/recovery helpers use the same physical supervisor,
external witness and source guard as stock. Each attachment read/write has its own committed
intent. Confirmation requires exact downloaded bytes and stock/artifact identity. A lost ACK
is unknown until explicit supported verification. A positive no-effect receipt permits only
selected original-run attachment repair; the stock loop is skipped. Historical confirmation
survives later removal and never grants replacement authority. The qualified protocol is an
owned persistent fake, not an InvenTree API compatibility claim.

## Additive supported effects

`effects/effects-plan.ts` adds `bench-effects-plan/1` and `owned-fake-effects/1` beside the stock and
media plans. Migration `0010_supported_effects.sql` adds the effects journal, Part identity
and transfer tables, and the immutable triggers and projection events those rows use. Legacy
stock and media bytes stay on their own versions. `applySupportedEffects` only orchestrates:
`effects-journal` commits one intent, result, effect or assessment; `effects-request` sends
at most once and checkpoints; `effects-body` builds the create payload; `effects-preconditions`
completes catalogue reads; `effects-evidence` attributes every trustworthy PK. Part
attachments go through `applyPartAttachmentEffect`. Guard reads, exact cancel-version aggregates
and source-hold updates use Drizzle on the same caller-owned client.

## Supervised record creation

`bench-effects-plan/2` (build `bench-effects/2`, capability `owned-fake-effects/2`, its own
supported-effects manifest) adds `create_location` and `create_company` beside the `/1`
effects; `/1` decode, bodies, manifest and recovery are unchanged. A deployment row and its
runner run one build, so retained `/1` runs keep their `/1` deployment. Both new effects derive
from typed draft bindings keyed by the stable `draft_id`, have no dependencies and run before
any Part or stock step. A new location's parent is an existing observed PK, re-read before its
create. A stock line takes either an observed location or a `locationOperationKey`, never both,
and resolves that PK only from a confirmed single-PK create that no inspection found missing,
changed or unavailable; every new
location must be consumed by a stock line. A company is a standalone output (`is_supplier: true`,
`is_manufacturer` from the draft) with no supplier-part links. An optional logo is plan evidence
sent as the company `image` in one multipart create, confirmed only when the output carries an
image. Migration `0016_record_effects.sql` admits the capability and kinds and adds
`executor_record_identity`; a later run of the same source reuses a confirmed, verified output
by draft identity and never creates again. New stock waits while its new location, or any
reused location or supplier, is unconfirmed or has failed an inspection; inspecting existing stock
still runs. A lost or malformed create stays unknown under the
original operation; only the existing explicit `verify_effect` of an attributed PK can confirm
it, and nothing ever searches by name. Transport record creates require `/2` on an owned
loopback target.

A new Part is one `POST /api/part/?tags=true` whose body is name, category, the approved tag
names and `copy_category_parameters: false`. Extra observed tags still confirm. Missing
requested tags, blank names, control characters, names over 100 characters, more than 32
names and ASCII case duplicates do not. Non-ASCII names compare exactly. An existing Part is
read, not patched. A lost Part acknowledgement stays unknown and blocks another create.
Consumed or deleted stock can be verified and cannot authorize a replacement. Unconfigured
media cannot carry evidence, lot attachments or Part attachments.

These checks use the owned inventory fake. They do not prove a live InvenTree mutation.

## Part images and gaps fills

`bench-effects-plan/3` (build `bench-effects/3`, capability `owned-fake-effects/3`, manifest `bench-effects-capability/3`) admits every `/2` effect and adds three kinds; `/1` and `/2` bytes, digests, manifests and behaviour are unchanged, and their readers refuse `/3`.
`effects/stage-effects-scope.ts` validates the new scope and derives its effects; preparation calls `supportedPlan` and then `encodeExecutablePlan` to encode the plan and validate it with the decoder used by approval and apply.

- **`part_image`** sets the image of a Part created earlier in the run (it depends on that create) or of an existing Part, as one multipart `PATCH /api/part/<pk>/`.
- **`datasheet_fill`** adds a retained PDF as a Part attachment commented "Datasheet" on an existing Part. The Part's `link` is never touched.
- **`parameter_fill`** creates a key parameter the Part has no row for, or fills one existing row whose value is empty (`PATCH /api/parameter/<pk>/`).
  An update needs that row to be the template's only row: a populated row for the template refuses it as `parameter_filled`, and a second empty one as `parameter_present`.

Each carries the value it expects to be missing (`expected`). Just before the write the executor re-reads it with journalled reads: the Part (`get_part`, for its image), its attachments (`list_part_attachments`; the spec counts an attachment commented "Datasheet", and the executor counts any comment starting "Datasheet", case-insensitively, as the importer's own check does, which can only refuse more) or its parameters (`list_part_parameters`), one page of up to 100 rows decoded with Match's strict scoped list decoder (`decodeMatchListPage`), so a row of another Part or another model (a parameter must name `part.part`, an attachment `part`) makes it malformed.
A row found on that page proves the field filled. Absence is proved only when that one response holds every row its count states: offset pages can shift between requests, so a longer list can't prove a datasheet or row absent and is treated as incomplete.
A field found filled is recorded in `executor_supported_conflict` (migration `0053`) against the read that found it; nothing is sent, the effect stays `none` with its `conflict`, offers no recovery, and the run's other steps continue.
An unreadable or incomplete re-read stops the run as a catalogue read does. InvenTree has no conditional update, so a write landing between that re-read and the request can still be overwritten; the manifest states this window, and it is accepted rather than prevented.

Attachment reuse is scoped to the target, original import source, resolved Part and content digest. The selected version stays in the approval and read receipts.
The original upload supplies the artifact key and expected comment for metadata and byte verification. Stage-effects runners can reuse an upload across Capture subjects or versions.
Earlier runners require the original transfer key, so preparation blocks an incompatible reuse before reserving stock. An earlier datasheet conflict and an upload awaiting confirmation produce distinct preparation issues.

An update whose reply is lost, or is an error other than a refusal, is still attributed to the record it was sent to. So is one interrupted before its result is recorded, as by a crash: its saved request names the record (`effects/write-target.ts`), and the next check first records the write as lost. A create or upload interrupted there names no record, so it takes the operator's answer ([A refused write, and a create with no retained record](#a-refused-write-and-a-create-with-no-retained-record)). Nothing is ever resent. A parameter create or update is confirmed by its response only when it names the row's Part (`model_type` `part.part` and `model_id`), template and value, and for an update the row it was sent to; otherwise, or when the response is lost, it stays unknown until `verify_effect` reads that row and finds the same Part, template and value.
A Part image is a file: it is confirmed only when the image the Part's `image` field names, downloaded from same-origin `/media/part_images/` (`readPartImageFile`), has the approved version's bytes and hash.
The executor checks it right after the upload; other bytes, or a lost download, leave it unknown for `verify_effect`. A datasheet follows the Part attachment rules: it is confirmed only by a downloaded-bytes check of its retained remote PK, so an upload interrupted after its PK is retained settles through verification, while one whose response is lost before the PK is retained takes the operator's answer and is never uploaded again.
A `/3` stock line may carry up to eight stock attachments, each a distinct version, under the same 64-version evidence and byte limits for the plan.

The transport sends the new kinds only through `sendPartImage`, `sendDatasheet` and `sendParameterFill`, each refused before any request unless the capability admits it: `owned-fake-effects/3` on an owned loopback target, or a `/4` capability (`CAPABILITY_GATES`); location and company creates accept `/2` or later.
A runner serves one build, so a `/3` plan is refused by a `/1` or `/2` deployment at reservation and by an earlier runner before transport.

## Effects on a deleted record

Someone can delete the record an unknown effect made, or the Part or stock item it was written to. A verification then has three outcomes, and sends nothing in any of them:

- **Confirmed**, when the effect's own record still exists and reads back as sent.
- **Settled as a conflict**, when InvenTree says the effect's own record is deleted, or, for a Part image or tags, the Part or stock item they are on (`effects/deleted-parent.service.ts`). The run then stops blocking later rounds of its source.
- **Still unknown**, on any other answer to that read, with another verification offered. That includes a record that still exists but was edited, or a stock item InvenTree moved when its location was deleted; putting it back or deleting it settles the effect, and so does the operator's "Keep it as it is".

`settleDeletedCreate` covers every record create (location, company, Part, parameter, manufacturer, supplier, stock, and `/5`'s catalogue records and company parts added to an existing Part) and a `/5` tags update.
`settleDeletedParent` covers Part attachments under every version, datasheet fills, parameter fills and Part images from `/3`, stock attachments from `/4`, and `/5`'s changed parameters.
A `/1`–`/3` stock attachment goes through the separate `attachments/attachment-apply.service.ts`, on the owned fake only, and is not covered.
The conflict's proof is InvenTree's deleted-record 404 for that model (`recordGone`), in the check's own read of the record by its known PK. InvenTree never gives that PK to another record, so the write can't be found there later.
The Part or stock item's 404 alone proves nothing about an attachment or parameter, which can outlive it: 1.5.0 stores one that arrives after the deletion, and deleting a Part leaves its stock items' photos. An image is a field of the Part and tags of the stock item, so there that record's 404 is the proof.
`settleDeletedParent` still reads the Part or stock item, to say which went and to stop the run's other writes to it. If that is deleted too, an attachment or datasheet records `attachment_parent_missing` and a Part image, parameter fill or changed parameter `part_missing`. Otherwise, and for every create and tags update, the conflict is `own_record_missing`.
A confirmed effect stays confirmed when its record is deleted later.
An effect with no retained PK can't be verified. A create InvenTree refused because its Part went after the last check settles as a refusal; any other takes the operator's answer (both below).

One deleted-record 404 for a Part, stock item, manufacturer Part, location, category, parameter template, category link or company, in any read or check the run journalled, proves it deleted for the whole run (`provenDeleted`, from `effects/deleted-records.ts`).
A 404 whose body the journal didn't keep (over 64 KiB, as a file download can answer) proves nothing.
By the rules in `effects/state-rules.ts`, `supportedStates` then marks three things (a fourth, `dependencyConflict`, needs no deletion):

- **`recordDeleted`**, on the create that made it. The create stays confirmed, but `recordUsable` refuses its record: no later effect is written to that Part, the run's Part output says `deleted` rather than `usable`, and preparation doesn't reuse it. A stock create doesn't ask `recordUsable` of its new Part: `targetDeleted` stops it, and otherwise it reads the Part again before it sends.
- **`targetDeleted`**, on each effect never sent that would be written to it or name it, whether the run created it or not. A supplier Part names its manufacturer Part, a stock line its location, and a new location its parent. A stock line is also marked when its new location is, since that location will never be made. Under `/5` an effect also names the catalogue records it needs (`effects/catalogue-records.ts`), and the mark follows every create that will never be made, through to the stock line. Apply skips it, and `resumable`, which Review's offer, recovery selection and the cutover share, refuses it.
- **`parentDeleted`**, on each confirmed effect written to it. The effect stays confirmed, since InvenTree stored it, and Changes says that its Part or stock item has gone and that what it wrote may be left on nothing.

An effect already sent is still verified. A link never sent isn't marked, since its own item read settles it. Two cases still offer a resume that can't send (#1335): stock in a reused location that only the run that made it has found deleted, and, before `/5`, a write that names a deleted company or parameter template.

A new Part's parameter, manufacturer and supplier creates each read that Part after their template or company and before the witness (`effects/effects-preconditions.service.ts`), and stop unless InvenTree still holds it. They don't compare its name or category, since the run made that Part whatever it is called now. A stock create reads it too, and also stops if it no longer has its approved name, category and tags. A supplier then reads the manufacturer Part it names, which must still be on that Part.
The read and the create are separate requests, so the Part can still go between them. 1.5.0 then refuses a manufacturer, supplier or stock create, which settles as refused, but stores a parameter on no Part. That parameter is confirmed, and the next create's read stops the rest and marks it `parentDeleted`. A Part or stock attachment, and a gaps fill that adds a row, can be stored the same way. If no later read finds the Part or stock item gone, nothing says so (#1339).

## A refused write, and a create with no retained record

These rules cover every effect and plan version the effects executor runs. `supportedStates` works them all out, and every reader of certainty or of a create's record uses it.

**Refused.** `effects/write-refusals.ts` says, for each kind, what InvenTree 1.5.0's 400 means. When every send got a retained 400 holding a JSON object that names no record, a create or update stored nothing: its certainty is `none`, it is marked `rejected`, and it is never sent, checked or offered again. The run goes on with what doesn't need it.
An update keeps the PK it was sent to, which is how the page tells it from a create. One lost send among its attempts leaves it unknown, since that one may have landed.
A refused Part image or tags update isn't read back. A refused link is, because its key on another item names a conflict, and on its own item confirms it.
An upload isn't settled this way, because InvenTree can keep the file and then answer 400. Any other status, a page that isn't JSON, or a body over 64 KiB stays unknown.

**Lost.** Any other create or upload with no PK takes one of three answers through `recover` (`effects/create-answers.ts`). None sends a write or searches for the record:

- **`name_record`.** Apply reads the record the operator named and compares it with the journalled request, as any check does. Only a match attributes it, and only while no other effect on the target has it.
- **`settle_not_made`.** Accepted from five minutes after the send. It records `create_not_made`. For stock, apply first reads the Part's 100 newest items (`effects/answer-apply.service.ts`). An item equal to what was sent contradicts the answer, unless it is another effect's, is proven older (`effects/stock-age.ts`), or is one the operator has ruled out. The result then lists it, and the operator either names it or answers again with every ID shown. A look that didn't finish settles nothing.
- **`keep_as_found`.** Offered when the latest check read a record of the right kind, on the right Part or item, that differs. It records `record_kept_as_found`, also for an effect whose PK was known all along. The run writes nothing more to that record.

Review's offer, recovery selection, the runner and apply all ask `answerOffered`. A create interrupted before its result is first closed as `transport_loss`.

What needs a refused, not made or kept record is never sent (`ruledOutBy`, from the same pass as `targetDeleted`), on every plan version.
Migration `0099` admits the recovery kinds and conflicts, the named record (`remote_pk`) and the ruled-out items (`ruled_out_pks`). Design D11 in BI-043 gives the reasons and the accepted limits.

## Effects plan 4: barcode attribution, real replies and stock attachments

`bench-effects-plan/4` (build `bench-effects/4`) has two capabilities on that one build: `owned-fake-effects/4` for an owned target and `inventree-effects/1` for a designated one.
Each has its own manifest (`bench-effects-capability/4`), keyed by capability rather than by version as `/1`–`/3` are, and a plan's `manifestDigest` names the one for its capability.
`/1`–`/3` bytes, digests and executors are unchanged. Preparation chooses the version by the deployment's capability (`effectsVersionFor`), and the runner configuration admits an owned `/4` profile and a designated profile with a media root.
A `/4` plan holds every `/3` effect and derives two more kinds per stock line (`effects/stock-steps.ts`): its `link_stock_barcode`, which depends on the stock create, and one `stock_attachment` per stock photo, which depends on the create and the link.
Derived steps don't count against the 100-effect budget (`catalogueEffects`); they have their own bound of ten lines with eight photos each.
Migration `0072` admits the two kinds, the conflicts `attribution_key_taken` and `attribution_conflict`, and the recovery `resend_link`.
Migration `0073` admits the conflicts `attribution_key_unlinked` and `link_not_attributed` and the recovery `settle_without_link`, and gives each journal intent an insert-ordered `sequence`.

The executor runs the catalogue effects first, then each stock line followed by its own link and attachments (`effects-apply.service.ts`'s `orderedSteps`).
A line stopped by an unreadable pre-scan or an item read that answers an error leaves its steps for recovery while later lines still run, so lines are not always attributed in order.
A line has four journalled steps (`effects/stock-attribution.service.ts`, design D4):

1. **Pre-scan.** A `scan_key` read posts `{barcode}` with the line's own `bi1:` key to `/api/barcode/` (`transport.scanOwnKey`, which refuses any other body or key).
   `stock-scan.ts` classifies only the recorded shapes: a 400 from plugin "None" saying "No match found for barcode data" is unowned, and a 200 from `InvenTreeBarcode` naming one stock item names its owner.
   Anything else, including a lost reply, is unreadable. Unowned lets the create go; an owner records `attribution_key_taken` against the scan, with the owner read back from its reply, and the line sends nothing more; unreadable sends nothing and is shown as `attribution_unreadable` (derived from the latest scan, not stored) with `resume_effect`.
2. **Create.** The stock body carries no barcode. Its reply must be a one-element list whose sent fields match, the quantity compared as a decimal (`effects-evidence.ts`'s `replyRules`); none, several rows or other values leave it unknown with every trustworthy PK attributed, and a key scan never adopts a create whose reply gave no PK.
3. **Link.** The item is read first (`get_stock`). An empty `barcode_hash` sends `POST /api/barcode/link/` (`transport.sendStockLink`), because a link replaces an existing barcode.
   The run's own hash goes straight to the read-back when this run sent a link; with no link of this run, any other hash records `attribution_conflict` and the own hash `attribution_key_unlinked` against that read.
   Another hash after this run sent a link records no conflict: the step stops with the link unknown, since the earlier send may still land and replace that barcode, and the next read-back decides.
   A link is attributed to its item and never confirmed by its reply. A link intent left without a result by a crash is closed as lost and attributed to the item when a recovery next runs the step.
4. **Read-back.** A second scan, journalled as a verification, records a receipt against the latest link: naming the item is `matches` and confirms every send of the link; no owner is `missing_or_changed`; unreadable is `unavailable`.
   What each offers next is below. A scan naming another item records `attribution_conflict`, after which the link counts as unwritten and a late commit is refused by InvenTree.

An unknown link offers one recovery whenever its run has no queued or running request: a check, its one resend or a settle (design D4, "Link recovery"). `effects/link-recovery.ts`'s `linkRecovery` decides it from `linkFacts`, which `effects/link-facts.service.ts` derives for `supportedStates` in intent `sequence` order: whether the one resend was sent (a resend link `proven_not_sent` does not count), the latest sent link, an item read since then that stopped a resend (another barcode, or nothing provable), and the latest read-back.
It also takes whether the stock line is attributed, confirmed with one PK (`dependencyMet`), the rule apply's link gate uses for every send.
A read-back newer than the latest link that found no owner offers `resend_link` while the resend is unused, no item read stopped it, the stock line is attributed and nothing else is unknown.
An inspection of the stock line as changed or unreadable doesn't withdraw it, because the resend's own item read sees what the item holds now, and `settle_without_link` otherwise; after an item read that stopped a resend, a newer read-back that finds no owner offers `settle_without_link`.
Anything else offers `verify_effect`. Review's offer, recovery selection, the runner's claim, the journal's authorisation of the resend and apply's settle all call it on a fresh read.
`settle_without_link` sends no write. Apply scans the key once more and then works `linkRecovery` out again from the journal: a scan naming the item confirms the link, one naming another item records `attribution_conflict`, and an unreadable or lost scan leaves the link unknown. An unreadable one is assessed as unavailable, so `verify_effect` is offered next. A lost one keeps its intent and a `transport_loss` result but adds no assessment, so the earlier one stands and the settle is offered again.
Only a scan finding no owner, with the settle still offered, records `link_not_attributed` against that scan, so the stock stays confirmed, its attachments are never sent and the run can settle incomplete.
A lost link may still land after that scan; the Added view says the item was not linked and asks the operator to check its barcode.

`resend_link` is the one resendable request, sent at most once per link. It runs under the original run; the journal admits its create despite the run's `recovery_required` state.
It reads the item again first, so a lost link that committed meanwhile is confirmed by the read-back without a second send, and one that commits after the resend is refused as already linked.

A link is sent only once its stock line is confirmed with one PK; a stock attachment also needs its link confirmed, and neither inspected as missing, changed or unreadable.
Until then the step offers no `resume_effect` and the cutover does not count it as pending (`dependencyUnconfirmed`, derived in `supportedStates`).
An attachment held by a lot found changed is released only when a later check finds the lot as created. A lot that was used keeps verifying as changed, so its line settles `settled_incomplete` with the photo unsent (design "Risks and open decisions").
Apply's gates, `linkRecovery` and that flag share one rule, `effects/state-rules.ts`'s `dependencyMet`. A link never sent whose item read says the item is gone (`recordGone`: exactly the recorded deleted-record 404 for its model, `stock_read_deleted.json` or `part_read_deleted.json`) records `link_item_missing`, which settles it.

A stock attachment is uploaded only once its line's link is confirmed: one multipart `POST /api/attachment/` with `model_type` `stockitem` and the item's PK (`attachments/stock-attachment-apply.service.ts`, `transport.sendStockAttachment`).
It is confirmed as a Part attachment is, by its retained PK, metadata naming the item and downloaded bytes matching the approved digest.
An upload whose reply is lost before its PK is retained takes the operator's answer, names the stock item (`stock_item` in the result), and is never uploaded again.
Left unknown on a stock item that was deleted, it settles as [a deleted record's effects](#effects-on-a-deleted-record) do.
Preparation blocks any `/4` upload over 10 MiB with `attachment_exceeds_server_limit` naming the file, because InvenTree 1.5.0 refuses it.

`/4` parameter creates and fills send `model_type` `part`, as 1.5.0 was recorded accepting; replies and reads keep the dotted `part.part`, which the `/4` decoder treats as the same model. The same decoder serves a create's confirmation and its `verify_effect`.

InvenTree has no conditional link, so a barcode applied to the item between the read in step 3 and the link is overwritten, as a Part field written between a `/3` re-read and its update is. The window is one request long and is accepted rather than prevented (design "Risks and open decisions").

## Effects plan 5: stock details and tags

`bench-effects-plan/5` (build `bench-effects/5`) does everything `/4` does, by the same code: `effects/effects-version.ts`'s `isRealServerVersion` covers both. It adds what a stock line carries, and [catalogue creates](#effects-plan-5-catalogue-creates).
It also makes [changes to an existing Part](#effects-plan-5-changes-to-an-existing-part). Its catalogue effects are limited to 300 rather than 100 (`maxCatalogueEffects`).

**Details.** A `/5` line holds `details` and `tags`, and a line of any other version holding either is refused. The stock create sends the details: batch, packaging, status, notes, and a price with its currency.
`stock-line-details.ts` admits only values InvenTree stores as sent, so the create's reply can be compared with them. All are text in the plan; the status becomes a number only in the request.

**Tags.** InvenTree ignores tags on a stock create, so a line with tags has a `stock_tags` step after its link and before its photos (`effects/stock-tags.service.ts`):

1. **Read.** The item is read with its tags. The update is sent only while it has none, because an update replaces them all. Other tags record `tags_conflict` and nothing is sent. So do the planned tags, unless this run had already sent an update.
2. **Update.** One `PATCH` sets the planned tags. Its reply confirms nothing.
3. **Read-back.** The planned set, in any order and case, confirms the step. Any other tags record `tags_conflict`. No tags, or an unreadable reply, leaves it unknown.

A deleted item, in either read, follows [Effects on a deleted record](#effects-on-a-deleted-record): it settles an update left unknown as `own_record_missing`, and one never sent is marked `targetDeleted`, with no conflict.

An unknown step stops the run's later steps. `effects/tags-recovery.ts`'s `tagsRecovery` offers `resend_tags` once a read-back newer than the latest update found no tags, and `verify_effect` otherwise. A resend starts again from the read.
`effects/step-recovery.ts`'s `stepRecovery` joins this rule with `linkRecovery`, and Review's offer, recovery selection, the runner and the journal all ask it.

Migration `0092` admits the kind, `tags_conflict` and the recovery, and raises the journal's limits on a step and its request to 64 KiB, which the longest notes need.

## Effects plan 5: catalogue creates

A `/5` plan's `catalogue` holds each catalogue draft its Parts need (`effects/catalogue-plan.ts`): a category, parameter template, category link or manufacturer, with its text as InvenTree will store it.
A Part's spec names a draft by its ID. `orderedCatalogue` puts each draft after the ones it names. The encoder and decoder both use it, so a missing, extra or misplaced draft is refused.

Each draft no earlier run made has one create: `create_category`, `create_template`, `create_category_link` or `create_manufacturer`. All four are admitted as `catalogue_create`.
An effect that names a record this run will make holds `<field>_operation_key` in place of `<field>`, and depends on that create. The request takes the PK when it is sent.

- **Confirmed** by the record create rules, comparing every field sent (`effects/catalogue-body.ts`). A template's units and choices are compared as stored.
- **Refused** creates settle, and rule out what needs them. The result row's `refused_fields` names the fields InvenTree objected to, so the interface can point at the draft.
- **Unknown** creates stop the run, and are never looked for by name. They take the operator's answer ([A refused write, and a create with no retained record](#a-refused-write-and-a-create-with-no-retained-record)).
- **Read before sending.** A child category reads its parent, and a link reads its category and template. A Part reads every record its spec names, the run's own included. A record that is gone is [proven deleted](#effects-on-a-deleted-record), and rules out what needs it.
- **Used once.** `executor_record_identity` keeps each created record's PK by draft. A later run of the source binds it as `prior` and creates nothing. A plan prepared before that is refused at approval.
- **Held.** An effect is offered for resuming only while every create it depends on, or names in its input, is confirmed and not found changed (`neededCatalogueCreates`), and nothing it waits for is held. The rule covers catalogue creates only.

Preparation decides whether a create would be refused, since the executor doesn't look: `review/catalogue-reads.service.ts` reads the list that would hold a duplicate and each record an earlier run made, and `review/catalogue-material.ts` checks the text, options and values.

## Effects plan 5: changes to an existing Part

A `/5` plan's `existingPartChanges` holds what its lots change on Parts InvenTree already has (`effects/existing-part-changes.ts`). There are three kinds, all admitted as `existing_part_change`:

- `parameter_change` gives a parameter that has a value a new one. It expects the row and the exact value the operator was shown.
- `add_manufacturer_part` and `add_supplier_part` expect the Part to have none of that company. A manufacturer may be a draft, and a supplier part may name a manufacturer part the same run adds.

Each change is planned once, however many lots ask for it, and needs a stock line on the Part. They run after the creates and gaps fills, and before stock.

**The re-read.** Just before each write the executor checks what the change expects. Preparation uses the same functions (`effects/parameter-change.ts`, `effects/company-part-target.ts`, `effects/company-part-absence.service.ts`), so the two can't disagree.

| Read                              | Conflict                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------- |
| The Part, before a parameter      | `part_locked`: InvenTree refuses a locked Part's parameters                   |
| The template                      | `parameter_value_refused`: it would refuse the value, or store it differently |
| The Part's parameters             | `existing_value_changed`, or `parameter_missing` once the row is gone         |
| The company, before its part      | `company_role_missing`: it is no longer a manufacturer, or supplier           |
| The Part, before a company part   | `part_not_purchaseable`: InvenTree refuses its company parts                  |
| The Part's parts from the company | `manufacturer_part_present` or `supplier_part_present`, whatever its number   |

A conflict is final and sends nothing; the run goes on. The result's `existing_record` names what InvenTree holds instead, unless that read was over the 64 KiB the journal keeps. A supplier part whose manufacturer part conflicted is never sent either, and says `dependency_conflict`.
A lock doesn't stop company parts, which InvenTree lets a locked Part have. `/5` gaps fills make the lock and template checks too.

A list is read up to 512 KiB, as in preparation (`performListRead`), so a Part that passed there can be read again. It proves something is there from any page, and that nothing is there only when it is complete. InvenTree answers 400, not an empty list, for a deleted Part, a company without the role or a Part that isn't purchaseable. The company and the Part are read first, so the last two are named. Any reply but a 200 stops the run and leaves the step to resume.

**Settling.** A lost parameter reply is known by its row, so it can be verified. A lost or refused company part has no PK and stays unknown (#1244). A refused parameter change is offered the same check as a lost one, which finds the old value until someone enters the approved one in InvenTree (#1417).

InvenTree has no conditional update, so an edit or addition made between the re-read and the write is overwritten, or added beside. The window is one request long.
