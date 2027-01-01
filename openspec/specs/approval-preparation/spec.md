# approval-preparation Specification

## Purpose

Turn reviewed capture records into a frozen, read-only preparation for exactly the selected lots, and approve that exact plan in one atomic commit. Preparation never mutates inventory, approval never widens scope, and an original contribution is never approved again while an earlier run's claim on it is live.

## Requirements

### Requirement: Preparation selected lot scope

Review, preparation and approval SHALL take an explicit list of 1 to 10 unique lot IDs from one batch, with the expected batch revision. Duplicate, foreign or over-limit scope SHALL be refused before any target read or partial plan, and a retired lot in the scope SHALL block with `lot_retired`.

#### Scenario: Malformed scope

- **GIVEN** a batch with lots A and B
- **WHEN** a preparation names A twice, a lot from another batch, or more than ten lots
- **THEN** it is refused before any read, and no preparation is retained.

### Requirement: Preparation review binding

Marking lots reviewed SHALL record, for the whole named scope or none of it, one immutable review per subject that binds its exact effective facts: lot and shared Part values, inherited defaults, relevant human notes and selected media. A review SHALL be current only while those facts are byte-identical, so a shared Part edit stales every dependent lot while a lot edit stales only that lot.

#### Scenario: Lot-only edit

- **GIVEN** reviewed lots A and B sharing one Part
- **WHEN** only B's quantity changes
- **THEN** A's review and preparation stay current, and B needs review again.

#### Scenario: Shared Part edit

- **GIVEN** reviewed lots A and B sharing one Part
- **WHEN** the Part changes
- **THEN** both reviews are stale and A's existing preparation can no longer be approved.

### Requirement: Preparation warning and blocking-issue gate

Blocking issues SHALL prevent review, preparation and approval and SHALL NOT be dismissible. Warnings (`no_supporting_evidence`, `possible_duplicate_part`) SHALL also block until dismissed with a reason, and a dismissal SHALL apply only while the subject's fact digest is unchanged.

#### Scenario: Dismissal survives restart, not an edit

- **GIVEN** a lot with no supporting evidence
- **WHEN** the warning is dismissed with a reason, the server restarts, and the lot is then edited
- **THEN** the dismissal still applies after restart, and after the edit the warning blocks review again.

#### Scenario: Dismissal refusals

- **GIVEN** a lot with a `no_supporting_evidence` warning
- **WHEN** review is requested before dismissal, or a dismissal names an old fact digest or a blocking code such as `quantity_required`
- **THEN** they are refused with `warning_unresolved`, `stale_issue` and `issue_not_dismissible` respectively.

#### Scenario: Older preparation after the gate

- **GIVEN** an unapproved preparation made before the warning gate for a lot with no supporting evidence
- **WHEN** it is approved
- **THEN** approval is refused until the warning is resolved.

### Requirement: Preparation read-only target reads

Preparation SHALL make only bounded target reads, retaining a committed intent before and a result after each one, and MUST NOT send any inventory mutation. An unavailable, incomplete or invalid read SHALL block the preparation and SHALL never count as absence.

#### Scenario: Target unavailable

- **GIVEN** reviewed lot A and a target that fails reads
- **WHEN** A is prepared
- **THEN** the result is `blocked` with read-unavailable issues, the read intents and results are retained, and no executable plan exists.

#### Scenario: Read bounds

- **GIVEN** a preparation needing several Part and location reads
- **WHEN** it reads the target
- **THEN** at most three reads run at once, all within a 30-second overall budget, outside the dependency locks.

#### Scenario: Facts change during reads

- **GIVEN** a preparation whose target reads are in progress
- **WHEN** the lot's facts change before publication
- **THEN** the second locked dependency check blocks publication.

### Requirement: Preparation selected dependency closure

A preparation SHALL contain only the selected lots' effects and their prerequisites, with a shared Part prerequisite once, and MUST NOT pull in another lot's stock, attachments or records. Unselected lots SHALL be reported as remaining and SHALL be unaffected.

#### Scenario: Approve A only

- **GIVEN** lots A and B sharing a Part that must be created
- **WHEN** only A is prepared and approved
- **THEN** the plan holds one Part create and A's stock and attachment, B's stock and media are absent, and B is listed as remaining.

### Requirement: Preparation frozen plan

A successful preparation SHALL be immutable, holding server-encoded canonical plan bytes with their SHA-256 digest, the review fingerprint, target revision, capability and a sealed effects preview that includes labels and remaining lots. Every later read or approval SHALL verify that sealed outcome, and a missing or corrupt preview, index or read receipt SHALL refuse approval.

#### Scenario: Corrupt sealed outcome

- **GIVEN** a retained preparation whose preview labels or excluded scope were altered
- **WHEN** it is read or approved
- **THEN** the read or approval is refused before display or reservation.

### Requirement: Exact approval command

Approval SHALL accept only the preparation ID, expected plan SHA-256, review fingerprint, selected lot IDs and target revision, take the actor from the server, and refuse any mismatch with `approval_binding_mismatch`. After rechecking reviews, issues, source history and target, and requiring the re-derived plan to equal the retained bytes, it SHALL commit approval, run, operations, command, outbox and event together, meaning only that approval was accepted.

#### Scenario: Stale preparation

- **GIVEN** a preparation for lot A
- **WHEN** A's facts change and the old preparation is approved
- **THEN** approval is refused with `stale_preparation` and no approval or run exists.

#### Scenario: Replay after a later edit

- **GIVEN** an accepted approval
- **WHEN** the same approval request is replayed after the draft changed or fake stock was deleted
- **THEN** the original approval and run are returned, and no new run is allocated.

#### Scenario: Lost commit acknowledgement

- **GIVEN** an approval whose database COMMIT acknowledgement is lost
- **WHEN** the client repeats the request
- **THEN** the original approval and run are recalled, and no replacement authority is created.

#### Scenario: Body tries to widen authority

- **GIVEN** a preparation
- **WHEN** an approval body adds an effect list, actor, filename or target URL
- **THEN** the request is refused by schema validation.

### Requirement: Preparation cumulative contribution history

Review, preparation and approval SHALL be blocked with `source_history_unsettled` while an earlier run holds the source or is queued or recovery-required, and with `original_contribution_already_approved` for a lot whose original contribution an earlier run claims. Each accepted approval SHALL be a new numbered round, and earlier rounds SHALL remain unchanged. An issue SHALL name an earlier run only when the operator may read it, and SHALL still block when it can't.

#### Scenario: Later round

- **GIVEN** round 1 approved lot A and settled
- **WHEN** lot B is prepared and approved
- **THEN** round 2 contains only B, reuses A's confirmed Part output, and round 1 is unchanged.

#### Scenario: Deleted stock is not replenished

- **GIVEN** A's confirmed stock was later deleted from the target
- **WHEN** A is selected for a new preparation
- **THEN** it is blocked with `original_contribution_already_approved` and no stock create is planned.

#### Scenario: Unknown earlier result

- **GIVEN** round 1 left A's stock create unknown
- **WHEN** B is prepared
- **THEN** it is blocked by the unsettled earlier run, which is named when the operator may read it; otherwise the blocker names no run.

### Requirement: Removed evidence blocks approval

Preparation SHALL skip removed evidence. Approval SHALL refuse a preparation that cites or attaches a removed version with `approval_evidence_removed` (409), and SHALL NOT pin it.

#### Scenario: Preparation made before a delete

- **GIVEN** a preparation that attaches a photo, which is then removed
- **WHEN** the operator approves that preparation
- **THEN** approval is refused with `approval_evidence_removed`, nothing is pinned, and the preparation shows as stale

### Requirement: Removed evidence doesn't support a lot

The review and preparation gates SHALL NOT count a removed item as a lot's supporting evidence. A lot left with no present evidence SHALL raise the existing `no_supporting_evidence` warning.

#### Scenario: Sole evidence removed

- **GIVEN** a lot whose only evidence is one photo
- **WHEN** the photo is removed
- **THEN** the lot shows `no_supporting_evidence`, which the operator resolves by adding evidence, excluding the lot or accepting the warning

### Requirement: Match findings block approval

Preparation SHALL be blocked for a selected `/7` lot with an open match question, a pending interactive search, a pending amendment, or an unresolved finding from Match's validation before approval. Validation SHALL run only on a settled Match outcome, record its own result, and SHALL NOT supersede a match question.

#### Scenario: Open question at preparation

