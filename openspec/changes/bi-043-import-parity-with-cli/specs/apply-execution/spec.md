## MODIFIED Requirements

### Requirement: Apply supported capability scope

The executor SHALL apply only plans whose version, build and capability match a qualified capability:

- the owned-fake capabilities `owned-fake-stock/1`, `owned-fake-media/1`, `owned-fake-effects/1`, `owned-fake-effects/2`, `owned-fake-effects/3` or `owned-fake-effects/4`;
- the owned-fake capability `owned-fake-effects/5`;
- the designated-server capabilities `inventree-effects/1` and `inventree-effects/2`.

A `bench-effects-plan/4` plan SHALL run only under `owned-fake-effects/4` or `inventree-effects/1`. A `bench-effects-plan/5` plan SHALL run only under `owned-fake-effects/5` or `inventree-effects/2`. No plan before `/4` SHALL run against a designated server. Plans with unknown fields, a changed build, invalid scalars or an unsupported capability SHALL be refused before reservation. A retained one SHALL be refused before any request except the designated writer's identity read.

#### Scenario: Unsupported plan

- **GIVEN** retained plan bytes with an unknown field, a changed build or an unsupported capability
- **WHEN** apply starts
- **THEN** it refuses before any HTTP request except the designated writer's identity read.

#### Scenario: Record drafts without the record-creation capability

- **GIVEN** a batch with a new-location draft and a deployment with none of `owned-fake-effects/2` to `/5` or `inventree-effects/1` or `/2`
- **WHEN** a lot using that location is prepared
- **THEN** preparation reports `record_creation_unavailable` and nothing is created.

#### Scenario: Switch waits for retained runs

- **GIVEN** a retained `bench-effects-plan/2` run that is queued, that is settled incomplete with `resume_effect` or `repair_attachment` offered, or that is recovery-required with unsent work its verification would unlock
- **WHEN** the operator activates the `/3` deployment
- **THEN** new earlier-version approvals are fenced under the target lock, and activation is refused until that run settles on its own runner, so one writer holds the target.

#### Scenario: Writer still stopping

- **GIVEN** a `bench-effects-plan/2` run whose authorized request is still open after cancellation was requested
- **WHEN** the operator activates the `/3` deployment
- **THEN** activation waits until the earlier writer's child exit is confirmed, whatever the run's projected state.

#### Scenario: Irrecoverably uncertain run at the switch

- **GIVEN** a `bench-effects-plan/2` run left recovery-required with no attributable remote record, whose child exit is confirmed
- **WHEN** the operator activates the `/3` deployment
- **THEN** the run is retired with its journal and contribution-history block kept and its write authority revoked, and activation proceeds.

#### Scenario: Verification alone doesn't block the switch

- **GIVEN** a settled or recovery-required `bench-effects-plan/2` run that offers only `verify_effect` (a single attributed PK) and has no unsent work the verification would unlock, with its child exit confirmed
- **WHEN** the operator activates the `/3` deployment
- **THEN** activation proceeds, and the verification stays available through the verify-only runner.

#### Scenario: Verifying an earlier run after the switch

- **GIVEN** a completed `bench-effects-plan/2` run that offers `verify_effect`, on a target now served by the `/3` deployment
- **WHEN** the operator asks to verify it
- **THEN** a read-only verification entry point, keeping the run's original build and journal bindings and holding no writer claim, performs the check, and no earlier-version write can be dispatched.

#### Scenario: Part image effects on an older capability

- **GIVEN** a deployment with `owned-fake-effects/2` and a lot whose confirmed Part image targets an existing Part
- **WHEN** the lot is prepared
- **THEN** preparation reports that the Part image effect is unavailable, and retained `bench-effects-plan/2` plans still apply.

#### Scenario: New location under the third effects version

- **GIVEN** a runner with only `owned-fake-effects/3` and a batch with a new-location draft
- **WHEN** a lot using that location is prepared and applied
- **THEN** the location is created and the lot's stock uses it.

#### Scenario: Add stock under the third effects version

- **GIVEN** a `/3` runner deployment with `owned-fake-effects/3` and `owned-fake-media/1`, activated after every retained `/2` run settled, and a `bench-effects-plan/3` plan that sets an existing Part's image, creates stock and attaches its stock image
- **WHEN** it applies
- **THEN** all three effects run under the `/3` runner, which is the target's only writer.

#### Scenario: Owned fake on the current version

- **GIVEN** a new `pnpm dev` mock namespace
- **WHEN** development setup provisions it
- **THEN** its only deployment runs build `bench-effects/5` with `owned-fake-effects/5`, the fake answers as InvenTree 1.5.0, the API is given only the fake's reader token, and only the apply runner writes with the writer token, which the namespace's private `app.json` and runner configuration hold.

#### Scenario: Earlier plan against a designated server

- **GIVEN** a `designated-inventree` deployment with `inventree-effects/1`
- **WHEN** a `bench-effects-plan/3` plan is reserved for it
- **THEN** reservation refuses with `unsupported_capability` and nothing is sent.

#### Scenario: Stock details need the fifth version

