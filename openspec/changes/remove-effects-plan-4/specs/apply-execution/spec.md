# Capability delta

## MODIFIED Requirements

### Requirement: Apply supported capability scope

The executor SHALL apply only plans whose version, build and capability match a qualified capability:

- `owned-fake-effects/5`, for an owned fake;
- `inventree-effects/2`, for a designated server.

Each runs only `bench-effects-plan/5` plans, on build `bench-effects/5`. A target SHALL have at most one deployment, and so SHALL an origin. Plans with unknown fields, a changed build, invalid scalars or an unsupported capability SHALL be refused before reservation. A retained one SHALL be refused before any request except the reads of the designated server's version and its writer's identity.

#### Scenario: Unsupported plan

- **GIVEN** retained plan bytes with an unknown field, a changed build or an unsupported capability
- **WHEN** apply starts
- **THEN** it refuses before any HTTP request except the reads of the designated server's version and its writer's identity.

#### Scenario: Record drafts without the record-creation capability

- **GIVEN** a batch with a new-location draft and a deployment with any supported capability
- **WHEN** a lot using that location is prepared
- **THEN** the plan creates the location before the lot's stock, since every supported capability admits record creation.

#### Scenario: Switch waits for retained runs

- **GIVEN** a target that already has a deployment
- **WHEN** a second deployment is added for that target or for its origin, whatever its build
- **THEN** the database refuses it, so one deployment's runner is the target's only writer.

#### Scenario: Writer still stopping

- **GIVEN** a run whose authorized request is still open after cancellation was requested
- **WHEN** another writer for its target starts
- **THEN** it is refused until the first writer's child exit is confirmed, whatever the run's projected state.

#### Scenario: Irrecoverably uncertain run at the switch

- **GIVEN** a run left recovery-required with no attributable remote record, whose child exit is confirmed
- **WHEN** the operator opens it
- **THEN** it keeps its journal and blocks its source's later rounds until the operator answers for the lost create, and no deployment replaces it.

#### Scenario: Verification alone doesn't block the switch

- **GIVEN** a run that settled with every effect confirmed and still offers `verify_effect`
- **WHEN** a later round of its source is approved
- **THEN** the round is accepted, and the verification stays available.

#### Scenario: Verifying an earlier run after the switch

- **GIVEN** a completed run that offers `verify_effect`, on a target that later rounds have written to
- **WHEN** the operator asks to verify it
- **THEN** the apply runner checks it under both writer claims with the run's own plan and journal, and sends no write.

#### Scenario: Part image effects on an older capability

- **GIVEN** a deployment with any supported capability and a lot whose confirmed Part image targets an existing Part that has none
- **WHEN** the lot is prepared
- **THEN** the plan sets the Part's image.

#### Scenario: New location under the third effects version

- **GIVEN** a runner with `owned-fake-effects/5` and a batch with a new-location draft
- **WHEN** a lot using that location is prepared and applied
- **THEN** the location is created and the lot's stock uses it.

#### Scenario: Add stock under the third effects version

- **GIVEN** a runner deployment with `owned-fake-effects/5` and a plan that sets an existing Part's image, creates stock and attaches its stock image
- **WHEN** it applies
- **THEN** all three effects run under that runner, which is the target's only writer.

#### Scenario: Owned fake on the current version

- **GIVEN** a new `pnpm dev` mock namespace
- **WHEN** development setup provisions it
- **THEN** its only deployment runs build `bench-effects/5` with `owned-fake-effects/5`, the fake answers as InvenTree 1.7.8, the API is given only the fake's reader token, and only the apply runner writes with the writer token, which the namespace's private `app.json` and runner configuration hold.

#### Scenario: Earlier plan against a designated server

- **GIVEN** a `designated-inventree` deployment with `inventree-effects/2`
- **WHEN** a plan of any version before `/5` is reserved for it
- **THEN** reservation refuses the plan as unsupported and nothing is sent.

#### Scenario: Stock details need the fifth version

- **GIVEN** a deployment with any supported capability and a lot with a confirmed batch
- **WHEN** the lot is prepared and applied
- **THEN** its stock is created with that batch.

### Requirement: Apply unknown outcomes block further creates

