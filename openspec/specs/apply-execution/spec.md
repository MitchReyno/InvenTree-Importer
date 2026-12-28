# apply-execution Specification

## Purpose

Apply an approved plan through one supervised writer that journals a committed intent before every actual request, sends each request at most once, keeps uncertain outcomes uncertain, and recovers only under the original run. Results report what is known, never what was hoped for.

## Requirements

### Requirement: Apply supported capability scope

The executor SHALL apply only plans whose version, build and capability match a qualified capability:

- the owned-fake capabilities `owned-fake-stock/1`, `owned-fake-media/1`, `owned-fake-effects/1`, `owned-fake-effects/2`, `owned-fake-effects/3` or `owned-fake-effects/4`;
- the owned-fake capability `owned-fake-effects/5`;
- the designated-server capabilities `inventree-effects/1` and `inventree-effects/2`.

A `bench-effects-plan/4` plan SHALL run only under `owned-fake-effects/4` or `inventree-effects/1`. A `bench-effects-plan/5` plan SHALL run only under `owned-fake-effects/5` or `inventree-effects/2`. No plan before `/4` SHALL run against a designated server. Plans with unknown fields, a changed build, invalid scalars or an unsupported capability SHALL be refused before reservation. A retained one SHALL be refused before any request except the reads of the designated server's version and its writer's identity.

#### Scenario: Unsupported plan

- **GIVEN** retained plan bytes with an unknown field, a changed build or an unsupported capability
- **WHEN** apply starts
- **THEN** it refuses before any HTTP request except the reads of the designated server's version and its writer's identity.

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
- **THEN** its only deployment runs build `bench-effects/5` with `owned-fake-effects/5`, the fake answers as InvenTree 1.7.8, the API is given only the fake's reader token, and only the apply runner writes with the writer token, which the namespace's private `app.json` and runner configuration hold.

#### Scenario: Earlier plan against a designated server

- **GIVEN** a `designated-inventree` deployment with `inventree-effects/1`
- **WHEN** a `bench-effects-plan/3` plan is reserved for it
- **THEN** reservation refuses with `unsupported_capability` and nothing is sent.

#### Scenario: Stock details need the fifth version

- **GIVEN** a deployment with `inventree-effects/1` and a lot with a confirmed batch
- **WHEN** the lot is prepared
- **THEN** preparation reports that stock details need a newer capability, and the lot can't be approved with its batch dropped.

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

Each of a run's target requests, including precondition reads, verification reads and transfers, SHALL have its own committed request intent before it is sent. On a designated server, the server version read and the writer's identity read that the runner sends before it claims a dispatch aren't among the run's requests: they change nothing, and need no writer claim, activation or intent. The transport SHALL make exactly one HTTP request per intent, with no implicit retry, redirect following or connection reuse, and with five-second transport and body deadlines. Record responses SHALL be bounded at 64 KiB; attachment downloads are bounded at the 20 MiB media maximum plus an 8 KiB frame.

#### Scenario: HTTP 421

- **GIVEN** a target that answers a create with HTTP 421
- **WHEN** one authorized create is sent
- **THEN** exactly one POST reaches the target.

#### Scenario: Lost intent acknowledgement

- **GIVEN** a stock intent whose COMMIT acknowledgement is lost
- **WHEN** apply continues
- **THEN** zero POSTs are sent and the operation is unknown.

### Requirement: Apply effect certainty

Each operation SHALL report certainty `none`, `confirmed` or `unknown`, separately from its state, and only a complete matching success response SHALL confirm a create. An intent without a result, a lost, redirected or malformed response, or an error status that isn't a refusal ("Apply refused writes") SHALL leave the effect unknown, while every trustworthy returned PK SHALL still be retained.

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
- **THEN** the effect is unknown and attributed to the record its intent names, `verify_effect` is offered, and the update isn't sent again, unless it is a tags update whose check finds no tags.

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

- **GIVEN** a `/4` link, or an owned-fake stock attachment of a media or `/1`–`/3` plan
- **WHEN** its result is checked
- **THEN** the link is confirmed by scanning its `bi1:` key as "Apply real stock attribution" describes, the attachment is found by its artifact key, and nothing else is looked up.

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