- **GIVEN** a deployment with `inventree-effects/1` and a lot with a confirmed batch
- **WHEN** the lot is prepared
- **THEN** preparation reports that stock details need a newer capability, and the lot can't be approved with its batch dropped.

## ADDED Requirements

### Requirement: Apply stock tags after create

Under `bench-effects-plan/5`, a stock line's tags SHALL be set by one tags update after its barcode link is confirmed. The update SHALL be confirmed only when a read of the item with tags shows the planned tags as a set, ignoring order and case, never by the update's response alone. A lost update SHALL stay unknown until that read. A read showing no tags SHALL offer a resend of the update alone, because a late commit of the first update sets the same tags.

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

### Requirement: Stock tags are read before each update

Each update SHALL follow its own read of the item with tags, since an update replaces every tag the item holds. When that read shows tags other than the planned set, or any tag before the first update, the step SHALL settle as `tags_conflict` with nothing sent.

#### Scenario: Tags added by someone else first

- **GIVEN** a confirmed, linked stock item whose tags update has not been sent, and which someone tagged `spares` in InvenTree
- **WHEN** the tags step applies
- **THEN** no update is sent, the step settles as `tags_conflict`, and the item keeps `spares`.

### Requirement: Effects on a deleted record under the fifth version

Under `bench-effects-plan/5`, an effect on a deleted record SHALL settle, be withheld or stay confirmed as under `/4`. InvenTree's deleted-record 404 for a stock item SHALL settle an unknown tags update on it as `own_record_missing`. A tags update never sent SHALL be withheld for good, with no conflict.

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

### Requirement: Apply catalogue creates

Category, parameter template, category-template link and manufacturer creates SHALL follow the effect certainty rules for record creates. An unknown catalogue create SHALL block every effect that depends on it, and SHALL never be adopted by searching for its name. A refused create SHALL stay unknown, name the field InvenTree refused, and link to its draft.

#### Scenario: Category create lost

- **GIVEN** a category create whose response is lost before a primary key is retained
- **WHEN** the run continues
- **THEN** the Parts in that category are not created, the category stays unknown, and no search by name is offered.

#### Scenario: Template units refused

- **GIVEN** a template draft whose units InvenTree rejects
- **WHEN** it applies
- **THEN** nothing is created, and the create stays unknown with its result naming `units` as the refused field
- **AND** the Added view links to the draft, and the Parts using the template are not created.

#### Scenario: Created category deleted before its Part

- **GIVEN** a run created a category, and someone deletes it in InvenTree before the Part's create
- **WHEN** the run reads the category for the Part
- **THEN** the Part and everything that needs it are ruled out and nothing is sent for them, and the category's create stays confirmed.

### Requirement: Apply expected-state changes on existing Parts

A change to an existing Part's parameter value, a new manufacturer part or supplier part on an existing Part, and a datasheet on an existing manufacturer part SHALL each re-read the state they expect immediately before the write. The write SHALL be sent only when the re-read matches; otherwise it is recorded as a conflict against that read, nothing is sent, no recovery is offered, and the run's other steps continue.

#### Scenario: Parameter changed in InvenTree after approval

- **GIVEN** an approved change of Tolerance from `5%` to `1%`, and InvenTree now reads `2%`
- **WHEN** the step applies
- **THEN** no update is sent, the step settles as `existing_value_changed` naming the read, and the Added view links to the Part in InvenTree.

#### Scenario: Supplier part added since approval

- **GIVEN** an approved new supplier part from Mouser on existing Part RES-0144, and InvenTree now lists a Mouser supplier part for it
- **WHEN** the step applies
- **THEN** no create is sent and the step settles as a conflict naming the existing supplier part.

#### Scenario: Supplier part InvenTree would no longer take

- **GIVEN** an approved new supplier part from Mouser on existing Part RES-0144, and since then Mouser is no longer a supplier in InvenTree, or the Part is no longer purchaseable
- **WHEN** the step applies
- **THEN** no create is sent, the step settles as a conflict naming which it was, and the lot's stock is still added.

### Requirement: Apply generated provenance attachments

A provenance attachment SHALL be generated during the run from its sealed basis and the run's confirmed primary keys, as canonical JSON whose bytes depend on nothing else. Its digest SHALL be committed in the upload's intent before the upload is sent. It SHALL be confirmed as other attachments are, by downloaded bytes matching that digest. It SHALL be uploaded only after the record it describes is confirmed. A record whose create is unknown SHALL get no provenance attachment.

#### Scenario: Provenance for a new Part

- **GIVEN** a confirmed new Part and its sealed provenance basis
- **WHEN** its provenance step applies
- **THEN** one attachment named `provenance-<batch>-part-<pk>-<digest>.json`, commented `Import provenance`, is uploaded, and it is confirmed when the downloaded bytes match the committed digest.

#### Scenario: Regenerated after a crash

- **GIVEN** a provenance upload proven not sent before a crash
- **WHEN** the operator resumes it
- **THEN** the regenerated bytes have the same digest as the committed intent, and a different digest refuses the resume with `generated_bytes_changed`.