- **GIVEN** a selected `/7` lot with an open match question, or with an interactive search still pending
- **WHEN** preparation runs
- **THEN** it is blocked for that lot, runs no validation search for it, and the question stays open.

#### Scenario: Unresolved finding

- **GIVEN** a lot whose validation found a Part created since its decision
- **WHEN** preparation runs
- **THEN** it is blocked for that lot with the finding named.

### Requirement: Contribution-history issues follow run access

Every preparation issue about an earlier approval, from pass 3 or the contribution history check, SHALL include the earlier run's id only when the operator may read that run, and SHALL otherwise carry no run id, while still blocking the lot.

#### Scenario: Another actor's approval

- **GIVEN** a lot whose original contribution another actor approved
- **WHEN** preparation runs
- **THEN** the lot is blocked, and no part of the response names the earlier run.

### Requirement: Existing-Part targets need their photos

Preparation SHALL be blocked for a selected `/7` lot decided as add stock, or add stock and fill what's missing, that has no confirmed stock image. It SHALL also need a confirmed Part image when the target Part has none, and SHALL NOT need one when the Part has an image.

#### Scenario: Missing stock photo

- **GIVEN** a lot decided as add stock to RES-0144, which has an image, with no confirmed stock image
- **WHEN** preparation runs
- **THEN** it is blocked for that lot, naming the missing stock photo, and doesn't ask for a Part image.

#### Scenario: Missing Part photo

- **GIVEN** a lot decided as add stock to RES-0144, which has no image, with a confirmed stock image and no confirmed Part image
- **WHEN** preparation runs
- **THEN** it is blocked for that lot, naming the missing Part photo.

### Requirement: Confirmed images and gap fills become effects

For `/7` lots, preparation SHALL include a confirmed Part image as the image of the created Part, or of an existing target Part that has none, every confirmed stock image of the lot, each as its own stock attachment, and, for a lot decided as fill what's missing, update effects for only the existing Part's missing fields.

#### Scenario: Retained `/6` lot on the third effects version

- **GIVEN** a migrated development database, which holds no `/6` batch and no deployment before `/5`
- **WHEN** preparation runs for any lot
- **THEN** it prepares the lot under the rules above, because no lot on an earlier input or an earlier effects version remains.

#### Scenario: Fill what's missing

- **GIVEN** a lot decided as fill what's missing for MCU-0012, whose datasheet was missing, with a confirmed Research datasheet
- **WHEN** preparation runs
- **THEN** the plan adds the datasheet to MCU-0012 and stock for the lot, and changes no other field of MCU-0012.

#### Scenario: Add stock to a Part without an image

- **GIVEN** a lot decided as add stock to RES-0144, which has no image, with a confirmed Part image and stock image
- **WHEN** preparation runs
- **THEN** the plan sets RES-0144's image, adds the stock with its image attached, and changes nothing else on RES-0144.

### Requirement: One Part image per Part

Preparation SHALL plan at most one Part image effect per target Part. When selected lots targeting the same Part confirm different Part images, preparation SHALL be blocked until the operator chooses one; each lot's stock images SHALL stay its own.

#### Scenario: Two lots, one Part

- **GIVEN** lots A and B decided as add stock to RES-0144, which has no image, each with a different confirmed Part image
- **WHEN** preparation runs
- **THEN** it is blocked asking which image RES-0144 gets, and after the choice the plan sets that image once and attaches each lot's stock images to its own stock.

### Requirement: One fill per Part field

Preparation SHALL plan at most one gaps fill per target Part and field. Identical confirmed values from several lots SHALL be coalesced into one fill; different values SHALL block preparation until the operator chooses one.

#### Scenario: Someone fills a confirmed parameter before preparation

- **GIVEN** the operator confirmed a parameter fill for an existing Part
- **WHEN** preparation reads the target and the parameter is already populated
- **THEN** preparation blocks until the operator clears the stale confirmation in Records. The existing target value is preserved.

#### Scenario: Two lots fill one datasheet

- **GIVEN** lots A and B decided as fill what's missing for MCU-0012, each with a different confirmed datasheet
- **WHEN** preparation runs
- **THEN** it is blocked asking which datasheet MCU-0012 gets, and when both confirmed the same one, the plan fills it once.

### Requirement: Datasheet fills are attachments

A datasheet fill SHALL attach a retained batch PDF with the comment "Datasheet", binding its digest and destination at preparation and preserving the Part's link. Match, preparation and execution SHALL recognize datasheets only by an attachment comment starting with "Datasheet", ignoring case and leading space. The executor SHALL reread attachments immediately before sending. A URL-only proposal SHALL block until the Part's attachment is chosen, as a file or as none.

#### Scenario: Datasheet proposed as a URL only

- **GIVEN** a confirmed Research datasheet that is only a URL, with no retained PDF in the batch
- **WHEN** preparation runs
- **THEN** the fill is blocked, asking the operator to add the datasheet file in Capture or to choose no attachment for the Part.

#### Scenario: Importer-style datasheet comment

- **GIVEN** MCU-0012 with an attachment commented "Datasheet (full document)" and a lot decided as fill what's missing for it
- **WHEN** Match checks its gaps and preparation runs
- **THEN** the datasheet counts as present, and no datasheet fill is planned.

#### Scenario: Product page in the link

- **GIVEN** MCU-0012 with a product page in its `link` and no "Datasheet" attachment
- **WHEN** a confirmed datasheet fill runs
- **THEN** it adds the datasheet attachment and leaves the link unchanged.

### Requirement: Parameter fills create or update

A gaps fill for a key parameter SHALL create the value when the Part has no row for its template, expecting no row, and SHALL update the row when one exists with an empty value, expecting it empty. Both SHALL be gaps fill effects, admitted by every supported capability, and each SHALL re-read its precondition just before the send.

#### Scenario: Value row appears before the send

- **GIVEN** a planned create of MCU-0012's missing tolerance parameter
- **WHEN** someone adds that parameter before the effect runs
- **THEN** the executor's re-read finds the row, refuses the effect as a conflict and records it, and creates nothing.

### Requirement: Stock image limits

A `/7` lot SHALL have at most 8 stock attachments per stock operation, and a preparation SHALL stay within the existing 64-version evidence cap, counting each derived crop and its original. A lot or preparation over either limit SHALL be blocked, naming it.

#### Scenario: Ninth stock image

- **GIVEN** a lot with nine confirmed stock images
- **WHEN** preparation runs
- **THEN** it is blocked for that lot, naming the 8-image limit.

### Requirement: Existing-Part writes expect an empty field

Each gaps fill SHALL carry the value it expects to be missing, and an existing Part's image effect SHALL expect the Part to have no image. The executor SHALL re-read the field or image just before the write and refuse the effect as a conflict when it is no longer empty. InvenTree has no conditional update, so a competing write between that re-read and the write MAY still be overwritten; the effect SHALL state this window.

#### Scenario: Field filled after preparation

- **GIVEN** a prepared plan that fills MCU-0012's missing datasheet
- **WHEN** someone adds a datasheet to MCU-0012 before the effect runs
- **THEN** the executor re-reads the Part's attachments just before the send, finds the "Datasheet" attachment, refuses the effect as a conflict and records it, and adds nothing.

#### Scenario: Image added after preparation

- **GIVEN** a prepared plan that sets RES-0144's image because it had none
- **WHEN** someone adds an image to RES-0144 before the effect runs
- **THEN** the executor re-reads the Part just before the upload, refuses the effect as a conflict and records it, and doesn't replace the image.

### Requirement: Absence needs a complete list

A read SHALL show a row or a field absent only when its list is proved complete: exactly one response, with a stable total, holding as many rows as that total, each row once, and, for a Part's attachments or parameters, each row that Part's. Any other list SHALL leave absence unknown, and nothing SHALL be written or planned from it. Match's searches, pass 3 and the executor's re-read before an expected-empty write SHALL use this one rule.

#### Scenario: A repeated row hides the field

- **GIVEN** a datasheet fill for RES-0144, which has a datasheet
- **WHEN** the executor's re-read returns a count of 2 and the same unrelated attachment twice
- **THEN** the datasheet's absence is unknown, and no request is sent.

#### Scenario: More rows than one response holds

- **GIVEN** a Match search whose key matches more rows than one response holds
- **WHEN** the search runs
- **THEN** it is unavailable, never a clear verdict.

### Requirement: Blocked preparation issue details

Preparation SHALL group more than 100 issues by lot and reason and let the operator read every individual issue on demand. Retrying the same command SHALL return the original summary and details under the same actor and target scope.

#### Scenario: A blocked preparation has more than 100 issues