Recovery SHALL be a selected action under the original run and approval: resume an operation never sent, verify a known output or attributed effect, verify or repair a selected attachment, resend a resendable request, settle a link as unlinked, answer for a lost create, or keep a changed record as it is. Recovery MUST NOT create replacement stock, replenish consumed or deleted stock, upload a removed confirmed attachment again, or overlap a later run that holds the source.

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

An attachment transfer SHALL be confirmed only when the downloaded bytes and hash match the approved artifact and its destination matches the approved stock or Part, and a lost acknowledgement SHALL stay unknown until that check. An upload with no retained remote PK SHALL stay unknown until the operator answers for it, and SHALL never be sent again. Every supporting blob SHALL be checked before the first stock request, and an attachment failure SHALL NOT hide confirmed stock.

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
- **THEN** the attachment is unknown, the operator is told which file to look for on which Part and can give its ID or say nothing was made, and no replacement upload is offered.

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

#### Scenario: Write waiting for its answer

- **GIVEN** a run whose dispatch is running, while a write it sent, or is checking, has no known result
- **WHEN** the run, its batch's attention items or the header is read
- **THEN** the run is `running`, or `stopping` once a cancellation newer than what the dispatch was asked for is recorded, and nothing says it needs checking or somebody's attention
- **AND** it is `recovery_required` as soon as the dispatch is over with that result still unknown.

#### Scenario: Refused value

- **GIVEN** a supported effect other than an upload, whose every write got HTTP 400 with a JSON object that names no record
- **WHEN** the run is read
- **THEN** the effect is marked `rejected` with certainty `none`, and the run is `settled_incomplete` when nothing else is unknown.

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

Under `bench-effects-plan/4`, stock attachments SHALL be uploaded through the shared attachment endpoint with `model_type` `stockitem` and the confirmed stock PK. They SHALL be confirmed as Part attachments are: the retained remote PK, its metadata and downloaded bytes matching the approved version's digest. An upload whose response is lost before its PK is retained SHALL stay unknown until the operator answers for it, and never be uploaded again.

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

### Requirement: An effect on a deleted record settles

A verification of an unknown effect with one known primary key SHALL confirm it if its own record reads back as sent, whatever happened to its Part or stock item. InvenTree's deleted-record 404 for its own record, or for a Part image's Part, SHALL settle it as "Reasons a deleted record settles with" says. Any other answer to these proving reads SHALL leave the effect unknown and verifiable. No outcome SHALL send anything, and a confirmed effect SHALL stay confirmed.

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
- **THEN** it stays unknown with `verify_effect` offered, and settles when the operator keeps the record as it is, or on a verification after that record is deleted too.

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

Category, parameter template, category-template link and manufacturer creates SHALL follow the effect certainty rules for record creates. An unknown catalogue create SHALL block every effect that depends on it, and SHALL never be adopted by searching for its name. A refused create SHALL name the field InvenTree refused and link to its draft, and what needs it SHALL be ruled out.

#### Scenario: Category create lost

- **GIVEN** a category create whose response is lost before a primary key is retained
- **WHEN** the run continues
- **THEN** the Parts in that category are not created, the category stays unknown, no search by name is offered, and the operator can give its ID or say nothing was made.

#### Scenario: Template units refused

- **GIVEN** a template draft whose units InvenTree rejects
- **WHEN** it applies
- **THEN** nothing is created, and the create is refused with its result naming `units` as the refused field
- **AND** the Added view links to the draft, and the Parts using the template are never sent.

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

#### Scenario: Datasheet whose manufacturer part was never made

- **GIVEN** an approved new manufacturer part with pages of a data book and the whole book to attach, and InvenTree refuses the manufacturer part
- **WHEN** the run applies
- **THEN** neither file is sent, each result says the record it needs was never made, and the lot's stock is still added.

#### Scenario: Supplier part InvenTree would no longer take

- **GIVEN** an approved new supplier part from Mouser on existing Part RES-0144, and since then Mouser is no longer a supplier in InvenTree, or the Part is no longer purchaseable
- **WHEN** the step applies
- **THEN** no create is sent, the step settles as a conflict naming which it was, and the lot's stock is still added.

#### Scenario: Change InvenTree refuses

- **GIVEN** an approved change of Tolerance to `1%`, on a Part someone locks just before the update is sent
- **WHEN** InvenTree refuses the update
- **THEN** the value stays as it was, no check is offered, and the lot's stock is still added.

### Requirement: Apply generated provenance files

