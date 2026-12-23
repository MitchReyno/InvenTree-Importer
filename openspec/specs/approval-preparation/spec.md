# approval-preparation Specification

## Purpose

Turn reviewed capture records into a frozen, read-only preparation for exactly the selected lots, and approve that exact plan in one atomic commit. Preparation never mutates inventory, approval never widens scope, and original contributions are never approved twice.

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

Review, preparation and approval SHALL be blocked with `source_history_unsettled` while an earlier run holds the source or is queued or recovery-required, and with `original_contribution_already_approved` for a lot whose original contribution already has an approval. Each accepted approval SHALL be a new numbered round, and earlier rounds SHALL remain unchanged. An issue SHALL name an earlier run only when the operator may read it, and SHALL still block when it can't.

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

For `/7` lots, preparation SHALL include a confirmed Part image as the image of the created Part, or of an existing target Part that has none, where the target's capability allows it, every confirmed stock image of the lot, each as its own stock attachment, and, for a lot decided as fill what's missing, update effects for only the existing Part's missing fields.

#### Scenario: Retained `/6` lot on the third effects version

- **GIVEN** a retained `/6` batch's lot with one selected attachment, prepared on a `/3` effects deployment
- **WHEN** preparation runs
- **THEN** the plan keeps today's single attachment and plans no Part image, extra stock image or gaps fill.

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

A datasheet fill SHALL attach a retained batch PDF with the comment "Datasheet", binding its digest and destination at preparation and preserving the Part's link. Match, preparation and execution SHALL recognize datasheets only by an attachment comment starting with "Datasheet", ignoring case and leading space. The executor SHALL reread attachments immediately before sending. A URL-only proposal SHALL block until the operator adds the file.

#### Scenario: Datasheet proposed as a URL only

- **GIVEN** a confirmed Research datasheet that is only a URL, with no retained PDF in the batch
- **WHEN** preparation runs
- **THEN** the fill is blocked, asking the operator to add the datasheet file in Capture.

#### Scenario: Importer-style datasheet comment

- **GIVEN** MCU-0012 with an attachment commented "Datasheet (full document)" and a lot decided as fill what's missing for it
- **WHEN** Match checks its gaps and preparation runs
- **THEN** the datasheet counts as present, and no datasheet fill is planned.

#### Scenario: Product page in the link

- **GIVEN** MCU-0012 with a product page in its `link` and no "Datasheet" attachment
- **WHEN** a confirmed datasheet fill runs
- **THEN** it adds the datasheet attachment and leaves the link unchanged.

### Requirement: Parameter fills create or update

A gaps fill for a key parameter SHALL create the value when the Part has no row for its template, expecting no row, and SHALL update the row when one exists with an empty value, expecting it empty. Both SHALL be gaps fill effects, admitted by `owned-fake-effects/3` and later and by every `inventree-effects/` capability, and each SHALL re-read its precondition just before the send.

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

Under `bench-effects-plan/4`, preparation SHALL block any stock attachment, Part attachment, Part image, datasheet or new supplier's logo larger than 10 MiB with `attachment_exceeds_server_limit` naming the file, because InvenTree 1.5.0 refuses larger uploads.

#### Scenario: Photo over the limit

- **GIVEN** a lot with a confirmed 12 MiB stock photo and a `/4` deployment
- **WHEN** the lot is prepared
- **THEN** preparation is blocked with `attachment_exceeds_server_limit` naming the photo, and nothing is planned for the lot.
