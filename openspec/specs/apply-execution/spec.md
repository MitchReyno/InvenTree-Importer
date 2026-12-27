# apply-execution Specification

## Purpose

Apply an approved plan through one supervised writer that journals a committed intent before every actual request, sends each request at most once, keeps uncertain outcomes uncertain, and recovers only under the original run. Results report what is known, never what was hoped for.

## Requirements

### Requirement: Apply supported capability scope

The executor SHALL apply only plans whose version, build and capability match a qualified capability:

- the owned-fake capabilities `owned-fake-stock/1`, `owned-fake-media/1`, `owned-fake-effects/1`, `owned-fake-effects/2`, `owned-fake-effects/3` or `owned-fake-effects/4`;
- the designated-server capability `inventree-effects/1`.

A `bench-effects-plan/4` plan SHALL run only under `owned-fake-effects/4` or `inventree-effects/1`, and no earlier plan version SHALL run against a designated server. Plans with unknown fields, a changed build, invalid scalars or an unsupported capability SHALL be refused before reservation. A retained one SHALL be refused before any request except the designated writer's identity read.

#### Scenario: Unsupported plan

- **GIVEN** retained plan bytes with an unknown field, a changed build or an unsupported capability
- **WHEN** apply starts
- **THEN** it refuses before any HTTP request except the designated writer's identity read.

#### Scenario: Record drafts without the record-creation capability

- **GIVEN** a batch with a new-location draft and a deployment with none of `owned-fake-effects/2`, `/3`, `/4` or `inventree-effects/1`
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
- **THEN** its only deployment runs build `bench-effects/4` with `owned-fake-effects/4`, the fake answers as InvenTree 1.5.0, the API is given only the fake's reader token, and only the apply runner writes with the writer token, which the namespace's private `app.json` and runner configuration hold.

#### Scenario: Earlier plan against a designated server

- **GIVEN** a `designated-inventree` deployment with `inventree-effects/1`
- **WHEN** a `bench-effects-plan/3` plan is reserved for it
- **THEN** reservation refuses with `unsupported_capability` and nothing is sent.

### Requirement: Apply launch is explicit and separate

Physical apply SHALL start only from the explicit runner process after a durable start command for an approved run. Approval, web startup, module import, migrations and scheduler acknowledgement or recovery MUST NOT start a physical writer.

#### Scenario: Approval before dispatch

- **GIVEN** an accepted approval
- **WHEN** no start command has been sent
- **THEN** the run reports dispatch `not_requested` and the target has received no request.

#### Scenario: Scheduler recovery of a claimed dispatch

- **GIVEN** a run whose dispatch was already claimed
- **WHEN** the scheduler recovers that workflow
- **THEN** no new physical writer is started and the run is reported from its journal.

#### Scenario: Database lost as apply ends

- **GIVEN** a claimed dispatch whose apply has ended
- **WHEN** the intake database is unreachable as the runner settles the dispatch
- **THEN** the runner tries again until the database returns, launches nothing more, settles the dispatch from the journal and releases the source if the journal is settled.

### Requirement: Apply single physical writer

Before any of a run's requests, the supervisor SHALL hold a non-expiring host-level claim and the writer SHALL hold a dedicated, never-reconnected PostgreSQL advisory connection for the deployment. A replacement writer MUST NOT start until the supervisor has observed the original child exit, and no heartbeat, timeout or stale-process check SHALL release a claim. The read-only verification entry point for an earlier run is exempt: it holds no writer claim, sends only reads, journals each read intent before sending it, and can't dispatch a mutation; every mutation-capable path keeps both claims.

#### Scenario: Database connection lost

- **GIVEN** a physical child whose dedicated database connection drops while it survives
- **WHEN** another writer tries to start
- **THEN** the host claim refuses it until the original child is reaped, and the original sends no further request.

#### Scenario: Supervisor killed mid-request

- **GIVEN** a supervisor killed while its child's stock request is in flight
- **WHEN** apply is attempted again
- **THEN** the claim is still held and exactly one stock record exists.

#### Scenario: Read-only verification beside the writer

- **GIVEN** the `/3` writer holding its claims
- **WHEN** an earlier run's `verify_attachment` runs through the read-only entry point
- **THEN** it journals and sends only its read, takes no writer claim, and the `/3` writer's claims are unchanged.

### Requirement: Apply external activation gate

Every mutation SHALL require a matching private activation record held outside the application database and its backups, and a durable witness written after the intent commits and before the request is sent. Missing, disabled, corrupt or mismatched external state, or a retained witness without a surviving intent, SHALL block apply, including the first writer.