- **WHEN** 110 issues block one preparation
- **THEN** the operator sees counts by lot and reason, can open every message, and an exact retry returns the same groups and messages.

### Requirement: Attachments within the server's upload limit

Preparation SHALL block any stock attachment, Part attachment, Part image, datasheet or new supplier's logo larger than 10 MiB with `attachment_exceeds_server_limit` naming the file, because InvenTree refuses larger uploads.

#### Scenario: Photo over the limit

- **GIVEN** a lot with a confirmed 12 MiB stock photo
- **WHEN** the lot is prepared
- **THEN** preparation is blocked with `attachment_exceeds_server_limit` naming the photo, and nothing is planned for the lot.

### Requirement: Doubtful values block approval

For a `/7` lot, preparation and approval SHALL raise a blocking issue for each field that asks whose value is provisional on the lot's selected records, naming the fields, and for each asked field whose value is held. An accepted quantity SHALL need nothing more from the operator, and a lot with no accepted or operator quantity SHALL still be blocked.

#### Scenario: An unconfirmed condition

- **GIVEN** a `/7` lot whose condition is "new, unused" at Medium, and condition is not important
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked until the operator confirms or replaces the condition

#### Scenario: A question that holds approval

- **GIVEN** a `/7` lot whose quantity is asked and held, since it is important
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked until the question is answered

#### Scenario: An accepted estimate

- **GIVEN** a `/7` lot whose quantity is 100 at High from the label photo
- **WHEN** the operator prepares the lot
- **THEN** no issue asks the operator to accept or replace the quantity

#### Scenario: No quantity at all

- **GIVEN** a `/7` lot whose quantity Examine could not determine, while quantity is not important
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked until the lot has a quantity

#### Scenario: An earlier pipeline

- **GIVEN** a lot whose quantity is an agent's provisional estimate, while quantity is not important
- **WHEN** the operator prepares the lot
- **THEN** preparation requires the operator to confirm or replace it

### Requirement: Other provisional values wait for confirmation

For a `/7` lot, a provisional value in a field that does not ask, such as a Research Part value, SHALL NOT block preparation or approval, and SHALL be planned only once the operator confirms it.

#### Scenario: A doubtful Research parameter

- **GIVEN** a `/7` lot whose agent-made Part is already started, and a later Research output with the parameter "Package SOD-123" at Medium, which the operator thinks is wrong
- **WHEN** the operator prepares and approves the lot without confirming it
- **THEN** approval is not blocked by it, and the Part is planned without that parameter

#### Scenario: A Research MPN does not block

- **GIVEN** a `/7` lot whose agent-made Part is started with no MPN, and a later Research output giving MPN 1N4148W-7-F by Diodes Inc. at High, which Match has not searched
- **WHEN** the operator prepares and approves the lot without confirming it
- **THEN** approval is not blocked by it, and the Part is planned with no MPN

### Requirement: Accepted values reach the plan

Preparation SHALL plan each accepted agent value of a `/7` lot's selected records, with its stage and output as its source, beside the operator's values. Approval SHALL work the plan out again under its lock and refuse a preparation whose plan has changed, including after a newer output, an answer or a changed setting.

#### Scenario: A setting changed after preparation

- **GIVEN** a prepared `/7` lot with a High condition and no sources, while condition is not important
- **WHEN** the operator marks condition as important and then approves
- **THEN** approval is refused, and preparing again blocks on the condition as unconfirmed

### Requirement: Accepted stock details follow the operator's path

Accepted stock details, everything on a stock item but its quantity, SHALL be prepared by the same path and capability checks as the operator's confirmed stock details, so they are planned, left out with a notice, or block preparation exactly when the operator's would.

#### Scenario: Accepted values are imported

- **GIVEN** a build that applies stock details, and a `/7` lot whose date code 2318 is High from the label photo
- **WHEN** the operator prepares and approves it without confirming the date code
- **THEN** the plan writes the date code 2318, attributed to Examine's facts record

#### Scenario: Stock details not applied yet

- **GIVEN** a build that does not apply stock details, and a `/7` lot whose quantity of 500 and date code 2318 are High from the label photo
- **WHEN** the operator prepares the lot
- **THEN** the plan adds 500 attributed to Examine's facts record, has no date code, and Review says stock details are not applied yet

#### Scenario: A deployment that cannot apply stock details

- **GIVEN** a build that checks each deployment's capability, and a `/7` lot whose date code 2318 is accepted, for a deployment that cannot apply stock details
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked as it is for an operator's confirmed date code

### Requirement: A changed agent value voids the lot's review

A lot's review, and its Part's, SHALL bind to the accepted and provisional agent values the lot uses, and to whether each is accepted or provisional, but not to which output gave them. A newer output that changes one SHALL void the review, as a capture edit does, and one that keeps them SHALL NOT.

#### Scenario: A newer date code after review

- **GIVEN** a `/7` lot marked reviewed while its date code 2318 was accepted
- **WHEN** Examine publishes facts giving date code 2320 at High, and the operator prepares the lot
- **THEN** the lot is no longer reviewed, and preparation does not use the earlier review

#### Scenario: A republish with the same date code

- **GIVEN** a `/7` lot marked reviewed while its date code 2318 was accepted
- **WHEN** Examine publishes facts again giving date code 2318 at High
- **THEN** the lot stays reviewed

### Requirement: Approval checks the approver's access

In sign-in mode, a new approval SHALL require a check of the signed-in operator's InvenTree permissions made for that request, completed before anything is recorded. Otherwise it SHALL be refused with `access_denied` or `access_unverified`, and no approval, run or command SHALL be created. The approval SHALL record the operator the server signed in, never one named by the request.

#### Scenario: Permission removed after preparation

- **GIVEN** a prepared lot, and an operator whose InvenTree `stock` `add` permission was then removed
- **WHEN** they approve it
- **THEN** approval is refused with `access_denied`, and no approval or run exists.

#### Scenario: InvenTree can't be reached

- **GIVEN** a session whose last check was granted one minute ago, and an InvenTree that doesn't answer
- **WHEN** the operator approves a prepared lot
- **THEN** approval is refused with `access_unverified`, the preparation is kept, and the same request can succeed once InvenTree answers.

#### Scenario: Signing in again doesn't approve

- **GIVEN** an approval refused because the session had ended
- **WHEN** the operator signs in again
- **THEN** nothing is approved until they send the approval again.

### Requirement: Repeated approvals need ordinary access only

In sign-in mode, repeating an approval that was already accepted SHALL need the same access as any other request, without a check made for that request, and SHALL return the original result.

#### Scenario: Accepted approval repeated during an outage

- **GIVEN** an accepted approval whose response was lost, a check granted one minute ago and an InvenTree that has stopped
- **WHEN** the same preparation is approved again, with the same or a new idempotency key
- **THEN** the original approval and run are returned.

### Requirement: Stock details in the plan

On a deployment whose capability admits stock details, preparation SHALL seal each lot's confirmed stock details into its stock line:

- batch;
- packaging, rendered as kind and seal within 50 characters;
- status from condition: `ok` 10, `unopened` 50, `attention` 50, `damaged` 55, `quarantined` 75;
- notes;
- unit price and currency;
- tags.

The confirmed values SHALL be bound into the lot's review facts, so changing one needs the lot reviewed again.

#### Scenario: Sealed new old stock

- **GIVEN** a lot with confirmed tags `NOS`, batch `8231`, packaging `Tube` sealed and condition `unopened`
- **WHEN** it is prepared
- **THEN** its stock line carries batch `8231`, packaging `Tube, sealed`, status 50 and tags `NOS`.

#### Scenario: Approximate quantity

- **GIVEN** a lot whose quantity is marked approximate, with the notes `Bent leads`
- **WHEN** it is prepared
- **THEN** its stock line's notes are `Quantity is approximate.`, a blank line and `Bent leads`.

#### Scenario: Edit after review

- **GIVEN** a reviewed lot
- **WHEN** its batch is changed
- **THEN** the lot needs review again before it can be prepared.

### Requirement: Undecided stock details and too many tags

A detail left undecided SHALL NOT block preparation: the plan writes nothing for it, and the preview SHALL show it as not set. A lot whose own and default tags together exceed 32 SHALL be blocked with `stock_tags_limit`, naming the lot and the tags over the limit.

#### Scenario: Too many tags once merged

- **GIVEN** a lot with 30 tags of its own and three other default tags
- **WHEN** it is prepared
- **THEN** preparation is blocked with `stock_tags_limit`, naming the lot and the one tag over the limit.