An unknown create SHALL block its sibling operations, earlier recovery selections, later rounds for the same source and any further create attempt, until a check or the operator's answer settles it. No stock, Part or record SHALL be adopted by searching for a matching payload, name or barcode. A run MAY look up only its own exact keys, and a key scan SHALL never confirm or adopt a stock create whose own response gave no primary key.

#### Scenario: Unknown create in round A

- **GIVEN** lot A's stock create is unknown
- **WHEN** recovery of A's untouched operations or a round for lot B is requested
- **THEN** both are refused and no request is sent.

#### Scenario: Lost create is not adopted by its key

- **GIVEN** a stock create whose response was lost before any primary key was retained
- **WHEN** recovery is requested
- **THEN** the create blocks as above until the operator answers for it, and no barcode scan is offered as a way to adopt it, because the key is linked only after a confirmed create.

#### Scenario: Exact keys a run may look up

- **GIVEN** a stock barcode link whose result is unknown
- **WHEN** its result is checked
- **THEN** the link is confirmed by scanning its `bi1:` key as "Apply real stock attribution" describes, and nothing else is looked up.

### Requirement: Apply durable cancellation

Cancellation SHALL be a durable, idempotent request on the run, checked before every new request authorization, and a later cancellation SHALL revoke recovery selections made before it. A request already authorized MAY finish and SHALL be settled or left unknown, and cancellation SHALL NOT roll back or erase confirmed effects.

#### Scenario: Cancel during a request

- **GIVEN** a run whose first stock request is in flight
- **WHEN** cancellation is requested
- **THEN** that request may complete, the next lot's request is never authorized, and the run reports the cancellation.

#### Scenario: Cancellation before authorization

- **GIVEN** a queued run with a pending operation
- **WHEN** cancellation is recorded before that operation is authorized
- **THEN** no request is sent, and only that original pending operation may later be resumed.

#### Scenario: Cancel after a recovery was claimed

- **GIVEN** a recovery of an effect that the runner has claimed
- **WHEN** cancellation is recorded before its next request is authorized
- **THEN** no further request is sent, the dispatch finishes, and the source is released unless a result is unknown.

### Requirement: Apply real stock attribution

Each stock line SHALL run four separately committed steps: scan its own `bi1:` key and require it unowned, create the stock without a barcode, link the key to the confirmed item, and scan again. The link SHALL be confirmed only when a scan after it names exactly the created item. A key owned before the create SHALL stop the line and its dependants as `attribution_key_taken`.

#### Scenario: Attributed stock

- **GIVEN** a stock line whose key scan answers "No match found for barcode data"
- **WHEN** it applies
- **THEN** one stock POST and one link POST are sent, the read-back scan names the created item, and the line is confirmed with that PK.

#### Scenario: Key already owned before create

- **GIVEN** a key scan that names an existing stock item
- **WHEN** the line applies
- **THEN** no stock POST is sent, the line settles as `attribution_key_taken` naming that item, and its dependent attachments are not sent.

#### Scenario: Link response lost

- **GIVEN** a confirmed stock create and a link request whose response is lost
- **WHEN** the operator selects `verify_effect`
- **THEN** a key scan that names the created item confirms the link. A scan that finds no owner offers `resend_link` for the link alone. A scan naming another item settles as `attribution_conflict` with no further write.

#### Scenario: Scan answer that proves nothing

- **GIVEN** the key scan before a stock create answering anything other than a 200 from the built-in `InvenTreeBarcode` plugin naming one stock item, or a 400 "No match found for barcode data" with `plugin` "None" and no model key, such as a 5xx, a match by another plugin, or a body naming several model kinds
- **WHEN** it is classified
- **THEN** the read fails as `attribution_unreadable`, no create or link is sent, and the line waits for an explicit recovery.

### Requirement: Every unsettled link can make progress

An unknown link SHALL offer one recovery whenever its run has no queued or running request:

- `verify_effect`, unless the latest recorded read-back found no owner and came after the latest link and after any item read that stopped a resend. An unreadable reply is recorded and doesn't count as finding no owner; a lost reply isn't recorded, so the earlier read-back stands;
- then `resend_link`, while its one resend is unused, no item read has stopped it, its stock line is confirmed and nothing else is unknown. The resend's own item read can still stop it;
- otherwise `settle_without_link`.