#### Scenario: Restored database without later history

- **GIVEN** a database backup taken before a fake stock create, then restored
- **WHEN** apply is attempted under fresh run or source IDs
- **THEN** the surviving witness blocks it and no replacement stock is created.

#### Scenario: Activation missing

- **GIVEN** a deployment with no external activation record
- **WHEN** apply starts
- **THEN** it refuses before any of the run's requests.

### Requirement: Apply one committed intent per actual request

Each of a run's target requests, including precondition reads, verification reads and transfers, SHALL have its own committed request intent before it is sent. On a designated server, the writer's identity read that the runner sends before it claims a dispatch isn't one of the run's requests: it changes nothing, and needs no writer claim, activation or intent. The transport SHALL make exactly one HTTP request per intent, with no implicit retry, redirect following or connection reuse, and with five-second transport and body deadlines. Record responses SHALL be bounded at 64 KiB; attachment downloads are bounded at the 20 MiB media maximum plus an 8 KiB frame.

#### Scenario: HTTP 421

- **GIVEN** a target that answers a create with HTTP 421
- **WHEN** one authorized create is sent
- **THEN** exactly one POST reaches the target.

#### Scenario: Lost intent acknowledgement

- **GIVEN** a stock intent whose COMMIT acknowledgement is lost
- **WHEN** apply continues
- **THEN** zero POSTs are sent and the operation is unknown.

### Requirement: Apply effect certainty

Each operation SHALL report certainty `none`, `confirmed` or `unknown`, separately from its state, and only a complete matching success response SHALL confirm a create. An intent without a result, a lost, redirected or malformed response, or an error status alone SHALL leave the effect unknown, while every trustworthy returned PK SHALL still be retained.

#### Scenario: Accepted create, lost response

- **GIVEN** a target that creates stock and then drops the response
- **WHEN** the run settles
- **THEN** the stock operation is unknown, exactly one POST was sent, and no matching-looking record is adopted as its output.

#### Scenario: Malformed response with a PK

- **GIVEN** a create response with a valid PK but missing fields
- **WHEN** it is checkpointed
- **THEN** the PK is retained as attributed, the operation stays unknown, and it can be confirmed only by an explicit check of that output.

#### Scenario: Known refusal before dispatch

- **GIVEN** a request refused locally before it was sent
- **WHEN** it is checkpointed
- **THEN** it records `proven_not_sent` with certainty `none`.

#### Scenario: Update interrupted before its result

- **GIVEN** an update of an existing record whose writer was killed after the intent committed and before a result was recorded
- **WHEN** the run is read
- **THEN** the effect is unknown and attributed to the record its intent names, `verify_effect` is offered, and the update is never sent again.

### Requirement: Apply unknown outcomes block further creates

An unknown create SHALL block its sibling operations, earlier recovery selections, later rounds for the same source and any further create attempt. No stock, Part or record SHALL be adopted by searching for a matching payload, name or barcode. A run MAY look up only its own exact keys: a `/4` link is confirmed by scanning its `bi1:` key as "Apply real stock attribution" describes, and an owned-fake stock attachment of a media or `/1`–`/3` plan is found by its artifact key. A key scan SHALL never confirm or adopt a stock create whose own response gave no primary key.

#### Scenario: Unknown create in round A

- **GIVEN** lot A's stock create is unknown
- **WHEN** recovery of A's untouched operations or a round for lot B is requested
- **THEN** both are refused and no request is sent.

#### Scenario: Lost create is not adopted by its key

- **GIVEN** a `/4` stock create whose response was lost before any primary key was retained
- **WHEN** recovery is requested
- **THEN** the create stays unknown and blocks as above, and no barcode scan is offered as a way to adopt it, because the key is linked only after a confirmed create.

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

- **GIVEN** a recovery of a `/4` effect that the runner has claimed
- **WHEN** cancellation is recorded before its next request is authorized
- **THEN** no further request is sent, the dispatch finishes, and the source is released unless a result is unknown.

### Requirement: Apply original-run recovery

Recovery SHALL be a selected action under the original run and approval: resume an operation never sent, verify a known output or attributed effect, verify or repair a selected attachment, resend a sent request whose plan version marks it resendable, or settle a link as unlinked. A request MAY be marked resendable only when a late commit of the first send leaves the same state as the resend, as for a stock barcode link. It SHALL be resent at most once, only after its own read shows no effect and no other effect of the run is unknown, and SHALL be confirmed by a further read, never by the resend's reply. Recovery MUST NOT create replacement stock, replenish consumed or deleted stock, upload a removed confirmed attachment again, or overlap a later run that holds the source.