#### Scenario: Undecided batch

- **GIVEN** a merged lot whose batch is undecided
- **WHEN** it is prepared
- **THEN** it is prepared, its stock line carries no batch, and the preview shows the batch as not set.

### Requirement: New old stock needs its packaging

A lot tagged `NOS` without both a packaging kind and a seal state SHALL be blocked from preparation with `nos_packaging_required`.

#### Scenario: New old stock without its seal

- **GIVEN** a lot tagged `NOS` with packaging `Tube` and no seal state
- **WHEN** it is prepared
- **THEN** preparation is blocked with `nos_packaging_required` naming the lot.

### Requirement: Stock text InvenTree would refuse

A lot whose stock batch or packaging InvenTree would refuse as HTML SHALL be blocked from preparation with `stock_text_unsupported`, naming each such detail.

#### Scenario: A comparison typed without a space

- **GIVEN** a lot whose stock batch is `If<Imax`
- **WHEN** it is prepared
- **THEN** preparation is blocked with `stock_text_unsupported`, naming the lot and its stock batch.

### Requirement: Catalogue records created before the Parts that use them

Preparation SHALL plan each confirmed catalogue draft that a selected lot uses, each created before anything that names it: parents before children, categories and templates before their links, and all of them before Parts and manufacturer parts. A draft that InvenTree would refuse as a duplicate of an existing record SHALL be blocked with `catalogue_record_exists`, offering that record. A list that is refused or not read in full SHALL NOT count as absence.

An issue about a draft SHALL name a lot whose new Part is still to be made from it, or whose changes to an existing Part name it. It SHALL name a lot whose Part an earlier round made only when no other selected lot uses the draft. An issue about text InvenTree would refuse SHALL instead name every selected lot that uses the draft.

#### Scenario: Two-level category for a new Part

- **GIVEN** lot A's new Part in draft category "EPROM" under draft "Memory" under existing "Integrated Circuits"
- **WHEN** only lot A is prepared
- **THEN** the plan creates "Memory", then "EPROM", then the Part, each depending on the one before.

#### Scenario: Category already exists

- **GIVEN** a draft "Memory" under "Integrated Circuits", which InvenTree now already has
- **WHEN** preparation reads the target
- **THEN** it is blocked with `catalogue_record_exists` and offers to use the existing category.

#### Scenario: Template name in another case

- **GIVEN** a template draft "Tolerance", and InvenTree already has a template "tolerance"
- **WHEN** preparation reads the target
- **THEN** it is blocked with `catalogue_record_exists`, because InvenTree's template names are unique in any case.

#### Scenario: Manufacturer name held by a supplier

- **GIVEN** a manufacturer draft "Acme", and InvenTree already has a supplier-only company "Acme" with no email
- **WHEN** preparation reads the target
- **THEN** it is blocked with `catalogue_record_exists`, because InvenTree's company names are unique with their email whatever the company's roles.

#### Scenario: Name differs only in case

- **GIVEN** a draft category "memory" under "Integrated Circuits", which InvenTree already has a category "Memory" under
- **WHEN** the lot is prepared
- **THEN** its preview row notes that InvenTree already has "Memory", which differs only in case
- **AND** preparation and approval aren't held back, because InvenTree accepts both.

#### Scenario: Draft list refused

- **GIVEN** a draft category under a category deleted in InvenTree, which answers its list with 400
- **WHEN** the lot is prepared
- **THEN** it is blocked with `inventory_read_unavailable` naming the draft, and nothing is planned.

#### Scenario: Draft made by an earlier round

- **GIVEN** lots A and B both use draft "Memory", and lot A's confirmed run created it
- **WHEN** lot B is prepared
- **THEN** its Part names the created category by its primary key, and no category is planned.

#### Scenario: Earlier round's record deleted in InvenTree

- **GIVEN** lot A's confirmed run created "Memory", and someone then deleted it in InvenTree
- **WHEN** lot B, which also uses that draft, is prepared
- **THEN** it is blocked with `inventory_read_unavailable`, naming the draft
- **AND** had the category only been renamed, lot B would be prepared.

#### Scenario: Draft changed after its record was made

- **GIVEN** lot A's confirmed run created "Memory", and the draft is then renamed "RAM"
- **WHEN** lot B, which also uses that draft, is prepared
- **THEN** it is blocked with `prior_record_spec_changed`, naming the draft.

#### Scenario: Draft shared with a Part already made

- **GIVEN** lot A's confirmed run created its Part and "Memory", and the draft is then renamed "RAM"
- **WHEN** another lot of that Part is prepared with lot B, whose new Part also uses the draft
- **THEN** the issue names lot B.

### Requirement: New supplier InvenTree already has

A new supplier that InvenTree would refuse, because it already has a company of that name with a blank email, SHALL be blocked at preparation with `catalogue_record_exists`, whatever that company's roles. This SHALL hold whether the batch's settings, a new Part or a supplier part for an existing Part names the supplier. The issue SHALL name the company, and SHALL say to mark it as a supplier when it isn't one. When only Parts name the supplier, the issue SHALL name a lot that needs it. The names SHALL be compared as InvenTree stores them. A list that is refused or not read in full SHALL block with `inventory_read_unavailable`.

#### Scenario: Supplier name held by a manufacturer

- **GIVEN** a batch whose settings add the new supplier "Rockby", and InvenTree has a manufacturer-only company "Rockby" with no email
- **WHEN** a lot is prepared
- **THEN** it is blocked with `catalogue_record_exists`, saying to mark "Rockby" as a supplier and use it instead.

#### Scenario: Supplier only a Part names

- **GIVEN** a new supplier that only lot A's new Part names, and InvenTree already has that supplier
- **WHEN** lot A is prepared
- **THEN** the issue names lot A.

#### Scenario: Company of that name with an email

- **GIVEN** a new supplier "Rockby", and InvenTree's only company "Rockby" has an email, or a null one
- **WHEN** a lot is prepared
- **THEN** the supplier is planned, because InvenTree accepts it.

#### Scenario: Supplier an earlier round made

- **GIVEN** a confirmed run created the new supplier "Rockby"
- **WHEN** a later lot that uses it is prepared
- **THEN** it uses that company, and no name is looked for.

#### Scenario: Supplier made while another lot is prepared

- **GIVEN** lots A and B both use the new supplier "Rockby", and lot A is prepared
- **WHEN** lot A is approved and its run creates the supplier after lot B's preparation looked for the name, and before that preparation is stored
- **THEN** lot B's preparation plans the supplier as new and can still be read, and its approval is refused with `stale_preparation`
- **AND** preparing lot B again uses the company the run created.

### Requirement: Catalogue text is planned as InvenTree stores it

A drafted name, unit or choice SHALL be planned as InvenTree stores it, with its spaces trimmed and control characters removed. A draft whose text InvenTree would refuse as HTML, or that cleaning leaves empty or with repeated choices, SHALL block its lots with `catalogue_draft_refused`, naming the draft and the reason.

#### Scenario: Manufacturer name read as HTML

- **GIVEN** a manufacturer draft named `A<b>cme`
- **WHEN** a lot that uses it is reviewed
- **THEN** the lot is blocked with `catalogue_draft_refused`, naming the draft and saying its name would be read as HTML.

### Requirement: Part, location and supplier text is planned as InvenTree stores it

A new Part's name, description, parameter values, MPN and SKU, and the name and description of a new location or supplier, SHALL be planned as InvenTree stores them, with their spaces trimmed and control characters removed. Text that InvenTree would refuse as HTML, or that cleaning leaves empty where InvenTree needs some, and a new Part's name, MPN or SKU longer than the 100 characters InvenTree takes, SHALL block preparation: with `part_text_unsupported` naming the lot and the field for a new Part, and with `batch_record_text_unsupported` naming the record and the field for the batch's new location or supplier. A Part an earlier round made SHALL NOT be blocked by its text, because nothing of it is sent again.

#### Scenario: Invisible character in a name

- **GIVEN** a new Part named "NE555" followed by a no-break space
- **WHEN** its lot is prepared and applied
- **THEN** the plan and the request hold "NE555", so InvenTree's answer matches what was sent.

#### Scenario: Part name read as HTML

- **GIVEN** a new Part named `If<Imax`
- **WHEN** its lot is prepared
- **THEN** it is blocked with `part_text_unsupported`, naming the lot and the Part's name, and nothing is planned.

#### Scenario: MPN longer than InvenTree takes

