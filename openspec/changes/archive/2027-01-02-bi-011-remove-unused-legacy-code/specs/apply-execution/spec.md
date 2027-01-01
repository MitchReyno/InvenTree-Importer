## MODIFIED Requirements

### Requirement: Apply unknown outcomes block further creates

An unknown create SHALL block its sibling operations, earlier recovery selections, later rounds for the same source and any further create attempt, until a check or the operator's answer settles it. No stock, Part or record SHALL be adopted by searching for a matching payload, name or barcode. A run MAY look up only its own exact keys, and a key scan SHALL never confirm or adopt a stock create whose own response gave no primary key.

#### Scenario: Unknown create in round A

- **GIVEN** lot A's stock create is unknown
- **WHEN** recovery of A's untouched operations or a round for lot B is requested
- **THEN** both are refused and no request is sent.

#### Scenario: Lost create is not adopted by its key

- **GIVEN** a `/4` stock create whose response was lost before any primary key was retained
- **WHEN** recovery is requested
- **THEN** the create blocks as above until the operator answers for it, and no barcode scan is offered as a way to adopt it, because the key is linked only after a confirmed create.

#### Scenario: Exact keys a run may look up

- **GIVEN** a stock barcode link whose result is unknown
- **WHEN** its result is checked
- **THEN** the link is confirmed by scanning its `bi1:` key as "Apply real stock attribution" describes, and nothing else is looked up.

### Requirement: Apply single physical writer

Before any of a run's requests, the supervisor SHALL hold a non-expiring host-level claim and the writer SHALL hold a dedicated, never-reconnected PostgreSQL advisory connection for the deployment. A replacement writer MUST NOT start until the supervisor has observed the original child exit, and no heartbeat, timeout or stale-process check SHALL release a claim. Checking an effect or attachment again SHALL hold both claims too, as any other request of its run does.

#### Scenario: Database connection lost

- **GIVEN** a physical child whose dedicated database connection drops while it survives
- **WHEN** another writer tries to start
- **THEN** the host claim refuses it until the original child is reaped, and the original sends no further request.

#### Scenario: Supervisor killed mid-request

- **GIVEN** a supervisor killed while its child's stock request is in flight
- **WHEN** apply is attempted again
- **THEN** the claim is still held and exactly one stock record exists.

#### Scenario: Read-only verification beside the writer

- **GIVEN** a writer holding its target's host claim
- **WHEN** a check of an earlier run's effect or attachment on that target is dispatched to another writer
- **THEN** the claim refuses it before it sends any request of the run, and the check is offered again once its dispatch is settled.

### Requirement: Apply supported capability scope

The executor SHALL apply only plans whose version, build and capability match a qualified capability:

- the owned-fake capabilities `owned-fake-effects/4` and `owned-fake-effects/5`;
- the designated-server capabilities `inventree-effects/1` and `inventree-effects/2`.

A `bench-effects-plan/4` plan SHALL run only under `owned-fake-effects/4` or `inventree-effects/1`. A `bench-effects-plan/5` plan SHALL run only under `owned-fake-effects/5` or `inventree-effects/2`. A target SHALL have at most one deployment, and so SHALL an origin. Plans with unknown fields, a changed build, invalid scalars or an unsupported capability SHALL be refused before reservation. A retained one SHALL be refused before any request except the reads of the designated server's version and its writer's identity.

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

- **GIVEN** a runner with `owned-fake-effects/4` and a batch with a new-location draft
- **WHEN** a lot using that location is prepared and applied
- **THEN** the location is created and the lot's stock uses it.

#### Scenario: Add stock under the third effects version

- **GIVEN** a runner deployment with `owned-fake-effects/4` and a `bench-effects-plan/4` plan that sets an existing Part's image, creates stock and attaches its stock image
- **WHEN** it applies
- **THEN** all three effects run under that runner, which is the target's only writer.

#### Scenario: Owned fake on the current version

- **GIVEN** a new `pnpm dev` mock namespace
- **WHEN** development setup provisions it
- **THEN** its only deployment runs build `bench-effects/5` with `owned-fake-effects/5`, the fake answers as InvenTree 1.7.8, the API is given only the fake's reader token, and only the apply runner writes with the writer token, which the namespace's private `app.json` and runner configuration hold.

#### Scenario: Earlier plan against a designated server

- **GIVEN** a `designated-inventree` deployment with `inventree-effects/1`
- **WHEN** a plan of any version before `/4` is reserved for it
- **THEN** reservation refuses the plan as unsupported and nothing is sent.