#### Scenario: Resume proven-not-sent work

- **GIVEN** a run interrupted after a known local refusal before dispatch
- **WHEN** the operator selects recovery of that operation
- **THEN** it runs under the original run and approval, creating exactly one stock record.

#### Scenario: Verify consumed stock

- **GIVEN** confirmed stock that was later consumed or deleted
- **WHEN** it is verified
- **THEN** a receipt records the finding, the original effect is unchanged, and no create is offered.

#### Scenario: Overlapping repair

- **GIVEN** a later round holding the source
- **WHEN** repair of the earlier run is requested
- **THEN** it is refused until the source is released.

#### Scenario: Lost link commits late

- **GIVEN** a link whose response was lost, a scan showing no owner, and the operator's `resend_link`
- **WHEN** the first link commits before the resend arrives
- **THEN** InvenTree refuses the resend as already linked, the confirming scan names the created item, and the link is confirmed with one key on one item.

#### Scenario: Link resent once

- **GIVEN** a link that was resent once and whose read-back after the resend was lost
- **WHEN** the operator next chooses a recovery
- **THEN** `verify_effect` is offered for the link, and a further `resend_link` is refused.

#### Scenario: Resend that never reached the server

- **GIVEN** a resend whose link request was proven not sent
- **WHEN** the operator next chooses a recovery
- **THEN** the one resend is still unused and `resend_link` is offered again.

#### Scenario: Resend chosen in the app

- **GIVEN** a link whose response was lost, a read-back that found no owner, and `resend_link` chosen in the app
- **WHEN** the runner takes the queued request, the writer check passes, the item still has no key, the confirming scan names it, and every other operation and attachment in the run is confirmed
- **THEN** the request is claimed, the link is sent once more and confirmed on the created item, the run completes, and its source is free.

#### Scenario: Link choice the run no longer offers

- **GIVEN** a queued `resend_link` or `settle_without_link`, not cancelled, that its run no longer offers
- **WHEN** the runner takes it
- **THEN** nothing is sent and the request is settled as no longer offered rather than left queued; the source is released if no result of the run is unknown, and stays held otherwise.

### Requirement: Apply attachment confirmation

An attachment transfer SHALL be confirmed only when the downloaded bytes and hash match the approved artifact and its destination matches the approved stock or Part, and a lost acknowledgement SHALL stay unknown until that check. A Part attachment whose response was lost before its remote PK was retained can't be checked; it SHALL stay unknown with manual inspection offered, never another upload. Every supporting blob SHALL be checked before the first stock request, and an attachment failure SHALL NOT hide confirmed stock.

#### Scenario: Attachment fails after stock

- **GIVEN** confirmed stock and an attachment upload proven not sent
- **WHEN** the operator selects attachment repair
- **THEN** only the original attachment is transferred and no second stock POST is sent.

#### Scenario: Lost attachment acknowledgement

- **GIVEN** an attachment upload whose response is lost
- **WHEN** the run is read
- **THEN** the attachment is unknown and, when its remote record is attributed, only explicit hash-and-destination verification is offered, never a replacement upload.

#### Scenario: Datasheet lost before its PK

- **GIVEN** a datasheet attachment upload whose response was lost before its remote PK was retained
- **WHEN** the run is read
- **THEN** the attachment is unknown, manual inspection in InvenTree is offered, and no verification or replacement upload is.

### Requirement: Apply truthful run results

A run SHALL report its round, state, overall and per-operation certainty, dispatch state, confirmed and attributed stock IDs and allowed recovery actions from its retained journal. An interrupted physical owner SHALL make the run `recovery_required`, never permission to relaunch.

#### Scenario: Run vocabulary

- **GIVEN** any retained run
- **WHEN** it is read
- **THEN** its state is one of `queued`, `running`, `stopping`, `settled_complete`, `settled_incomplete` or `recovery_required`, and its certainty one of `none`, `confirmed`, `unknown` or `mixed`.

#### Scenario: Writer killed after a checkpoint

- **GIVEN** a physical child killed after committing a stock intent, or after committing its confirmed result
- **WHEN** the run is read after restart
- **THEN** the intent-only operation is unknown and never retried, and the confirmed one reports its original stock PK.

#### Scenario: Refused value