- **GIVEN** a new Part whose MPN has 101 characters
- **WHEN** its lot is prepared
- **THEN** it is blocked with `part_text_unsupported`, naming the lot, the MPN and the limit, and nothing is planned.

### Requirement: Parameter values their templates would refuse

A new Part's parameter value SHALL block its lots with `catalogue_value_refused`, naming the value and the template, when the template would refuse or replace it: a value outside its choices, a value with no number where it has units, or a word a checkbox doesn't take. A template InvenTree already has SHALL be judged as preparation's own read shows it, and one whose rules that read doesn't give SHALL count as unread. A changed or filled value on an existing Part that holds no number where its template has units SHALL be blocked with `parameter_value_refused`.
A value that holds a number is left to InvenTree, because only InvenTree knows which units it converts.

#### Scenario: Value outside a drafted template's choices

- **GIVEN** a template draft "Grade" with the choices "Commercial" and "Military", and a Part whose Grade is "Mil"
- **WHEN** a lot of that Part is prepared
- **THEN** the lot is blocked with `catalogue_value_refused`, naming the value and the draft.

#### Scenario: Value outside an existing template's choices

- **GIVEN** a new Part whose value for InvenTree's template "Range" is "Military", and "Range" takes only "Commercial" and "Industrial"
- **WHEN** a lot of that Part is prepared
- **THEN** the lot is blocked with `catalogue_value_refused`, naming the value and "Range".

#### Scenario: Value with no number for a template with units

- **GIVEN** a new Part whose "Forward voltage", measured in V, is "typical"
- **WHEN** a lot of that Part is prepared
- **THEN** the lot is blocked with `catalogue_value_refused`, saying the value has no number.

### Requirement: Parameter values checked against InvenTree's lists

A new Part's value SHALL also block its lots with `catalogue_value_refused` when its template takes values from a selection list that has entries in use and the value isn't one of them, in the same case, or when the template takes each value once and another record has it, or another new Part of the same preparation is given it. The issue SHALL name the value, the template and, for a repeated value, the Part that has it. A selection list SHALL replace the template's own choices, and one with no entry in use SHALL take any value.

Repeated values SHALL be compared as InvenTree compares them: text in any case, a value of a template with units as a number, and a checkbox's word with the `True` or `False` InvenTree stored for the other. Existing Parts' values SHALL be compared by InvenTree, which converts units. Those of other records, and of two new Parts, SHALL be compared as numbers only when the unit is written the same way; InvenTree settles the rest when the value is sent. A template that takes each value once among Parts SHALL ignore other records.

A list that is refused or not read in full SHALL block with `inventory_read_unavailable`, saying to prepare again. When there are more values to compare than preparation reads, the issue SHALL instead say what to change, because preparing again would find the same. These reads SHALL be kept with the preparation, and reopening it SHALL refuse it when one it kept is altered or unanswered, or a later one is there without it.

#### Scenario: Value outside a selection list

- **GIVEN** InvenTree's template "Range" takes its values from a list whose only entry in use is "Commercial", and a new Part's value for it is "Industrial"
- **WHEN** a lot of that Part is prepared
- **THEN** the lot is blocked with `catalogue_value_refused`, naming the value and "Range".

#### Scenario: Selection list with nothing in use

- **GIVEN** a template whose selection list has no entry in use
- **WHEN** a new Part with any value for it is prepared
- **THEN** the value is planned, because InvenTree takes it.

#### Scenario: Value another Part has in other units

- **GIVEN** a template in ohms that takes each value once, Part 29 whose value is "1 kΩ", and a new Part whose value is "1000"
- **WHEN** a lot of the new Part is prepared
- **THEN** the lot is blocked with `catalogue_value_refused`, naming Part 29.

#### Scenario: Two rounds given one value

- **GIVEN** lots A and B, whose new Parts have the same value for a template that takes each value once, and a preparation of lot B
- **WHEN** lot A's round is applied, and then lot B's preparation is approved and applied
- **THEN** InvenTree refuses lot B's value, and that step's result says it was refused and names the field.

### Requirement: A new Part gives each parameter once

A new Part that names one parameter template twice, once by its draft and once as the record an earlier round made of that draft, SHALL be blocked at preparation with `part_parameter_repeated`, naming the lot and both parameters. A Part an earlier round made SHALL NOT be blocked by it, because its parameters aren't sent again.

#### Scenario: Template given by its draft and as the record made of it

- **GIVEN** an earlier round created the template "Grade" from its draft, and lot B's new Part has a value for the draft and another for InvenTree's "Grade"
- **WHEN** lot B is prepared
- **THEN** it is blocked with `part_parameter_repeated`, naming "Grade", and nothing is planned.

### Requirement: Existing-Part changes expect the value Review showed

A change to an existing Part's populated parameter, and a new manufacturer part or supplier part on an existing Part, SHALL be planned with the state it expects: the parameter's current value, or the absence of a manufacturer part or supplier part for that company. That expectation SHALL be read during preparation, with absence proved only by a complete list.

#### Scenario: Value changed before preparation

- **GIVEN** Review showed RES-0144's Tolerance as `5%` and the operator confirmed `1%`, and InvenTree now reads `2%`
- **WHEN** the lot is prepared
- **THEN** preparation reports `existing_value_changed` for that parameter, and the lot needs review again.

#### Scenario: Value deleted before preparation

- **GIVEN** the operator confirmed `1%` for RES-0144's Tolerance, and InvenTree no longer has that parameter
- **WHEN** the lot is prepared
- **THEN** preparation reports `existing_value_gone` for it, and says to clear the confirmation, since there is no value left to confirm over.

#### Scenario: Supplier part list too long to prove absence

- **GIVEN** an existing Part with more supplier parts than one response returns
- **WHEN** a new supplier part for it is prepared
- **THEN** preparation reports `absence_unproved`, and the supplier part is not planned.

### Requirement: Datasheets on the Part and its manufacturer part

A confirmed datasheet SHALL be planned as an attachment commented `Datasheet` on a new Part, and on the lot's manufacturer part when it is new, or when a complete attachment list shows it has no attachment whose comment starts with `Datasheet`. On those records, a confirmed page range SHALL be planned as the extract commented `Datasheet`, with the whole document beside it commented `Datasheet (full document)`.

#### Scenario: New Part with a page range

- **GIVEN** a new Part with a confirmed data-book PDF and page range `140-142`, and a new manufacturer part
- **WHEN** it is prepared
- **THEN** the plan attaches the three-page extract as `Datasheet` and the whole PDF as `Datasheet (full document)` to both the Part and the manufacturer part.

#### Scenario: Web address only

- **GIVEN** Research found a datasheet URL and no PDF is retained
- **WHEN** the lot is prepared
- **THEN** preparation is blocked, as for a URL-only fill, and the record offers Fetch PDF beside adding a file in Capture.

### Requirement: A datasheet nobody can get doesn't hold a lot

A datasheet Research found SHALL block a new Part, as it blocks a fill, only while the Part's attachment is not chosen. Choosing no attachment for the Part SHALL let the lot go on without the datasheet, and Records SHALL then ask for no file. Approval SHALL be refused when that choice was taken back after preparation. A lot's own attachment SHALL NOT count.

#### Scenario: Dead link

- **GIVEN** a new Part whose datasheet is an address that no longer answers, blocked with `datasheet_file_required`
- **WHEN** the operator chooses "No attachment for this Part" and prepares again
- **THEN** the Part is planned without a datasheet, and its record no longer offers Fetch PDF.

#### Scenario: Declined fill

- **GIVEN** a lot decided as fill what's missing, whose Part lacks a datasheet and a tolerance the operator confirmed
- **WHEN** the operator chooses no attachment for the Part and prepares
- **THEN** the plan fills the tolerance and adds the stock, with no datasheet fill.

### Requirement: Whole documents InvenTree can't take

When a confirmed extract's whole document is over 10 MiB, preparation SHALL plan the extract alone, and Review SHALL say that the whole document stays only in this app. An extract over 10 MiB, or a whole PDF over it chosen as the datasheet, SHALL block with `attachment_exceeds_server_limit`. A plan holding an extract without its whole document SHALL be refused unless that document's recorded size is over the limit.

#### Scenario: Pages of a large data book

- **GIVEN** a new Part with pages `140-142` cut from a 40 MiB data book
- **WHEN** it is prepared
- **THEN** the plan attaches the extract as `Datasheet` to the Part and its manufacturer part, plans no `Datasheet (full document)`, and Review says why.

### Requirement: A Part's files are listed in one order