Once a run is settled with nothing unknown, apply SHALL write a provenance file for each Part, manufacturer part, supplier part, stock item and company the run has a confirmed write on, unless the run was cancelled. The file SHALL say what the run's journal and its approved basis hold, including what was refused, not made or not sent. Its bytes SHALL be stored before they are first sent. A record deleted or kept as found SHALL get none.

#### Scenario: Provenance for a new Part

- **GIVEN** a settled run that made a Part, with one parameter refused
- **WHEN** its files are written
- **THEN** the Part gets one attachment named `provenance-<batch>-<digest>.json` that lists the written values with who gave each, and the parameter as refused.

#### Scenario: Existing Part left as it was

- **GIVEN** a run whose only write is stock on an existing Part
- **WHEN** its files are written
- **THEN** the stock item gets one and the Part gets none.

#### Scenario: Resumed days later

- **GIVEN** a settled run whose files were attached with one stock item not sent
- **WHEN** the operator resumes it and the item is made
- **THEN** the item gets a file that names its Part, the Part gets no second one, and the first files stay.

### Requirement: Apply provenance files beside the run

A provenance file SHALL be confirmed only by its downloaded bytes. A failed or unknown one SHALL change no effect's certainty, run state, source, lot, claim or later round. It MAY be sent again, with the same bytes, only after a list of the record's newest attachments doesn't show it. "Apply attachment confirmation" and the answers for a lost create SHALL NOT apply to it.

#### Scenario: Lost reply

- **GIVEN** a settled run and a provenance upload whose reply was lost after InvenTree kept the file
- **WHEN** the operator tries again
- **THEN** the file is found on the record by its name, its download matches, and nothing is sent.

#### Scenario: Restarted on a new version

- **GIVEN** a provenance file proven not sent, and the app restarted on a newer version
- **WHEN** the operator tries again
- **THEN** the stored bytes are sent unchanged.

#### Scenario: Next round approved while files are sent

- **GIVEN** a complete round whose provenance files are being sent
- **WHEN** the next round is approved
- **THEN** it starts once the one file request that is out has ended, and the first round's other files are sent after it.

#### Scenario: Deployment changed since

- **GIVEN** a settled round with files not attached, on a deployment whose capability has since changed
- **WHEN** the operator tries again
- **THEN** nothing is sent, and no round's state changes.

#### Scenario: Server upgraded past the supported version

- **GIVEN** a settled round with files to send, and InvenTree upgraded to a version its capability doesn't support
- **WHEN** the runner comes to the files
- **THEN** nothing is sent, the files stay queued and the run says the version is why, and they are sent once the server runs a supported version.

#### Scenario: Refused files hold nothing up

- **GIVEN** a round whose every provenance upload InvenTree answered with a 403
- **WHEN** another round of the same source is approved
- **THEN** it is accepted, and the first round still reads as complete.

### Requirement: Apply resendable requests

A request MAY be marked resendable only when a late commit of the first send leaves the same state as the resend, as for a stock barcode link. It SHALL be resent only after its own read shows no effect and no other effect of the run is unknown, and SHALL be confirmed by a further read, never by the resend's reply. A link SHALL be resent at most once.

#### Scenario: Create is never resendable

- **GIVEN** a stock create whose response was lost
- **WHEN** the operator opens the run
- **THEN** no resend is offered, because a late commit of the first send would leave two items.

### Requirement: Apply refused writes

A create or update SHALL be refused, with certainty `none`, when InvenTree answered every send of it with a 400 whose body is a JSON object, and the InvenTree version the plan is written for can't answer 400 after storing a write of that kind. A refused write SHALL never be sent, checked or offered again, and the run SHALL go on with what doesn't need it. A refused upload SHALL stay unknown and take the operator's answer, since InvenTree may have kept its file.

#### Scenario: Refused stock currency

- **GIVEN** a run of two stock lines, the first priced in a currency InvenTree doesn't offer
- **WHEN** it applies
- **THEN** the first line is refused naming the field, the second is created, the run settles `settled_incomplete` and its source is free.

#### Scenario: Refused upload

- **GIVEN** a datasheet upload that InvenTree answers with a 400
- **WHEN** the run is read
- **THEN** the upload is unknown, isn't marked `rejected`, and takes the operator's answer as a lost one does.

#### Scenario: Refused update

- **GIVEN** a fill of an existing empty parameter whose value doesn't fit its template's units
- **WHEN** InvenTree answers the update with a 400
- **THEN** the fill is refused naming its field, the parameter stays empty, no check is offered, and the run goes on.

