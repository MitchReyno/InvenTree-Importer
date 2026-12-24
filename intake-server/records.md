# Record composition

**Purpose** — Trace review values from saved input to the approval tree.

**Include** — Implementation constraints on catalogue drafts, record edits, projection consistency and dependent operations.

**Exclude** — Read [server architecture](ARCHITECTURE.md) for transaction ownership and [operations](operations.md) before restoring a running instance.

## Catalogue drafts

Catalogue drafts (category, parameter template, category-template link and manufacturer) live in
migration `0074_catalogue_drafts.sql`: an identity per draft and immutable versions, each stamped
with the batch revision that wrote it. `capture/catalogue-drafts.service.ts` applies the `catalogue_draft`
capture edit (create, update with per-field bases, retire at a version) and checks the whole set
with contracts' `checkCatalogueDrafts`: parent cycles, units on a checkbox template, twins by
InvenTree's uniqueness key, a manufacturer draft with a supplier company draft's name
(`company_draft_name_taken`, also checked when Batch settings adds a supplier draft) and references
to unknown drafts. A create may carry a `then` record
edit, applied in the same revision, so Review drafts and chooses in one save. A Part's capture spec
names drafts by `{draft_id, kind}`; `validatePartSpec` checks them, the review model blocks such a
Part with `catalogue_draft_unplanned` unless the deployment plans creates (`/5`), and the records read lists each
draft as a new record, offering "create as draft" only while `catalogueDraftsDeployed` (the
`catalogue_create` capability, which only `/5` admits) holds. `review/catalogue-material.ts` checks the drafts a selected lot's Part needs against what InvenTree would refuse
(`catalogue_draft_refused`), and preparation then looks for a record that is already there
(`catalogue_record_exists`; [catalogue creates](src/execution/effects.md#effects-plan-5-catalogue-creates)).
For local runs against the
owned test fake, `INTAKE_TEST_CATALOGUE_CREATION=owned_test` admits it; `config.ts`
`catalogueCreationSwitch` refuses to start with the switch set for any other target.

## Record edits and the records read

A capture edit of kind `record` (`contracts/src/records.ts`) changes one record a batch touches: a company in one role, a parameter template, a Part, its manufacturer or supplier part, or one parameter.
`applyRecordChange`, shared with the browser, finds every Part using the record and rewrites their specs: a company map keeps the role and needs a company observed in it; a template map needs a category mapping per affected category, unless the Part is excluded; a category change maps or drops every parameter.
`applyRecordEdit` in `capture/capture.service.ts` applies the result in the edit's single transaction at `expected_revision`, writing each rewritten spec as a new operator `choice` version re-validated with `validatePartSpec`.
Every record edit, and `confirm_fill`, names what it was made from: `base` (null for none), `base_dropped` for the parameters a category move drops, or `base_parts` for the Parts a company or template map was shown as reaching. One rule (`requireBase` in `contracts/src/records.ts`) refuses an edit without it (`record_base_missing`, 422), and one whose base is no longer what is saved (`record_field_changed`, 409) unless it sets what is saved already.
The base stays optional in the schema so that a command repeated under its key is answered from its retained response, which is read before any of this.
Review keeps the value each draft was made from (`useFieldDraft` in `frontend/src/components/review/records/draft.tsx`), so a draft kept over a reload asks “Keep mine” or “Take the new value” before it can be saved over a value the operator hasn't seen.
It never calls operator review: the new selection changes the Part's material, so reviewed lots read `changed_after_review`.
Only Parts with a `create` spec take record edits; a Part without one is decided through the `part` edit. A Part description is optional and absent when unset, so frozen plans keep their digests; when set it is sent with the Part create and confirmed by `fieldsMatch`.

The processing read (`processing/read.service.ts`) gives each session job its latest session status line (`latest_status`, from the outbox's newest `status` item), present only once one is posted.
Processing's recent activity comes from the batch activity read instead (`agents/tools/activity.service.ts`). A new session's opening instructions ask for status lines in plain words without internal IDs (`STATUS_GUIDANCE` in `agents/session/session-runner.service.ts`); a resumed session keeps its earlier instructions, and retained lines show as written.

`records/` serves `GET /api/v1/batches/:id/records` (`BatchRecords`), projected by `projectRecords` (also in contracts) from capture state, Processing proposals and media groups.
It lists categories, companies by role, Parts (unset ones as "Needs a decision"), manufacturer and supplier parts, templates, parameters, locations (a lot taking a new default location draft is listed under that draft: new, or a decision when its parent is no longer valid, sharing `defaultLocationDraft` with review), stock items (one whose lot has no Part, or no exact quantity, is a decision; an AI lot taking the batch quantity shows its estimate, which needs accepting) and tags, with counts per type and the Parts and lots using each.
A field shows the step of a retained proposal about the Part, or one of its active lots, that it still matches (retained proposals have no reliable order, so any match counts, preferring current proposals: a proposal is current while its job is not superseded and its own `currentness` is not stale); otherwise it reads as the operator's.
A matched parameter value's origin also carries the proposal's `alternatives` (each value with its source kind and confidence, without its sources) and `chosen_because`, a new Part record carries `reuse` (the first existing Part a proposal chose not to reuse, with why) and `category_reason` (the reason and considered alternative of a proposal that chose the category the Part has now), and `required_missing`: the category templates a proposal about the Part's own category reported as unfilled, less any the Part now has.
When Research gives one template more than once, `parameterReadings` (`contracts/src/records-proposed.ts`) offers one value: the first reading the Part can take, else the first that gives a category mapping, else the first. The other readings are its alternatives, and lot fields hold the template as one field that conflicts when they differ. When the Part can take none of them, each different value is listed as not supported or offered as a draft.
A Part's `bench-intake-proposal/5` catalogue is read without changing any spec: a proposed-new manufacturer or supplier on a Part being created with no company in that role becomes a company record needing a decision, with a likely observed match by name, initials or containment, and every other value `assessCatalogue` finds unsupported is listed on the Part as not supported yet, with why and the agent's reason.
The catalogue comes from a current proposal before a stale or superseded one. `assessCatalogue` lives in contracts; `processing/catalogue.ts` re-exports it and builds on it in `applicableCatalogueSpec`, the Part spec an operator could accept from the applicable values (not yet called outside tests).
Session runners publish catalogues; the synthetic Research session publishes a proposed-new category. The read writes nothing; Processing that cannot be read leaves origins as the operator's.
A record the target already holds names it (`mapped`), and a matched field carries the proposal value's source kind, confidence and stated reason when the step gave them.
`records/existing.ts` serves `GET /api/v1/batches/:id/records/existing` and read-only `POST /api/v1/batches/:id/records/existing/lookup` (`RecordExistingValues`): both read mapped records' current name, description and units or path through the protected target transport on request (at most fifty per request, four at a time, within 15 s, bodies bounded at 64 KiB), store nothing, and report a missing record as not found and any other failure as unavailable.
The targeted `POST` accepts `{ revision, keys }` (1–50 unique keys up to 256 characters), validates the revision against the authorized projection (refusing a mismatch with 409 before target traffic), resolves only mapped keys in requested order (dropping absent or unmapped keys), and enforces the target-context fence before and after reads; the legacy `GET` remains supported with its fifty-record truncation bound.
An excluded lot (`lot_exclusion`, migration `0024`) adds no records and is blocked from review and preparation with `lot_excluded`.
Questions keep `asked_at` (migration `0023`) and read oldest first.

The records read takes Capture, Processing, Match, fill confirmations and media in one repeatable-read snapshot (`records/reader.service.ts`), so an edit committing during the read can't pair one Part's Match decision with another's record; a Processing or Match read that fails as unreadable rolls back to its own savepoint and leaves the rest.
The read also takes whether the deployment can apply Part images and gaps fills (`stageEffectsDeployed` in `review/authority.service.ts`: its capability is `owned-fake-effects/3`); without it a confirmed one reads `confirmed_unavailable` ("Confirmed; this deployment can't apply it yet") rather than `ready`, since preparation would refuse it.
As a backstop the projection shows a Match target, its fills and its proposed locations only when the decision's Part is the one Capture maps the record or lot to.
For a `/7` batch the records read also takes the batch's Match read, each lot's confirmed Part image (`media/image-selections/image-selections.service.ts`) and the Parts and lots with a PDF selected as their Part attachment.
Current `/7` typed outputs propose values (`proposed_values`, `contracts/src/records-proposed.ts`): Research's `research/1` name, category, description, parameters and MPN with its company, else the lot's merged identity MPN as Match merged it, with the observed manufacturer its maker names.
Each carries its step, proposal and source, and the capture change that confirms it: a record edit on a Part with a spec, or, for an agent-made lot with no Part yet, a proposed Part record (`part:proposed:<lot>`) whose Confirm all is the `start_part` edit, which creates the Part subject with its first spec and links the lot in one revision.
A value that differs from one the operator set is a `suggestion` and Confirm all leaves it out; a stale proposal or a retained `/6` one proposes nothing and only attributes, as before.
Research's values are attributed and assessed through the catalogue shape, so `assessCatalogue` lists the ones the executor can't apply as not supported yet, each with its `nearest` supported choice.
A lot's `/7` estimate names the `examine-facts/1` that gave it and is withdrawn once that record is stale; one the record could not determine shows as not determined; an edited lot's identified label (`label_suggestion` on the Match read) is a suggestion on its stock item.
A stock item also lists the lot's effective stock details (`contracts/src/records-stock.ts`), each credited to Examine while the lot's own value still matches Examine's current `examine-facts/1`, and with its condition the stock status it is added with.
Until a deployment adds stock with its details the stock item carries `stock_details_unapplied`; the reader passes no `stockDetails` yet, since no capability applies them before `/5`.
Examine's date code, packaging and seal, condition (mapped to the nearest of five by a keyword table, with the original text), NOS and NSN tags and, while its estimate stands, the approximate mark are proposed, as are the lot's or batch's context tags (step `context`, no proposal) and one stock note from the lot's and batch's notes, Research's stock notes and Examine's markings, rendered as the CLI does.
Each confirms as a lot edit's `stock`, a tag as `add_tags`; a value the operator has decided differently is a suggestion, as is every tag once the lot's own tags are decided, and the approximate mark's Confirm and the stock item's Confirm all, offered only while a stock detail is proposed, also accept the quantity estimate.

A `/7` lot's values are used by their outcome under the current agent settings (`lotOutcomes` in `contracts/src/value-outcome.ts`, records rules in `contracts/src/records-outcomes.ts`). An accepted estimate, packaging, date code or condition fills its field with its level and is no longer proposed. A provisional one fills it marked unconfirmed (`used`, with its `reasons`) and keeps its Confirm. A held one fills nothing. Each asked field has a line in the record's `asked`. The lot's decision is `field_unanswered` while a value is held, then `value_unconfirmed` while a field that asks holds a provisional value, then `quantity_required` when it has no quantity. Preparation reads the same outcomes (`lotAgentOutcomes`, taking the settings row's share lock when it locks), plans an accepted estimate as the lot's quantity, raises the same two issues, and binds the values the lot uses in its review facts (`stageInputs.agent`), so a newer output or a settings change that alters them needs the lot reviewed again.
An existing Part a lot adds stock to or fills carries the decision (`match_target`) and what one approval can add (`fills`, from every lot deciding for that Part: an image for an image-less Part and a datasheet once each, and each fill lot's own key parameters Match found missing, with that lot's Research), and Research's other values for it read "Changing fields of an existing Part is not supported yet".
A parameter fill names its lot, Part and template, Research's value when it proposed one (with its level and sources summary, as a proposed value carries them), and the operator's confirmed value: the capture edit `confirm_fill` (migration `0054`, append-only `capture_fill_confirmation`, latest row per lot, Part and template, a null value clearing it) is refused unless the lot's Match decision is fill what's missing for that Part and Match listed the template missing (`fillTargetOf` in `processing/match/read.service.ts`).
A value confirmed from a proposal must come from the lot's own current Research: a `research/1` published for that lot under its Match outcome, identity revision and Capture binding now, not stale by the currentness rule Review uses, giving that value (`proposalBacksFill` in `records/fills.service.ts`), else `fill_source_mismatch`.
Reads re-check it, so a confirmation whose proposal went stale since no longer counts as confirmed or plans a fill until the operator confirms a value again.
`records/fills.service.ts` serves preparation `confirmedFills`, each fill lot's confirmed parameters and its confirmed datasheet by the `datasheetVersions` rule Review uses.
A `/7` batch's records carry `pipeline: 'match'`, and a lot adding stock to an existing Part is proposed each location of that Part's stock (`location:proposed:<pk>`, from the candidate's `stock_locations`, read from the first page of its stock by Match) with its reason and the Part whose stock it is.
The Match read exposes a lot's outcome and candidates only while Capture binds the lot as Match last saw it, and its target only while that outcome is pinned to the lot's identity revision and key digest with no search pending, so a rebound lot offers neither fills nor a location until its new search settles.
Confirming a proposed location is the capture edit `confirm_location` (lot, Part, location), refused with `location_proposal_stale` unless the lot's decision in force still targets that Part and proposes that location (`locationProposalOf` in `processing/match/read.service.ts`).
The capture observation command takes the proposal's `target_context_id` and refuses (`target_context_changed`) when the current context is another, before and after its read.

`review/preparation/preparation-tree.ts` serves `GET /api/v1/preparations/:id/tree` (`PreparationTree`): each record a retained preparation creates or uses (categories, companies, Parts, manufacturer and supplier parts, parameters, locations, stock items and attachments), once each, with a parent (its category, Part or stock item) and, for a stock item, its location, so the By type and Tree views read one list.
It is computed when read from the stored plan and preview, for every plan version (`bench-stock-plan/1`, `bench-media-plan/1`, `bench-effects-plan/1`, `/2` and `/3`; another version gives `nodes: null`), and writes nothing, so the replayed preparation bytes are untouched.
Catalogue names come from the batch's retained observations, since the plan keeps only keys; a missing one reads as its primary key. A `/5` plan's new categories, templates, category links and manufacturers are nodes too (`preparation/catalogue-tree.ts`), and one an earlier run made reads as existing.
A location or company made by an earlier run is listed once, by its pk. A plan never rewrites an existing record's own fields; an existing Part that gains a file reads as `update` with a `changes` list (field, before and after).
A `/3` plan's Part image and datasheet fill are attachment nodes naming their evidence, and a parameter fill is a parameter node with its template and value (`update` when it fills an existing empty row), each under the Part it writes to, which they mark as updated.
`complete` says whether the nodes show every write the plan makes (each effect, stock line and stock attachment, by `accountsForPlan`); Changes approves only a preparation whose tree is complete.
Lots of the batch the preparation does not hold, and not yet approved, follow as `not_ticked` stock nodes under their Part where the tree has it, each with the operator review's reason (excluded with its reason, the first blocking issue, changed since review, needs review, else not ticked).

A run's supported effect carries `rejected: true` when its latest create got a validation error (400) and no record is attributed to it (`execution/effects/effects-state.service.ts`); other client errors, such as 401, 403 or 429, say nothing about the value and are not marked. A refused `/5` catalogue create also names the fields InvenTree objected to (`refused_fields`).
Certainty is unchanged (still unknown), so recovery and the run's state are as before: the round stays `recovery_required` and holds its source, and the flag only lets Added say what InvenTree refused.
Settling a refused create so a corrected value can be sent is future executor work.

An effect never sent carries `target_deleted: true` once InvenTree has told the run that a record it needs is deleted (its Part or stock item, a supplier's manufacturer Part, a stock line's location or a new location's parent), and a Part output then carries `deleted: true` and isn't `usable`.
Neither offers a resume. [Effects on a deleted record](src/execution/effects.md#effects-on-a-deleted-record) gives the rule.