A plan SHALL list a Part's datasheet before the whole document it was cut from, on the Part and on its manufacturer part, whatever their keys. A plan with one file for each Part SHALL keep the order it had.

#### Scenario: The same Part prepared in two batches

- **GIVEN** the same new Part, with pages `140-142` of a data book, in two batches
- **WHEN** each is prepared
- **THEN** both plans list `Datasheet` first and `Datasheet (full document)` second.

### Requirement: A missing datasheet's block says how to clear it

`datasheet_file_required` SHALL name what Research found. For a PDF of the batch it SHALL say to choose that file as the Part's attachment in Lots. For an address alone it SHALL say to use Fetch PDF or, once a copy is fetched, to choose that copy. With neither, it SHALL say to add the PDF in Capture and choose it. When the file or the copy is over 10 MiB it SHALL say to cut out pages instead.

#### Scenario: Research found the batch's own file

- **GIVEN** Research names a retained PDF of the batch as a new Part's datasheet, and none is chosen
- **WHEN** the lot is prepared
- **THEN** the block says to choose that file as the Part's attachment, and doesn't mention Fetch PDF.

#### Scenario: A datasheet with no file or address

- **GIVEN** Research says it found a datasheet but gives neither a file nor an address
- **WHEN** the lot is prepared
- **THEN** the block says to add the PDF in Capture and choose it, and doesn't mention Fetch PDF.

### Requirement: A Part's lots go by one datasheet

When a Part has several lots, the block, the fill and the record's Fetch PDF SHALL all go by the same one: a file any lot's Research named, else the first address, else neither.

#### Scenario: Two lots of one Part

- **GIVEN** a Part whose first lot's Research found only an address, and whose second lot's named a PDF of the batch
- **WHEN** both lots are prepared
- **THEN** both blocks and the record's fill say to choose the batch's file, and the record offers no Fetch PDF.

### Requirement: Existing-Part datasheets stay gaps fills

An existing Part SHALL get a datasheet only as a gaps fill, unchanged from "Datasheet fills are attachments", and that fill's file MAY be a retained extract.

#### Scenario: Extract as a fill

- **GIVEN** existing Part MCU-0012 with no `Datasheet` attachment, decided as fill what's missing, with a confirmed extract of pages `140-142`
- **WHEN** it is prepared
- **THEN** one fill attaches the extract commented `Datasheet`, and no `Datasheet (full document)` is planned for the Part.

### Requirement: Provenance in the plan

Preparation SHALL store, and the plan SHALL name by digest, a provenance basis for the Parts, manufacturer parts, supplier parts, stock items, companies and purchase order the plan can create or change: each value, who gave it, the sources known for it, the files and the lots. Approval SHALL refuse the preparation when a file the basis names was removed since. The basis SHALL add no effect to the plan, and the preview SHALL say how many records can get a file.

#### Scenario: Removed evidence left out

- **GIVEN** a batch with one removed photo
- **WHEN** it is prepared
- **THEN** the provenance basis doesn't name the removed photo.

#### Scenario: Evidence removed before approval

- **GIVEN** a prepared batch, and a photo cited by one of its values
- **WHEN** the photo is removed and the preparation is then approved
- **THEN** approval refuses it because evidence was removed, and the batch can be prepared again.

#### Scenario: New proposal before approval

- **GIVEN** a prepared batch, and a new proposal that holds the same value as one the operator confirmed
- **WHEN** the preparation is approved
- **THEN** it is accepted, and the basis doesn't name the new proposal.

#### Scenario: Files don't count as effects

- **GIVEN** ten lots, each with a new Part, manufacturer part, supplier part and stock item
- **WHEN** they are prepared
- **THEN** the preview says 40 records can get a provenance file, and the plan has the effects it would have without them.

### Requirement: Provenance names only known sources

A provenance basis SHALL credit a value to an agent's output only when the approval accepted that output's value. A value the operator set or confirmed SHALL be given by the operator. Current proposals that hold the same value MAY be listed as agreeing with it, and never as its source. A source with no stored origin SHALL be left out. A basis SHALL hold no token, token path, local path, server address, operator ID, or URL query that may be a credential.

#### Scenario: Confirmed value that a proposal also holds

- **GIVEN** a manufacturer part number the operator confirmed, and a current Research proposal with the same number and two web pages
- **WHEN** the basis is made
- **THEN** it says the operator gave the value, and lists the proposal and its pages as agreeing with it.

#### Scenario: Value typed by the operator

- **GIVEN** a quantity the operator typed that no current proposal holds
- **WHEN** the basis is made
- **THEN** it says the operator gave the value and names no source.

#### Scenario: Signed web address

- **GIVEN** a cited web page whose address has a query with a signature
- **WHEN** the basis is made
- **THEN** it holds the address without the query, and says the query was left out.

### Requirement: Claims released by an earlier run

A run SHALL claim each lot, Part, draft and upload it was approved for. Once the run has settled, the claim SHALL be released if its step was never made: refused, answered as not made, or never sent and never to be. A claim SHALL be kept while its step can still be sent, once a record was made, even one deleted since, and for a record kept as found. At most one run SHALL hold a live claim.

#### Scenario: Refused lot prepared again

- **GIVEN** a lot whose stock create InvenTree refused for its currency, and the operator corrects the currency
- **WHEN** the lot is prepared and approved again
- **THEN** a new round creates its stock once, and the earlier round is unchanged.

#### Scenario: Draft refused, then corrected

- **GIVEN** a template draft refused for its units, with a Part and lot ruled out by it
- **WHEN** the units are corrected and the lot is prepared again
- **THEN** the plan creates the template, the Part and the stock.

#### Scenario: Resumable step keeps its claim

- **GIVEN** a settled run whose stock was never sent and can still be resumed
- **WHEN** its lot is prepared again
- **THEN** it is blocked with `original_contribution_already_approved`.

#### Scenario: Partly made run

- **GIVEN** a run that made a Part, whose stock line InvenTree then refused
- **WHEN** the lot is corrected, prepared and approved again
- **THEN** the new round adds the stock to that Part and creates no second Part.

#### Scenario: Two approvals of one released lot

- **GIVEN** two preparations of a lot whose claim was released
- **WHEN** both are approved
- **THEN** one is accepted, and the other is refused with `original_contribution_already_approved`.

#### Scenario: Lot refused in two rounds

- **GIVEN** a lot whose stock InvenTree refused in round 1 and again in round 2
- **WHEN** it is prepared and approved a third time
- **THEN** round 3 claims it, and what became of it is told as round 2's.

### Requirement: Changes an earlier round already made

A confirmed change, fill or added part of an existing Part that an earlier settled round of the same lot made, and InvenTree still has, SHALL be left out of the lot's next plan and SHALL NOT block it. If InvenTree no longer has it, preparation SHALL block with `made_change_undone` until the operator confirms it again or clears it.

#### Scenario: Changes made, stock refused

- **GIVEN** round 1 changed a parameter, filled another and added a supplier part to a lot's Part, and InvenTree refused its stock
- **WHEN** the lot is corrected and prepared again
- **THEN** the plan holds the stock and none of the three changes.

#### Scenario: Fill made on a version without changes

- **GIVEN** round 1 filled a parameter of a lot's Part and was refused its stock
- **WHEN** the lot is corrected and prepared again
- **THEN** the plan holds the stock and not the fill, and approval accepts it.

#### Scenario: Undone in InvenTree

- **GIVEN** the same round, and someone has since put the parameter's old value back
- **WHEN** the lot is prepared again
- **THEN** it is blocked with `made_change_undone` naming the round, and confirming the value again clears it.

#### Scenario: Datasheet an earlier round put on a manufacturer part

- **GIVEN** a round attached a lot's datasheet to its existing Part's manufacturer part, and its stock was refused
- **WHEN** the lot is prepared again, whether or not InvenTree still has that file
- **THEN** the plan doesn't attach it again, and nothing blocks the lot for it.

#### Scenario: Datasheet a round never attached

- **GIVEN** a settled round made nothing of that datasheet, and its lot can be approved again
- **WHEN** the lot is prepared again and the manufacturer part has no datasheet
- **THEN** the plan attaches it, with the whole document it was cut from.

### Requirement: A create answered as not made is guarded when sent again

A Part or draft answered as not made SHALL stay claimed while its name, parent or pair differs from what was sent. A lot answered as not made SHALL be looked for again before its new create is sent.

#### Scenario: The item lands after all

- **GIVEN** a stock create the operator said made nothing, whose item InvenTree then stored
- **WHEN** the lot's next round comes to its create
- **THEN** nothing is sent, and the line names the item it found.