Settling SHALL send no write, SHALL scan the key once more, and only on a scan finding no owner SHALL settle the link as `link_not_attributed`.

#### Scenario: Resent link lost again

- **GIVEN** a link and its one resend both lost, and a read-back after the resend that finds no owner
- **WHEN** the operator chooses a recovery
- **THEN** `settle_without_link` is offered, and once its fresh scan finds no owner the run settles as `settled_incomplete` with the stock confirmed and the item named as not linked.

#### Scenario: Settle chosen in the app

- **GIVEN** a link and its one resend both lost, and `settle_without_link` chosen in the app
- **WHEN** the runner takes the queued request, the writer check passes and the fresh scan finds no owner
- **THEN** the request is claimed, no link is sent, the run settles as `settled_incomplete`, and its source is free.

#### Scenario: Label stops the resend

- **GIVEN** a lost link, a resend stopped because the item now carries another barcode, and a later read-back that finds no owner
- **WHEN** the operator chooses a recovery
- **THEN** `settle_without_link` is offered rather than another resend.

#### Scenario: Stock line found changed

- **GIVEN** a lost link with `resend_link` offered, and a verification of its stock line that finds its quantity changed or can't read it
- **WHEN** the operator next chooses a recovery
- **THEN** `resend_link` is still offered, beside the stock line's own verification, and the resend links the item when its read finds it unkeyed.

#### Scenario: Link never sent after the lot changed

- **GIVEN** a run stopped between its stock create and the link, and a verification of the stock line that finds its quantity changed
- **WHEN** the operator resumes the link
- **THEN** it is offered and sends, and a link whose item read says the item is gone settles as `link_item_missing` instead of being offered again.

#### Scenario: Key on another item at settle

- **GIVEN** `settle_without_link` selected and a scan that finds the key on another item
- **WHEN** apply runs the settle
- **THEN** the link settles as `attribution_conflict`.

#### Scenario: Link landed before the settle

- **GIVEN** `settle_without_link` selected for a link whose lost send has since landed on the line's item
- **WHEN** apply runs the settle
- **THEN** its scan confirms the link and nothing is settled as unlinked.

#### Scenario: Unreadable scan at settle

- **GIVEN** `settle_without_link` selected and a scan that InvenTree answers unreadably
- **WHEN** apply runs the settle
- **THEN** the link stays unknown and offers `verify_effect`.

### Requirement: Apply real response shapes

A create's own reply SHALL confirm it only when it is HTTP 201 in the shape InvenTree 1.7.8 was recorded answering, names one primary key and matches the fields the plan sent:

- a stock create answers with a one-element list;
- quantities compare as decimals, whole numbers as text, and a sent `model_type` of `part` as `part.part`;
- every approved tag is present in any case, and other valid tags are allowed;
- a company sent with a logo shows an image, whose content isn't checked;
- `copy_category_parameters` and fields the plan didn't send aren't compared.

Any other reply SHALL leave the effect unknown with every trustworthy primary key retained.

#### Scenario: Stock create answered as a list

- **GIVEN** a stock create for quantity `5` answered HTTP 201 with `[{"pk": 812, "part": 41, "quantity": 5.0, "location": 7, ...}]`
- **WHEN** the response is decoded
- **THEN** the create is confirmed with PK 812.

#### Scenario: Several rows returned

- **GIVEN** a stock create answered with two elements
- **WHEN** the response is decoded
- **THEN** the effect is unknown, both PKs are kept as attributed, and dependent steps are not sent.

### Requirement: Apply real stock attachments

Stock attachments SHALL be uploaded through the shared attachment endpoint with `model_type` `stockitem` and the confirmed stock PK. They SHALL be confirmed as Part attachments are: the retained remote PK, its metadata and downloaded bytes matching the approved version's digest. An upload whose response is lost before its PK is retained SHALL stay unknown until the operator answers for it, and never be uploaded again.

#### Scenario: Stock photo attached

- **GIVEN** a confirmed stock item and an approved stock image
- **WHEN** its attachment applies
- **THEN** one multipart POST to `/api/attachment/` names `stockitem` and the item's PK, and the effect is confirmed only after the downloaded bytes match the approved digest.