#### Scenario: Update lost, then refused

- **GIVEN** a tags update whose first reply was lost and whose resend InvenTree refuses
- **WHEN** the run is read
- **THEN** the update is unknown, since the first may have landed, and still offers another read or a resend.

#### Scenario: Refused barcode link

- **GIVEN** a barcode link InvenTree refuses, whose read-back finds the barcode on no item
- **WHEN** the run is read
- **THEN** the link is refused, no resend is offered, and its stock item stays confirmed.

#### Scenario: Malformed refusal

- **GIVEN** a Part create answered with a 400 whose body is an HTML page
- **WHEN** the run is read
- **THEN** the create is unknown and takes the operator's answer.

### Requirement: Apply answers for a lost create

An unknown create with no attributed record SHALL take one of two answers from the operator: the record's ID, or that nothing was made. An ID SHALL be attributed only when its read equals what was sent and no other effect on the target has that record. "Nothing was made" SHALL be refused until five minutes after the send, and then settle the create, never sent again. No answer SHALL send a write, and a 404 for a named ID SHALL settle nothing.

#### Scenario: Record found

- **GIVEN** a category create whose response was lost, and the category in InvenTree as it was sent
- **WHEN** the operator gives its ID
- **THEN** the create is confirmed with that record, and the Parts that need it can be resumed.

#### Scenario: Wrong record named

- **GIVEN** a lost Part create, and an ID of a Part with another description
- **WHEN** the operator gives that ID
- **THEN** nothing is attributed, the result names the field that differs, and both answers are offered again.

#### Scenario: Record of another effect named

- **GIVEN** a lost stock create, and an equal stock item that an earlier run created
- **WHEN** the operator gives that item's ID
- **THEN** it is refused, and nothing is attributed.

#### Scenario: Nothing made, too soon

- **GIVEN** a create whose response was lost two minutes ago
- **WHEN** the operator says nothing was made
- **THEN** it is refused, and the run says when the answer becomes available.

#### Scenario: Nothing made

- **GIVEN** a lost location create, more than five minutes after its send
- **WHEN** the operator says nothing was made
- **THEN** the create settles, its stock is ruled out, the run settles `settled_incomplete` and its source is free.

### Requirement: Apply stock that contradicts an answer

Before "nothing was made" settles a stock create, the run SHALL read the Part's newest stock. The answer SHALL be refused while an item there equals what was sent, belongs to no other effect, isn't proven older than the send, and isn't among those the operator ruled out. The result SHALL show each such item, to be named as the record or ruled out by its ID. A list read in part SHALL NOT block the answer. A failed read SHALL settle nothing.

#### Scenario: Equal item in InvenTree

- **GIVEN** a lost stock create, and an equal, unattributed item on the Part
- **WHEN** the operator says nothing was made
- **THEN** the create stays unknown, and the result shows the item's ID, quantity, location, batch and creation time as InvenTree gave it.

#### Scenario: Equal item someone else added

- **GIVEN** a contradicted answer that showed item 42
- **WHEN** the operator says nothing was made and that 42 isn't it
- **THEN** the create settles, and the recovery keeps the ruled-out ID.

#### Scenario: Another equal item appears

- **GIVEN** an operator who ruled out item 42, and an equal item 43 created since
- **WHEN** the run reads the Part's stock for that answer
- **THEN** the create stays unknown, and the result shows item 43.

#### Scenario: Item held by an earlier read

- **GIVEN** a lost stock create on an existing Part, and an equal item that the run's own preparation listed
- **WHEN** the operator says nothing was made
- **THEN** the item doesn't contradict the answer, and it can't be given as the record.

#### Scenario: Part deleted since

- **GIVEN** a lost stock create, whose Part someone has since deleted with its stock
- **WHEN** the operator says nothing was made
- **THEN** the Part's own deleted-record reply ends the read of its stock, and the create settles.

### Requirement: Apply values InvenTree rewrites

From `bench-effects-plan/4` on, a create, a check and an answer SHALL compare a record with what InvenTree makes of the values sent. An item sent with no location SHALL match in any location, a checkbox value SHALL match the `True` or `False` InvenTree reads it as, and a tag SHALL match in any case. The result SHALL say where InvenTree has an added item whose lot gave no location. Every other sent value SHALL match as it was sent.