#### Scenario: Stock details need the fifth version

- **GIVEN** a deployment with `inventree-effects/1` and a lot with a confirmed batch
- **WHEN** the lot is prepared
- **THEN** preparation reports that stock details need a newer capability, and the lot can't be approved with its batch dropped.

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

- **GIVEN** a `/4` stock item proven deleted by the check of one of its photos
- **WHEN** the operator opens the run
- **THEN** its other, unsent photo offers no resume and is never uploaded.

### Requirement: An effect on a deleted record settles

A verification of an unknown effect with one known primary key SHALL confirm it if its own record reads back as sent, whatever happened to its Part or stock item. InvenTree's deleted-record 404 for its own record, or for a Part image's Part, SHALL settle it as "Reasons a deleted record settles with" says. Any other answer to these proving reads SHALL leave the effect unknown and verifiable. No outcome SHALL send anything, and a confirmed effect SHALL stay confirmed.

#### Scenario: Stock item deleted

- **GIVEN** a stock attachment left unknown with its PK, whose stock item someone deletes and whose own record is gone too
- **WHEN** the operator verifies it
- **THEN** the attachment's and the item's reads both answer their deleted-record 404, the attachment settles as `attachment_parent_missing`, the run is no longer blocked, and nothing is uploaded again.

#### Scenario: Part deleted

- **GIVEN** a Part image, gaps fill or Part attachment left unknown with its PK, whose Part someone deletes, with any attachment or parameter it made
- **WHEN** the operator verifies it
- **THEN** it settles as `part_missing` or `attachment_parent_missing`, nothing is sent again, and a later round of the same source is accepted.

#### Scenario: Only the effect's own record deleted

- **GIVEN** a record create, attachment, datasheet or parameter fill left unknown with its PK, whose own record someone deletes while its Part or stock item remains
- **WHEN** the operator verifies it
- **THEN** it settles as `own_record_missing`, nothing is sent again, the run's writes that don't need that record can still be resumed, and a later round of the same source is accepted.

#### Scenario: Own record unreadable

- **GIVEN** an attachment, datasheet or parameter fill left unknown with its PK, whose Part or stock item someone deletes
- **WHEN** the operator verifies it and the read of its own record answers 401, 403 or 503, loses its reply, or answers a 404 that doesn't name that deleted record
- **THEN** it stays unknown with `verify_effect` offered, and settles on a later verification whose read of its own record answers its deleted-record 404.

#### Scenario: Own record reads back as sent

- **GIVEN** an attachment, datasheet or new parameter left unknown with its PK, which InvenTree stored after its Part was deleted, or a stock attachment that outlived its deleted item
- **WHEN** the operator verifies it and its own record reads back as sent
- **THEN** it is confirmed, no conflict is recorded, and nothing is sent again.

#### Scenario: Own record changed after its Part was deleted

- **GIVEN** an attachment, datasheet or parameter fill left unknown with its PK, which InvenTree stored after its Part was deleted and has since been changed
- **WHEN** the operator verifies it
- **THEN** it stays unknown with `verify_effect` offered, and settles when the operator keeps the record as it is, or on a verification after that record is deleted too.

#### Scenario: Created Part already inspected as missing

- **GIVEN** a Part image left unknown on a Part this run created, whose create a verification has since found missing
- **WHEN** the operator verifies the image
- **THEN** apply reads the Part the image was sent to, and the image settles as `part_missing`.

#### Scenario: Record unreadable

- **GIVEN** a stock attachment left unknown whose item read answers 401, 403 or 503, loses its reply, or answers a 404 that doesn't name the deleted item
- **WHEN** the operator verifies it
- **THEN** it stays unknown, and `verify_effect` is still offered.

### Requirement: Apply values InvenTree rewrites

A create, a check and an answer SHALL compare a record with what InvenTree makes of the values sent. An item sent with no location SHALL match in any location, a checkbox value SHALL match the `True` or `False` InvenTree reads it as, and a tag SHALL match in any case. The result SHALL say where InvenTree has an added item whose lot gave no location. Every other sent value SHALL match as it was sent.

#### Scenario: Part with a default location

- **GIVEN** a lot with no location, whose Part has a default location in InvenTree
- **WHEN** its stock is created
- **THEN** the create is confirmed by its own reply, and the result names the location InvenTree put the item in.

#### Scenario: Lost item in the default location

- **GIVEN** the same lot, whose create lost its reply
- **WHEN** the operator says nothing was made
- **THEN** the item in the Part's default location contradicts the answer, and can be named as the record.