#### Scenario: Upload response lost

- **GIVEN** a stock attachment upload whose response is lost before a PK is retained
- **WHEN** recovery is offered
- **THEN** no upload is offered again, and the Added view names the file and the stock item to look on in InvenTree, and takes the operator's answer.

#### Scenario: Stock line found changed before its photo

- **GIVEN** a stock attachment not yet sent, whose stock line a verification finds `missing_or_changed` because someone used the lot
- **WHEN** the operator verifies the line again and the lot is still changed
- **THEN** the photo isn't sent and no resume is offered for it unless a later verification finds the lot as created, and the run settles `settled_incomplete`.

### Requirement: A record proven deleted takes no more writes

Once InvenTree answers one of a `bench-effects-plan` run's effect reads or checks with the deleted-record 404 for a Part, stock item, manufacturer Part or location, the run SHALL send no unsent effect that is written to that record or names it, offer no resume for it, and show the effect as never to be sent. One unsent effect keeps its offer: a stock line's barcode link, which reads the item first, settles as `link_item_missing` and sends nothing. A Part this run created SHALL stay confirmed but be shown as deleted, not ready, and a later round SHALL NOT reuse it. An effect already sent, with one known primary key, SHALL still be verifiable until it settles as a conflict. A confirmed effect written to a Part or stock item so proven deleted SHALL stay confirmed, and be shown as written to a record since found deleted. Each parameter, manufacturer, supplier and stock create on a Part this run created SHALL be sent only after a read, made since the run's previous write, finds that Part, and a supplier only after such a read also finds its manufacturer Part on it.

#### Scenario: Created Part deleted with effects unsent

- **GIVEN** a run that created a Part and left its attachment unknown, with the Part's parameter, image and stock never sent, and someone deletes the Part
- **WHEN** the operator verifies the attachment and it settles as `attachment_parent_missing`
- **THEN** the parameter, image and stock are never sent and offer no resume, the Part reads as deleted rather than ready, the run settles `settled_incomplete`, and a later round of the source on another Part is accepted.

#### Scenario: Created Part deleted before its next record

- **GIVEN** a run that created a Part, whose parameter, manufacturer, supplier or stock create is next
- **WHEN** someone deletes the Part before the read that precedes that create
- **THEN** neither that create nor any later write to the Part is sent, and the run settles `settled_incomplete`.

#### Scenario: Parent of a new location deleted

- **GIVEN** a run that is to make a location inside an existing one, with stock placed in it, and someone deletes the existing location
- **WHEN** the read before that create answers the deleted-record 404
- **THEN** neither the location nor its stock is ever sent, neither offers a resume, and the run's other writes can still be resumed.

#### Scenario: Part deleted between the last read and a parameter's create

- **GIVEN** a run whose read has just found its new Part, and someone deletes that Part before the parameter is sent
- **WHEN** InvenTree stores the parameter, and the next read answers the deleted-record 404
- **THEN** the parameter stays confirmed, is shown as written to a Part since found deleted, and nothing more is sent to that Part.

#### Scenario: Manufacturer Part deleted before its supplier

- **GIVEN** a run that created a Part and its manufacturer Part, and someone deletes the manufacturer Part
- **WHEN** the supplier Part that names it is next
- **THEN** the supplier Part is never sent, and the stock on the Part can still be resumed.

#### Scenario: One of two Parts deleted

- **GIVEN** a run that created two Parts, one of which is proven deleted
- **WHEN** the operator resumes the other Part's unsent effects
- **THEN** they are sent and confirmed.

#### Scenario: Stock item deleted with a photo unsent

- **GIVEN** a stock item proven deleted by the check of one of its photos
- **WHEN** the operator opens the run
- **THEN** its other, unsent photo offers no resume and is never uploaded.

### Requirement: Apply stock tags after create

A stock line's tags SHALL be set by one tags update after its barcode link is confirmed. The update SHALL be confirmed only when a read of the item with tags shows the planned tags as a set, ignoring order and case, never by the update's response alone. A lost update SHALL stay unknown until that read. A read showing no tags SHALL offer a resend of the update alone, because a late commit of the first update sets the same tags.