#### Scenario: Part with a default location

- **GIVEN** a lot with no location, whose Part has a default location in InvenTree
- **WHEN** its stock is created
- **THEN** the create is confirmed by its own reply, and the result names the location InvenTree put the item in.

#### Scenario: Lost item in the default location

- **GIVEN** the same lot, whose create lost its reply
- **WHEN** the operator says nothing was made
- **THEN** the item in the Part's default location contradicts the answer, and can be named as the record.

### Requirement: Apply keeping a changed record

When the latest check of an unknown effect read a record of its kind, on its Part or stock item, that differs from what was sent, the run SHALL name each field that differs and offer to keep the record as it is. That answer SHALL name the record the operator was shown, settle the effect with it, and send nothing. It SHALL NOT be offered for a link or tags, which settle by their own reads, or for a stock item proven older than the send.

#### Scenario: Lost create edited in InvenTree

- **GIVEN** a lost Part create whose record someone has since renamed
- **WHEN** the operator gives its ID, sees that the name differs and keeps it as it is
- **THEN** the effect settles with that ID, what needs the Part is ruled out, and the run's source is free.

#### Scenario: Known record edited

- **GIVEN** a parameter fill left unknown with its PK, whose value someone has since changed
- **WHEN** the operator verifies it and keeps it as it is
- **THEN** the effect settles with that PK and nothing is sent.

### Requirement: Apply what a settled create rules out

A create that was refused, answered as not made or stopped by a conflict before it was sent, and a record kept as found, SHALL rule out every unsent step that needs it, on every plan version and however far on. A step so ruled out SHALL never be sent or offered. Its result SHALL say why, and SHALL NOT say it is waiting.

#### Scenario: Refused Part on the fourth version

- **GIVEN** a `/4` run whose Part create InvenTree refuses, with a parameter, stock and a stock photo that need it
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

### Requirement: Reasons a deleted record settles with

InvenTree's deleted-record 404 for an effect's own record SHALL settle it:

- a Part attachment, datasheet or stock attachment as `attachment_parent_missing`, and a parameter fill as `part_missing`, if its Part or stock item answers its deleted-record 404 too;
- any other case, a create included, as `own_record_missing`.

A Part image has no record of its own, and SHALL settle as `part_missing` on the Part's 404.

#### Scenario: Attachment outlived by its Part

- **GIVEN** a Part attachment left unknown with its PK, whose own record someone deletes while its Part remains
- **WHEN** the operator verifies it
- **THEN** it settles as `own_record_missing`.

### Requirement: Apply stock notes as their own record

Under `bench-effects-plan/5`, a stock line's notes SHALL be created as one titled note record on the stock item the run made, after that item is confirmed. The stock create itself SHALL carry no notes. The note SHALL show the approved text in InvenTree with its characters, lines and paragraphs kept, and SHALL be confirmed only when the reply, or a read of the note the operator names after a lost reply, shows a note on that item with the title and content that were sent.

#### Scenario: Notes saved with the stock

- **GIVEN** an approved stock line with the notes `Quantity is approximate.`, a blank line and `Leads < 5 mm & bent`
- **WHEN** the run applies it
- **THEN** the stock item is created without notes, one note on it shows those two paragraphs with the same characters, and Changes shows both as applied.

#### Scenario: Line without notes

- **GIVEN** an approved stock line with no notes
- **WHEN** the run applies it
- **THEN** no note request is sent.

### Requirement: Refused and lost stock notes settle as other creates do

A refused or lost stock note SHALL settle as other refused and lost creates do. It MUST NOT be sent again by itself, or be adopted by searching the item's notes. The stock item it belongs to SHALL keep its own result.

#### Scenario: Reply to the note lost

- **GIVEN** a note create whose reply is lost after InvenTree saved it
- **WHEN** the operator answers that they found it, with the note's ID
- **THEN** the note is read, matches what was sent and is confirmed, and InvenTree holds one note.

#### Scenario: Note never arrived

- **GIVEN** a note create that never reached InvenTree and got no reply
- **WHEN** the operator answers that nothing was made
- **THEN** the note settles as not made and is never sent again, and the stock item stays applied.

#### Scenario: Note refused

- **GIVEN** a note create that InvenTree answers with a 400 naming a field
- **WHEN** the run continues
- **THEN** the note settles as refused and names that field, and the stock item stays applied.