- **GIVEN** a supported effect whose latest create got HTTP 400 and has no attributed record
- **WHEN** the run is read
- **THEN** the effect is marked `rejected`, its certainty stays unknown and the run stays `recovery_required`.

#### Scenario: Permission error is not a rejection

- **GIVEN** a parameter create refused with a permission error
- **WHEN** the run is read
- **THEN** the effect is not marked `rejected`, and its certainty is unknown.

### Requirement: Apply real stock attribution

Under `bench-effects-plan/4`, each stock line SHALL run four separately committed steps: scan its own `bi1:` key and require it unowned, create the stock without a barcode, link the key to the confirmed item, and scan again. The link SHALL be confirmed only when a scan after it names exactly the created item. A key owned before the create SHALL stop the line and its dependants as `attribution_key_taken`.

#### Scenario: Attributed stock

- **GIVEN** a `/4` stock line whose key scan answers "No match found for barcode data"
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

### Requirement: Apply links only to unkeyed items

Every stock barcode link and resend SHALL first read the item, and SHALL send only when that read shows no barcode, because InvenTree replaces an item's existing barcode on link. A barcode added between that read and the link is still replaced. When this run has sent no link that could still commit, another barcode found there SHALL settle the step as `attribution_conflict`, and the run's own key as `attribution_key_unlinked`. Otherwise the step SHALL send nothing and wait for its read-back or verification.

#### Scenario: Item keyed before the link

- **GIVEN** a confirmed stock create whose item now carries another barcode, and no link of this run sent for it
- **WHEN** the link step runs
- **THEN** no link is sent, and the line settles as `attribution_conflict` naming the item.

#### Scenario: Item keyed after a lost link

- **GIVEN** a link whose response was lost, a read-back that found no owner, and another barcode put on the item before the operator's `resend_link`
- **WHEN** the resend reads the item
- **THEN** no link is sent, the link stays unknown rather than settling unwritten, and `verify_effect` is offered, so a late commit of the first link is confirmed by its read-back.

#### Scenario: Own key already on the item

- **GIVEN** a lost link that committed after the scan showed no owner, so the item now carries the run's own key
- **WHEN** the link step runs again
- **THEN** no link is sent, and the read-back scan confirms the item.

#### Scenario: Own key on the item with no link sent

- **GIVEN** a confirmed stock create whose item carries the run's own key, though this run sent no link for it
- **WHEN** the link step runs
- **THEN** no link is sent, and the line settles as `attribution_key_unlinked`, because something other than this run put the key there.

### Requirement: Every unsettled link can make progress

Under `bench-effects-plan/4`, an unknown link SHALL offer one recovery whenever its run has no queued or running request:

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

Under `bench-effects-plan/4`, a create's own reply SHALL confirm it only when it is HTTP 201 in InvenTree 1.5.0's real shape, names one primary key and matches the fields the plan sent:

- a stock create answers with a one-element list;
- quantities compare as decimals, whole numbers as text, and a sent `model_type` of `part` as `part.part`;
- every approved tag is present, and other valid tags are allowed. Case is ignored only between tags written wholly in ASCII;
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

Under `bench-effects-plan/4`, stock attachments SHALL be uploaded through the shared attachment endpoint with `model_type` `stockitem` and the confirmed stock PK. They SHALL be confirmed as Part attachments are: the retained remote PK, its metadata and downloaded bytes matching the approved version's digest. An upload whose response is lost before its PK is retained SHALL stay unknown, be shown for manual inspection, and never be uploaded again.

#### Scenario: Stock photo attached

- **GIVEN** a confirmed stock item and an approved stock image
- **WHEN** its attachment applies
- **THEN** one multipart POST to `/api/attachment/` names `stockitem` and the item's PK, and the effect is confirmed only after the downloaded bytes match the approved digest.

#### Scenario: Upload response lost

- **GIVEN** a stock attachment upload whose response is lost before a PK is retained
- **WHEN** recovery is offered
- **THEN** no upload is offered again, and the Added view names the stock item to inspect in InvenTree.

#### Scenario: Stock line found changed before its photo

- **GIVEN** a stock attachment not yet sent, whose stock line a verification finds `missing_or_changed` because someone used the lot
- **WHEN** the operator verifies the line again and the lot is still changed
- **THEN** the photo isn't sent and no resume is offered for it unless a later verification finds the lot as created, and the run settles `settled_incomplete`.

### Requirement: An effect on a deleted record settles

A verification of an unknown effect with one known primary key SHALL confirm it if its own record reads back as sent, whatever happened to its Part or stock item. InvenTree's deleted-record 404 for its own record SHALL settle it:

- a location, company, Part, parameter, manufacturer, supplier or stock create as `own_record_missing`;
- a Part attachment (`/1`–`/4`), datasheet (`/3`, `/4`) or stock attachment (`/4`) as `attachment_parent_missing`, and a parameter fill (`/3`, `/4`) as `part_missing`, if its Part or stock item answers its deleted-record 404 too, and otherwise as `own_record_missing`.

A Part image (`/3`, `/4`) has no record of its own, and the Part's 404 SHALL settle it as `part_missing`. Any other answer to these proving reads SHALL leave the effect unknown and verifiable. No outcome SHALL send anything, and a confirmed effect SHALL stay confirmed.

#### Scenario: Stock item deleted

- **GIVEN** a stock attachment left unknown with its PK, whose stock item someone deletes and whose own record is gone too
- **WHEN** the operator verifies it
- **THEN** the attachment's and the item's reads both answer their deleted-record 404, the attachment settles as `attachment_parent_missing`, the run is no longer blocked, and nothing is uploaded again.

#### Scenario: Part deleted

- **GIVEN** a Part image, gaps fill or Part attachment left unknown with its PK in a `/3` or `/4` run, whose Part someone deletes, with any attachment or parameter it made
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
- **THEN** it stays unknown with `verify_effect` offered, and settles only on a verification after that record is deleted too.

#### Scenario: Created Part already inspected as missing

- **GIVEN** a Part image left unknown on a Part this run created, whose create a verification has since found missing
- **WHEN** the operator verifies the image
- **THEN** apply reads the Part the image was sent to, and the image settles as `part_missing`.

#### Scenario: Record unreadable

- **GIVEN** a stock attachment left unknown whose item read answers 401, 403 or 503, loses its reply, or answers a 404 that doesn't name the deleted item
- **WHEN** the operator verifies it
- **THEN** it stays unknown, and `verify_effect` is still offered.

### Requirement: A record proven deleted takes no more writes

Once InvenTree answers one of a `bench-effects-plan` run's effect reads or checks with the deleted-record 404 for a Part, stock item, manufacturer Part or location, the run SHALL send no unsent effect that is written to that record or names it, offer no resume for it, and show the effect as never to be sent. Two unsent effects keep their offer, and each reads the item first and sends nothing: a `/4` link, which that read settles as `link_item_missing`, and a `/1`–`/3` stock attachment. A Part this run created SHALL stay confirmed but be shown as deleted, not ready, and a later round SHALL NOT reuse it. An effect already sent, with one known primary key, SHALL still be verifiable until it settles as a conflict. A confirmed effect written to a Part or stock item so proven deleted SHALL stay confirmed, and be shown as written to a record since found deleted. Each parameter, manufacturer, supplier and stock create on a Part this run created SHALL be sent only after a read, made since the run's previous write, finds that Part, and a supplier only after such a read also finds its manufacturer Part on it.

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

### Requirement: Run commands check access

In sign-in mode, starting or recovering a run SHALL require a check of the signed-in operator's InvenTree permissions made for that request, completed before the command is recorded. Repeating a start that was already accepted SHALL need ordinary access only. A server running without a deployment SHALL refuse a new start and any recovery. Losing access MUST NOT stop a run that has already started.

#### Scenario: Permission removed between approval and start

- **GIVEN** an approved run that hasn't started, and an operator who has since lost a needed permission
- **WHEN** they start it
- **THEN** it is refused with `access_denied`, nothing is sent to InvenTree, and the approval is kept.

#### Scenario: Start during an outage

- **GIVEN** an approved run that hasn't started, a check granted one minute ago and an InvenTree that has stopped
- **WHEN** the operator starts it
- **THEN** it is refused with `access_unverified`, and can be started once InvenTree answers.

#### Scenario: Start on a server that can't write

- **GIVEN** a run approved earlier, and a server in sign-in mode now running without a deployment
- **WHEN** the operator starts or recovers the run
- **THEN** it is refused, and no dispatch is recorded.

#### Scenario: Accepted start repeated during an outage

- **GIVEN** a start that was accepted but whose response was lost, a check granted one minute ago and an InvenTree that has stopped
- **WHEN** the same request is repeated with its idempotency key
- **THEN** the original result is returned, and the run isn't queued twice.

#### Scenario: Cancel during a short outage

- **GIVEN** a run in progress, a check granted 5 minutes ago and an InvenTree that has stopped
- **WHEN** the operator cancels the run
- **THEN** the cancellation is recorded without a fresh check.