#### Scenario: Tags confirmed by read-back

- **GIVEN** a confirmed, linked stock item and planned tags `NOS` and `nsn:5961-00-123-4567`
- **WHEN** the tags step applies
- **THEN** one update is sent, a read of the item with tags shows both, and the step is confirmed.

#### Scenario: Tag already held in another case

- **GIVEN** planned tags `NOS`, on a server that already holds the tag `nos`
- **WHEN** the tags step applies and the read shows `nos`
- **THEN** the step is confirmed, not settled as `tags_conflict`.

#### Scenario: Tags update lost

- **GIVEN** a tags update whose response is lost
- **WHEN** the operator selects `verify_effect`
- **THEN** a read showing both tags confirms it; a read showing no tags offers a resend of the tags update alone, confirmed by a further read; any other set settles as `tags_conflict` with no further write.

### Requirement: Effects on a deleted record under the fifth version

InvenTree's deleted-record 404 for a stock item SHALL settle an unknown tags update on it as `own_record_missing`. A tags update never sent SHALL be withheld for good, with no conflict.

#### Scenario: Stock item deleted after its tags update was sent

- **GIVEN** a tags update left unknown, whose stock item someone then deletes
- **WHEN** the operator selects `verify_effect` or `resend_tags`
- **THEN** the step settles as `own_record_missing`, nothing more is sent, and a later round of the same source is accepted.

#### Scenario: Stock item deleted before its tags update

- **GIVEN** a confirmed, linked stock item whose tags update has not been sent, and which someone deletes
- **WHEN** the tags step applies
- **THEN** no update is sent, no conflict is recorded, and the step offers no resume.

#### Scenario: Stock item deleted after its tags were confirmed

- **GIVEN** a confirmed tags step, whose stock item someone then deletes
- **WHEN** the operator verifies it
- **THEN** the step stays confirmed and is shown as written to a record since found deleted.

#### Scenario: Stock create with details left unknown

- **GIVEN** a stock create that carried a batch, packaging and price, left unknown with its PK, whose item someone deletes
- **WHEN** the operator verifies it
- **THEN** it settles as `own_record_missing`, and its link, tags and photos are never sent.

### Requirement: Apply what a settled create rules out

A create that was refused, answered as not made or stopped by a conflict before it was sent, and a record kept as found, SHALL rule out every unsent step that needs it, however far on. A step so ruled out SHALL never be sent or offered. Its result SHALL say why, and SHALL NOT say it is waiting.

#### Scenario: Refused Part on the fourth version

- **GIVEN** a run whose Part create InvenTree refuses, with a parameter, stock and a stock photo that need it
- **WHEN** the run is read
- **THEN** all three say the Part was never made, none offers a resume, and another Part's steps are applied.

#### Scenario: Supplier part of a manufacturer part never added

- **GIVEN** a new manufacturer part on existing Part RES-0144 that was refused, stopped by a conflict or answered as not made, and a new supplier part of it
- **WHEN** the run is read
- **THEN** the supplier part says its manufacturer part was never added, offers no resume, and the lot's stock is still added.

#### Scenario: Supplier part of a manufacturer part the operator found

- **GIVEN** a new manufacturer part whose reply was lost, and a new supplier part of it
- **WHEN** the operator names the record InvenTree made, and it equals what was sent
- **THEN** the supplier part can be resumed and is created on that record.

### Requirement: Apply stock notes as their own record

A stock line's notes SHALL be created as one titled note record on the stock item the run made, after that item is confirmed. The stock create itself SHALL carry no notes. The note SHALL show the approved text in InvenTree with its characters, lines and paragraphs kept, and SHALL be confirmed only when the reply, or a read of the note the operator names after a lost reply, shows a note on that item with the title and content that were sent.

#### Scenario: Notes saved with the stock

- **GIVEN** an approved stock line with the notes `Quantity is approximate.`, a blank line and `Leads < 5 mm & bent`
- **WHEN** the run applies it
- **THEN** the stock item is created without notes, one note on it shows those two paragraphs with the same characters, and Changes shows both as applied.

#### Scenario: Line without notes

- **GIVEN** an approved stock line with no notes
- **WHEN** the run applies it
- **THEN** no note request is sent.