#### Scenario: Renamed after "Nothing was made"

- **GIVEN** a new Part the operator said was never made
- **WHEN** it is given another name and prepared again
- **THEN** it is blocked with `claim_name_changed`, and giving it back the name it was sent with clears that.

#### Scenario: Answered twice

- **GIVEN** a lot answered "Nothing was made" in rounds 1 and 2, whose round 1 item InvenTree then stored
- **WHEN** round 3 comes to its create
- **THEN** nothing is sent, and the line names the item and round 1.

### Requirement: New parameter templates on a designated server

Preparation for a designated server SHALL block a lot whose plan would create a parameter template, naming the template and saying to create it in InvenTree first, because InvenTree lets only staff users create one. The operator SHALL be able to use the template once it exists, without entering the lot's values again. A plan for an owned fake is unaffected.

#### Scenario: Drafted template on a real server

- **GIVEN** a lot that uses a drafted parameter template, and a designated server
- **WHEN** the operator prepares it
- **THEN** approval is blocked with an issue that names the template and says to create it in InvenTree first, and nothing is sent.

#### Scenario: Template created since

- **GIVEN** that lot, and a template of the same name since created in InvenTree
- **WHEN** the operator chooses the existing template for it and prepares again
- **THEN** the issue is gone and the lot's parameter value is unchanged.

### Requirement: Stock notes InvenTree would change

Preparation SHALL block a lot whose stock notes InvenTree would change or remove part of when saving, with `stock_text_unsupported` naming the lot and its notes. Text that InvenTree keeps once it is encoded SHALL NOT be blocked by this rule.

#### Scenario: Ordinary comparison signs

- **GIVEN** a lot whose stock notes are `Leads < 5 mm & bent`
- **WHEN** the operator prepares it
- **THEN** it isn't blocked for its notes.

#### Scenario: Text InvenTree removes

- **GIVEN** a lot whose stock notes hold text InvenTree removes when it saves a note
- **WHEN** the operator prepares it
- **THEN** preparation is blocked with `stock_text_unsupported`, naming the lot and its stock notes.

### Requirement: Agent questions and problems that block approval

A lot with an open question its session marked as blocking approval SHALL raise the blocking issue `question_unanswered`, and a lot with an open problem a session flagged SHALL raise `agent_problem_open`. Approval SHALL refuse a preparation made before either was raised.

#### Scenario: A problem flagged after preparation

- **GIVEN** a prepared lot with no blocking issue
- **WHEN** Research flags a problem on it, and the operator then approves
- **THEN** approval is refused, and preparing again shows `agent_problem_open`

#### Scenario: The question is answered

- **GIVEN** a lot blocked by `question_unanswered`
- **WHEN** the operator answers the question
- **THEN** the issue clears and the lot can be prepared

#### Scenario: A retired lot

- **GIVEN** a lot with an open flagged problem
- **WHEN** the operator retires the lot
- **THEN** the problem blocks nothing

### Requirement: Preparation catches a value change no notice covered

Before deriving its plan, preparation and approval SHALL work out, for the selected `/7` lots, every current output whose named value has changed, make it stale and tell its session, and tell every override no notice has told, so no plan uses an output resting on a changed value, even when the write that changed the value told nobody.

#### Scenario: A missed writer

- **GIVEN** a Research output naming lot A's packaging, and a write that changed the packaging without telling anyone
- **WHEN** the operator prepares lot A
- **THEN** the output is stale before the plan is derived, its session gets one `value` notice, and the plan does not use the output

#### Scenario: An override no writer told

- **GIVEN** a lot whose operator manufacturer differs from the agent manufacturer now in force, and no `override` notice for that pair
- **WHEN** the operator prepares the lot
- **THEN** the originating session gets one `override` notice before the plan is derived

### Requirement: Purchase order in the plan

When the batch asks for an order, the frozen plan SHALL name it, new or made by an earlier round, with every value it will send, each lot's line or the reason it has none, whether lots are received or linked, and whether the round finishes the order. A lot that neither follows the batch's supplier nor names the same one SHALL be left off it and named, one whose supplier is unknown among them. A batch that asks for none SHALL prepare the same plan as before.

#### Scenario: First round

- **GIVEN** two ready lots and an order set to receive
- **WHEN** the operator prepares them
- **THEN** the plan holds one new order, two lines, one issue and two receives

#### Scenario: Another supplier

- **GIVEN** a lot whose own supplier differs from the batch's
- **WHEN** it is prepared
- **THEN** its stock is planned without the order, and the preparation names the lot

#### Scenario: No order

- **GIVEN** a batch with the setting off
- **WHEN** it is prepared
- **THEN** the plan's bytes hold nothing about an order

#### Scenario: Merged from two suppliers

- **GIVEN** a lot merged from two suppliers' lots, whose supplier is unknown
- **WHEN** it is prepared
- **THEN** it is left off the order, and the preparation says how to put it on

### Requirement: An order needs a supplier

Preparation SHALL block with `order_supplier_missing` when the batch asks for an order and has no supplier, linking to Batch settings.

#### Scenario: No supplier chosen

- **GIVEN** an order asked for and no supplier
- **WHEN** a lot is prepared
- **THEN** it is blocked, and the issue links to the supplier setting

### Requirement: The supplier part on a line

A line SHALL use the supplier part chosen for the lot, else the one with the lot's number, among those the lot's Part has with the order's supplier and the one this plan makes for it. A chosen one that is no longer there SHALL be asked about again, whatever the number matches. A lot with no number SHALL use the only one there. Otherwise, or when a planned one shared by several lots has another number than the lot, preparation SHALL block with `order_supplier_part_unclear`, and Records SHALL offer the choice.

#### Scenario: Several supplier parts

- **GIVEN** an existing Part with two part numbers at the supplier, and a lot with neither
- **WHEN** it is prepared
- **THEN** the lot is blocked and both numbers are listed

#### Scenario: Another packaging

- **GIVEN** an existing Part whose only DigiKey number is the reel's, and a lot with the cut-tape number
- **WHEN** it is prepared
- **THEN** the lot is blocked, both numbers are shown, and the operator can choose the existing one

#### Scenario: Only one

- **GIVEN** an existing Part with one part number at the supplier, and a lot with none
- **WHEN** it is prepared
- **THEN** the line uses that supplier part

### Requirement: A number its Part doesn't have yet

When a lot has a number, its Part has no supplier part with the order's supplier and none is planned, preparation SHALL block with `order_sku_required`, naming the number. The issue SHALL open the field that adds it to the Part, and SHALL let the operator say that the lot has no number.

#### Scenario: First order from this supplier

- **GIVEN** an existing Part never bought from this supplier, and a lot whose label shows its number
- **WHEN** it is prepared
- **THEN** it is blocked, and the issue offers to add that number as a supplier part

#### Scenario: Misread label

- **GIVEN** the same lot, whose number the operator says isn't one
- **WHEN** it is prepared again
- **THEN** the setting for lots without a number decides

### Requirement: Where a lot's supplier part number comes from

A lot's number SHALL be the one the operator confirmed for it, else the one read from its evidence. One that Research found SHALL NOT count, since nothing says whose it is. A number read with no supplier SHALL count as the order's supplier's, whether read as a supplier's, house or distributor number, and one known to be another supplier's SHALL NOT count. Of several from one source, the only one its Part has or will have there SHALL be used. Otherwise several SHALL count as unclear, or as missing when the Part has none there and will have none, and never as no number.

#### Scenario: Read but not confirmed

- **GIVEN** a lot whose label shows a cut-tape number that nobody confirmed, and a Part with only the reel's
- **WHEN** it is prepared
- **THEN** the lot is blocked as unclear, not put on the reel's supplier part

#### Scenario: Another supplier's number

- **GIVEN** a lot whose label shows a number that Records gives to another supplier
- **WHEN** it is prepared
- **THEN** that number isn't compared, and the lot counts as having none

#### Scenario: Several numbers on one label

- **GIVEN** a label with a house number and the supplier's number, and a Part that has the second
- **WHEN** it is prepared
- **THEN** the line uses the Part's supplier part, with nothing asked

#### Scenario: Two packagings of a new Part

- **GIVEN** two lots of one new Part, whose labels show different numbers
- **WHEN** they are prepared
- **THEN** the lot whose number isn't the planned one is blocked, and can choose it

### Requirement: Lots without a supplier part number

When a lot has no number and its Part has no supplier part with the order's supplier, the batch's setting SHALL decide. Link without a line SHALL plan its stock linked to the order, and name the lot. Ask SHALL block with `order_sku_required`. Placeholder SHALL plan a supplier part whose number is `NO-SKU-` and eight hexadecimal characters, always the same for one Part.

#### Scenario: Link without a line

- **GIVEN** the setting Link without a line and a lot with no number
- **WHEN** it is prepared
- **THEN** its stock names the order, it has no line, and the preparation says so

#### Scenario: Ask

- **GIVEN** the setting Ask for a number and the same lot
- **WHEN** it is prepared
- **THEN** the lot is blocked, and the issue opens its supplier part number

#### Scenario: Placeholder

- **GIVEN** the setting Placeholder and two lots of one new Part with no number
- **WHEN** they are prepared
- **THEN** one supplier part with one placeholder is planned, and both lines use it

### Requirement: Packs on a line

A line's quantity SHALL be the lot's quantity divided by its supplier part's pack size, and its price the lot's unit price multiplied by it. When either doesn't fit exactly in the 5 and 6 decimal places InvenTree keeps, preparation SHALL block with `order_pack_mismatch`, showing the pack size.

#### Scenario: Exact packs

- **GIVEN** 100 pieces at 0.02 and a pack size of 50
- **WHEN** the lot is prepared and received
- **THEN** the line and the receive are for 2 at 1.00, and the stock is 100 pieces at 0.02

#### Scenario: Not exact

- **GIVEN** 100 pieces and a pack size of 30
- **WHEN** the lot is prepared
- **THEN** it is blocked, and the issue shows the pack size

### Requirement: What receiving needs

For a lot that will be received, preparation SHALL block when it has no location (`receive_needs_location`), when its Part is virtual (`receive_virtual_part`), and when it has a price in another currency while InvenTree converts prices on receipt (`order_converts_currency`). It SHALL say before approval when InvenTree will drop a zero price, and when it will use the supplier part's packaging because the lot has none.

#### Scenario: No location

- **GIVEN** a lot with no location and an order set to receive
- **WHEN** it is prepared
- **THEN** it is blocked, and the issue opens its location

#### Scenario: Virtual Part

- **GIVEN** a lot matched to a Part that InvenTree marks virtual
- **WHEN** it is prepared for receiving
- **THEN** it is blocked, because InvenTree would receive it without making stock

#### Scenario: Zero price

- **GIVEN** a lot priced at zero
- **WHEN** it is prepared for receiving
- **THEN** the preparation says that the stock will have no price

#### Scenario: Linked instead

- **GIVEN** the same lot with no location and an order set to link only
- **WHEN** it is prepared
- **THEN** it isn't blocked for its location

### Requirement: An order InvenTree already has

Before planning a new order with a number, preparation SHALL read the supplier's orders, and SHALL block with `order_exists` when one that isn't cancelled, lost or returned has the same supplier order number, naming and linking it. A list it can't read in full SHALL block as an incomplete read. A number InvenTree refuses, over 64 characters or read as HTML, SHALL block with `order_number_unusable`. An order with no number SHALL be planned without this check.

#### Scenario: Made by hand

- **GIVEN** PO-0009 in InvenTree with the same supplier and order number
- **WHEN** the first round is prepared
- **THEN** it is blocked and links to PO-0009

#### Scenario: Replacing a cancelled order

- **GIVEN** an order the batch made that was cancelled, and the setting turned off and on
- **WHEN** the next round is prepared
- **THEN** a new order with the same number is planned

#### Scenario: Number differs in case

- **GIVEN** an InvenTree order whose supplier number differs only in letter case
- **WHEN** the first round is prepared
- **THEN** it is blocked, as the same number

### Requirement: An order that can't take the round

Preparation SHALL read an order an earlier round made. It SHALL block with `order_not_open` while the order is on hold, and with `order_ended` once it is cancelled, lost, returned or deleted, saying that turning the setting off and on starts a new one. When it is complete, the lots SHALL be linked to it without a line or receive, and the preparation SHALL say so. A new order SHALL be blocked with `order_needs_responsible` while InvenTree requires a responsible person.

#### Scenario: Complete already

- **GIVEN** a second round, after InvenTree completed the order
- **WHEN** it is prepared
- **THEN** its lots are linked without lines, and no second order is planned

#### Scenario: Cancelled

- **GIVEN** an order someone cancelled
- **WHEN** a later round is prepared
- **THEN** it is blocked, and says how to start a new order or go on without one

### Requirement: Warning before an order closes early

When InvenTree completes orders automatically, the round would receive every line, and it doesn't finish the order itself, preparation SHALL warn that the order will close, name any lots still to add, which then can't have lines, and say which InvenTree setting to turn off. The operator MAY go on.

#### Scenario: Twelve lots

- **GIVEN** automatic completion on, and ten of twelve lots selected
- **WHEN** they are prepared
- **THEN** the warning names the setting and the two lots left

#### Scenario: All lots

- **GIVEN** automatic completion on, and every lot selected
- **WHEN** they are prepared
- **THEN** no such warning is shown, since the round finishes the order

#### Scenario: All lots, with the order to stay open

- **GIVEN** automatic completion on, every lot selected, and This finishes the order unticked
- **WHEN** they are prepared
- **THEN** the warning says InvenTree will complete the order, and nothing says it stays open

### Requirement: Finishing the order is chosen

A round that receives lots SHALL offer **This finishes the order**. It SHALL start ticked only when the round takes every lot of the batch still to be added. The plan SHALL complete the order only when it is ticked. It SHALL NOT be offered while another line of the order is outstanding, and the page SHALL name that line.

#### Scenario: Last lots

- **GIVEN** a round with the batch's last two lots
- **WHEN** Prepare opens
- **THEN** the box is ticked, and the plan ends by completing the order

#### Scenario: Line of an excluded lot

- **GIVEN** an order with a line for a lot that was then excluded
- **WHEN** the last lots are prepared
- **THEN** the order can't be finished from the app, and the page names the line

#### Scenario: Lots remain

- **GIVEN** a round that leaves lots out
- **WHEN** Prepare opens
- **THEN** the box isn't ticked, and the plan leaves the order open

### Requirement: A line made earlier is found and compared

Preparation SHALL look for each lot's own reference in the order's lines. One that equals the lot SHALL be used while the order is open. One with another quantity, price or supplier part, or a second with the same reference, SHALL block with `order_line_differs`. A line whose lot is gone, or excluded with nothing received, SHALL be named in a warning.

#### Scenario: Completed with the line outstanding

- **GIVEN** a lot whose line was never received, on an order someone completed
- **WHEN** it is prepared
- **THEN** its stock is linked to the order, and the line is left as it is

#### Scenario: Line deleted

- **GIVEN** a lot whose unreceived line someone deleted in InvenTree
- **WHEN** it is prepared again
- **THEN** a new line is planned

#### Scenario: Lot split since

- **GIVEN** a lot that was split after its line was made
- **WHEN** its new lots are prepared
- **THEN** each gets its own line, and a warning names the old one

#### Scenario: Refused receive, then prepared again

- **GIVEN** a lot whose line was made and whose receive was refused for its status
- **WHEN** it is corrected and prepared again
- **THEN** no second line is planned

#### Scenario: Quantity changed since

- **GIVEN** that line for 10, and a lot now counted as 9
- **WHEN** it is prepared
- **THEN** it is blocked, and says to change the line in InvenTree or the lot here

### Requirement: A line someone received stops its lot

Preparation SHALL block a lot with `order_line_received` when anything was received on its line, or on the line of a lot it was split or merged from. This SHALL cover every order the batch made and InvenTree still has, whatever the order's status, the receiving choice, and whether the lot is still on an order.

#### Scenario: Received by hand, then the order completed

- **GIVEN** a lot whose receive was refused, whose line someone then received in InvenTree, which completed the order
- **WHEN** the lot is prepared again
- **THEN** it is blocked, no stock is planned, and the issue says that its stock may already be there

#### Scenario: Received by hand, then link only

- **GIVEN** the same lot, with the order still open and the batch changed to link only
- **WHEN** it is prepared again
- **THEN** it is blocked in the same way

#### Scenario: Received, then the setting turned off

- **GIVEN** a lot whose line on a since cancelled order was received by hand, and the setting now off
- **WHEN** it is prepared
- **THEN** it is blocked in the same way, though the plan has no order

#### Scenario: Received, then split

- **GIVEN** a lot whose line was received by hand, and which was then split
- **WHEN** its new lots are prepared
- **THEN** both are blocked, naming the line
