# Capability delta

## ADDED Requirements

### Requirement: Apply purchase order create

A new order SHALL be created once, after its supplier and before its lines, without a number, so that InvenTree gives it one. It SHALL carry a tag that only this order has. The orders with that tag SHALL be read before the create, and after a lost or unreadable reply: exactly one is this order, none after a lost reply leaves it unknown for the operator's answer, and more than one, or one that differs, stops the round until a later round finds it put right. No order SHALL be adopted by its supplier, number or other values.

#### Scenario: Created

- **GIVEN** a plan with a new order
- **WHEN** it applies
- **THEN** one create is sent, and the result shows the number InvenTree gave

#### Scenario: Reply lost, order made

- **GIVEN** a create whose reply was lost after InvenTree stored it
- **WHEN** the operator checks it
- **THEN** the tag finds it, and the round goes on with that order

#### Scenario: Landed after the answer

- **GIVEN** a create the operator answered as not made, which then landed
- **WHEN** the lots are prepared again
- **THEN** the plan uses that order, and makes no other

#### Scenario: Changed before it was found

- **GIVEN** a create whose reply was lost, and whose order someone then gave another number or copied
- **WHEN** the operator checks it, puts the order right in InvenTree and prepares again
- **THEN** the check says what differs, and the next round uses that order and makes no other

#### Scenario: Reply lost, nothing found

- **GIVEN** a create whose reply was lost, and no order with its tag
- **WHEN** the operator checks it
- **THEN** it stays unknown, nothing is sent again, and the operator is asked

### Requirement: Apply an order's note

Order notes SHALL be created as one note on the order, once the order is confirmed. A refused or lost one SHALL settle and be answered as a stock note is, and SHALL change no other step's result.

#### Scenario: Note refused

- **GIVEN** an order note that InvenTree refuses
- **WHEN** the round goes on
- **THEN** the note settles as refused, and the lines and receives are unaffected

### Requirement: Apply order lines

Each planned line SHALL be created once, before the round's first receive, never merged, with a reference only this lot's line has. The order's lines SHALL be read for that reference before the create, and after a refusal or a lost or unreadable reply. Found, and equal to the plan, the line is confirmed, and one that differs SHALL settle as `order_line_differs`. Not found, a refused line SHALL settle as refused and a lost one SHALL stay unknown for the operator's answer.

#### Scenario: Two lots of one Part

- **GIVEN** two lots with the same supplier part
- **WHEN** they apply
- **THEN** the order has two lines

#### Scenario: Landed after the answer

- **GIVEN** a line create answered as not made, which lands after the lot is prepared again
- **WHEN** the round applies
- **THEN** that line is used, and no second one is sent

#### Scenario: Refused after storing

- **GIVEN** InvenTree stores a line and then answers 400
- **WHEN** the refusal is read
- **THEN** the line is found by its reference and confirmed

#### Scenario: One line refused

- **GIVEN** two lots, the first line refused with nothing stored
- **WHEN** the round goes on
- **THEN** the first lot is not added, and the second is

### Requirement: Apply receive

A received lot's stock SHALL be made by one receive of its own line, carrying its `bi1:` key, in place of a stock create and a barcode link, with the quantity in packs. The key SHALL be scanned and the line read first. An owned key, anything received, or a line that differs from the plan SHALL stop it. The receive SHALL be confirmed only when InvenTree's reply, or a read of the item the key names, matches the plan. Tags, the note and photos SHALL follow only a confirmed receive.

#### Scenario: Received

- **GIVEN** a confirmed line for 10 pieces
- **WHEN** it is received
- **THEN** one stock item of 10 holds the key and the order, and the line shows 10 received

#### Scenario: Received by hand

- **GIVEN** a line someone received in InvenTree since the round was approved
- **WHEN** the lot applies
- **THEN** nothing is received again, no stock is made, and the result says that the line was already received

#### Scenario: Key already used

- **GIVEN** a key that InvenTree holds on another item
- **WHEN** the line applies
- **THEN** nothing is received, and the result names that item

### Requirement: Apply receive after a lost reply

A receive whose reply was lost, or whose refusal is about its barcode, SHALL be settled by scanning its key and then reading its line. With no owner and nothing received, the operator SHALL be offered one resend, sent only if the reads before a first receive still allow it. Otherwise it SHALL settle with their reason, no sooner than five minutes after the first send, and its lot can be prepared again. With something received and still no owner on a second scan, it SHALL settle as `order_line_received`. After the resend, or a refusal of it, "Not received" SHALL be accepted five minutes after the last send, when both reads still show nothing.

#### Scenario: Landed

- **GIVEN** a receive that landed, with its reply lost
- **WHEN** the operator checks it
- **THEN** the scan names the item, it is confirmed, and nothing is sent again

#### Scenario: Both lost

- **GIVEN** a receive and its resend whose replies were lost, more than five minutes ago, with no owner and nothing received
- **WHEN** the operator answers Not received
- **THEN** the receive settles, and its lot can be prepared again

#### Scenario: Changed before the resend

- **GIVEN** a lost receive that made nothing, whose line someone then changed to 40
- **WHEN** the operator sends it again after five minutes
- **THEN** nothing is received, the result says that the line isn't as planned, and the lot can be prepared again

#### Scenario: Order deleted after it landed

- **GIVEN** a receive that landed with its reply lost, whose order someone then deleted
- **WHEN** the operator checks it
- **THEN** the item is confirmed as this lot's

#### Scenario: Item deleted before the resend

- **GIVEN** a receive that landed with its reply lost, whose item someone then deleted
- **WHEN** the operator checks it
- **THEN** the line shows it received, no resend is offered, and the result says so

#### Scenario: First one lands late

- **GIVEN** a resend offered after a scan that found no owner
- **WHEN** the first receive lands before the resend arrives
- **THEN** the resend is refused, a scan names the one item, and the line shows its quantity received once

### Requirement: Apply stock linked to an order

When the batch only links, or a lot has no line, its stock create SHALL also send the order, and its supplier part when it has one, with its quantity in pieces. The lot's line SHALL be read first, and anything received on it SHALL stop the create. The barcode link SHALL follow as for other stock. Linking SHALL neither issue nor receive the order.

#### Scenario: Link only

- **GIVEN** an order set to link only, with two lots
- **WHEN** they apply
- **THEN** the order is Pending with two lines, nothing is received, and both items name the order

#### Scenario: No line

- **GIVEN** an order set to receive, and a lot with no supplier part number
- **WHEN** it applies
- **THEN** its stock names the order, and the order has no line for it

### Requirement: Apply order issue and completion

An order SHALL be issued after the round's lines and before its first receive, only when a read just before shows it Pending. It SHALL be completed only when the plan says so, after every receive of the round is confirmed, and never with lines outstanding. A refusal or lost reply of either SHALL be settled by reading the order's status: a lost one that changed nothing SHALL be offered once more, and one that changed nothing twice MAY be left as it is, which settles it as not done and sends nothing. Any other status SHALL settle it as not done.

#### Scenario: Issue lost, never arrived

- **GIVEN** an issue whose reply was lost, and an order still Pending
- **WHEN** the operator checks it
- **THEN** it is offered again, the receives wait, and they go on once the order is Placed

#### Scenario: Completion that did nothing twice

- **GIVEN** a completion sent twice, both replies lost, and an order still Placed
- **WHEN** the operator chooses Leave the order as it is
- **THEN** it settles as not done, nothing is sent, and the batch's next round can start

#### Scenario: One receive refused

- **GIVEN** a round that finishes the order, with one receive refused
- **WHEN** it applies
- **THEN** the order isn't completed, and the result says why

#### Scenario: Completed by InvenTree

- **GIVEN** automatic completion on, and a round that finishes the order
- **WHEN** the last receive completes it
- **THEN** the completion is confirmed from the order's status

### Requirement: Apply the order's state at the time

Before the round's first order step the executor SHALL read the order. It SHALL stop the order's steps when it has another supplier, is on hold, cancelled, lost, returned or deleted, or is complete with a line or receive planned. Before the first receive it SHALL read InvenTree's settings again. It SHALL stop when automatic completion is on and either was off at preparation while the round leaves the order open, or a line of the round was refused. It SHALL also stop when InvenTree would now convert a price.

#### Scenario: Cancelled since approval

- **GIVEN** an order cancelled after the round was approved
- **WHEN** it applies
- **THEN** no line is sent, the lots aren't added, and the result names the status

#### Scenario: Line refused

- **GIVEN** automatic completion on, every lot selected, and one line refused
- **WHEN** the round reaches its first receive
- **THEN** nothing is received, so InvenTree doesn't close the order without that line

#### Scenario: Setting changed

- **GIVEN** automatic completion turned on since preparation, and a round that leaves the order open
- **WHEN** the round reaches its first receive
- **THEN** nothing is received, and the lots can be prepared again

### Requirement: Apply what an order's failure rules out

An order that was refused, not made or deleted SHALL rule out its note, lines, issue, receives, linked stock, completion and archive. A refused line, or a supplier part it needs that wasn't made, SHALL rule out only its lot's receive or linked stock, and completion. An issue not confirmed SHALL rule out the receives, or hold them while it is unknown. Parts and other records SHALL still be made. Every lot ruled out can be prepared again.

#### Scenario: Supplier part refused

- **GIVEN** a lot on an order whose new supplier part InvenTree refuses
- **WHEN** it applies
- **THEN** the lot isn't added, and it can be prepared again

#### Scenario: Order refused

- **GIVEN** a round of two new Parts whose order is refused
- **WHEN** it applies
- **THEN** the Parts are made, no stock is, and both lots can be prepared again

### Requirement: Apply the import archive

Once settled, a round that wrote to an order SHALL attach one zip of the batch's evidence to it, unless the operator left it out or, just before the send, an archive confirmed on the order has the same list. Every round with that list SHALL then say that the order has it, whichever round sent it. It SHALL be sent, confirmed and tried again as a provenance file is. The same list SHALL give the same bytes. The largest files SHALL be left out until it fits InvenTree's upload limit, and the zip and the result SHALL name each one.

#### Scenario: Unchanged evidence

- **GIVEN** a second round with the same evidence
- **WHEN** it applies
- **THEN** no second archive is sent
- **AND** the second round says the order has it, also after a third round attaches one with other evidence

#### Scenario: Too large

- **GIVEN** evidence of 14 MiB, with one file of 6 MiB
- **WHEN** the archive is made
- **THEN** that file is left out, and the zip and the result name it

## MODIFIED Requirements

### Requirement: Apply unknown outcomes block further creates

An unknown create SHALL block its sibling operations, earlier recovery selections, later rounds for the same source and any further create attempt, until a check or the operator's answer settles it. No stock, Part or record SHALL be adopted by searching for a matching payload, name or barcode. A run MAY look up only its own exact keys, and a key scan SHALL never confirm or adopt a stock create whose own response gave no primary key. A receive, whose request carries the key, and an order or line found by its own key are not such creates.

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

### Requirement: Apply effect certainty

Each operation SHALL report certainty `none`, `confirmed` or `unknown`, separately from its state, and only a complete matching success response SHALL confirm a create, except an order, a line or a receive that a complete read finds by the app's own key. An intent without a result, a lost, redirected or malformed response, or an error status that isn't a refusal ("Apply refused writes") SHALL leave the effect unknown, while every trustworthy returned PK SHALL still be retained.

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

### Requirement: Apply stock tags after create

A stock line's tags SHALL be set by one tags update once its key is confirmed on the item, by a barcode link or a receive. The update SHALL be confirmed only when a read of the item with tags shows the planned tags as a set, ignoring order and case, never by the update's response alone. A lost update SHALL stay unknown until that read. A read showing no tags SHALL offer a resend of the update alone, because a late commit of the first update sets the same tags.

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

### Requirement: Apply expected-state changes on existing Parts

A change to an existing Part's parameter value, a new manufacturer part or supplier part on an existing Part, and a datasheet on an existing manufacturer part SHALL each re-read the state they expect immediately before the write. The write SHALL be sent only when the re-read matches; otherwise it is recorded as a conflict against that read, nothing is sent, no recovery is offered, and the run's other steps continue.

#### Scenario: Parameter changed in InvenTree after approval

- **GIVEN** an approved change of Tolerance from `5%` to `1%`, and InvenTree now reads `2%`
- **WHEN** the step applies
- **THEN** no update is sent, the step settles as `existing_value_changed` naming the read, and the Added view links to the Part in InvenTree.

#### Scenario: Supplier part added since approval

- **GIVEN** an approved new supplier part from Mouser on existing Part RES-0144, and InvenTree now lists a Mouser supplier part for it
- **WHEN** the step applies
- **THEN** no create is sent and the step settles as a conflict naming the existing supplier part, and a lot whose order line needs the new one isn't added.

#### Scenario: Datasheet whose manufacturer part was never made

- **GIVEN** an approved new manufacturer part with pages of a data book and the whole book to attach, and InvenTree refuses the manufacturer part
- **WHEN** the run applies
- **THEN** neither file is sent, each result says the record it needs was never made, and the lot's stock is still added.

#### Scenario: Supplier part InvenTree would no longer take

- **GIVEN** an approved new supplier part from Mouser on existing Part RES-0144, and since then Mouser is no longer a supplier in InvenTree, or the Part is no longer purchaseable
- **WHEN** the step applies
- **THEN** no create is sent, the step settles as a conflict naming which it was, and the lot's stock is still added unless its order line needs that supplier part.

#### Scenario: Change InvenTree refuses

- **GIVEN** an approved change of Tolerance to `1%`, on a Part someone locks just before the update is sent
- **WHEN** InvenTree refuses the update
- **THEN** the value stays as it was, no check is offered, and the lot's stock is still added.

### Requirement: Apply generated provenance files

Once a run is settled with nothing unknown, apply SHALL write a provenance file for each Part, manufacturer part, supplier part, stock item, company and purchase order the run has a confirmed write on, unless the run was cancelled. The file SHALL say what the run's journal and its approved basis hold, including what was refused, not made or not sent. Its bytes SHALL be stored before they are first sent. A record deleted or kept as found SHALL get none.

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

#### Scenario: Provenance on an order

- **GIVEN** a round that makes an order with two lines
- **WHEN** it settles
- **THEN** the order gets one provenance file for the round, which tells of both lines

### Requirement: Apply provenance files beside the run

A provenance file SHALL be confirmed only by its downloaded bytes. A failed or unknown one SHALL change no effect's certainty, run state, source, lot, claim or later round. It MAY be sent again, with the same bytes, only after a list of the record's newest attachments doesn't show it. "Apply attachment confirmation" and the answers for a lost create SHALL NOT apply to it. An import archive SHALL follow the same rules, apart from the order's provenance file, except that its bytes are built again for each send, and that it is always looked for on the order before it is sent.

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

#### Scenario: Archive with a lost reply

- **GIVEN** an order with a confirmed provenance file, and an archive upload whose reply was lost after InvenTree kept it
- **WHEN** the operator tries again
- **THEN** the archive is found on the order by its name, its download matches, and neither file is sent again.

### Requirement: Apply resendable requests

A request MAY be marked resendable only when a late commit of the first send leaves the same state as the resend, as for a stock barcode link, an order's issue or completion, or a receive, which InvenTree refuses once its key is on an item. It SHALL be resent only after its own read shows no effect and no other effect of the run is unknown, and SHALL be confirmed by a further read, never by the resend's reply. A link, a receive, an issue and a completion SHALL each be resent at most once.

#### Scenario: Create is never resendable

- **GIVEN** a stock create whose response was lost
- **WHEN** the operator opens the run
- **THEN** no resend is offered, because a late commit of the first send would leave two items.

### Requirement: Apply refused writes

A create or update SHALL be refused, with certainty `none`, when InvenTree answered every send of it with a 400 whose body is a JSON object, and the InvenTree version the plan is written for can't answer 400 after storing a write of that kind. A refused write SHALL never be sent, checked or offered again, and the run SHALL go on with what doesn't need it. An order line answered with a 400 SHALL be refused only once a complete read of the order's lines doesn't show its reference. A refused upload SHALL stay unknown and take the operator's answer, since InvenTree may have kept its file.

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

An unknown create with no attributed record SHALL take one of two answers from the operator: the record's ID, or that nothing was made. An ID SHALL be attributed only when its read equals what was sent and no other effect on the target has that record. "Nothing was made" SHALL be refused until five minutes after the send, and then settle the create, never sent again. A receive SHALL take only the second, by "Apply receive after a lost reply". No answer SHALL send a write, and a 404 for a named ID SHALL settle nothing.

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

### Requirement: Apply what a settled create rules out

A create that was refused, answered as not made or stopped by a conflict before it was sent, and a record kept as found, SHALL rule out every unsent step that needs it, however far on. A step so ruled out SHALL never be sent or offered. Its result SHALL say why, and SHALL NOT say it is waiting.

#### Scenario: Refused Part on the fourth version

- **GIVEN** a run whose Part create InvenTree refuses, with a parameter, stock and a stock photo that need it
- **WHEN** the run is read
- **THEN** all three say the Part was never made, none offers a resume, and another Part's steps are applied.

#### Scenario: Supplier part of a manufacturer part never added

- **GIVEN** a new manufacturer part on existing Part RES-0144 that was refused, stopped by a conflict or answered as not made, and a new supplier part of it
- **WHEN** the run is read
- **THEN** the supplier part says its manufacturer part was never added, offers no resume, and the lot's stock is still added unless its order line needs that supplier part.

#### Scenario: Supplier part of a manufacturer part the operator found

- **GIVEN** a new manufacturer part whose reply was lost, and a new supplier part of it
- **WHEN** the operator names the record InvenTree made, and it equals what was sent
- **THEN** the supplier part can be resumed and is created on that record.

### Requirement: Apply original-run recovery

Recovery SHALL be a selected action under the original run and approval: resume an operation never sent, verify a known output or attributed effect, verify or repair a selected attachment, resend a resendable request, settle a link as unlinked or a receive as not received, leave an order as it is, answer for a lost create, or keep a changed record as it is. Recovery MUST NOT create replacement stock, replenish consumed or deleted stock, upload a removed confirmed attachment again, or overlap a later run that holds the source.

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

### Requirement: Apply real stock attribution

Each stock line that isn't received on an order SHALL run four separately committed steps: scan its own `bi1:` key and require it unowned, create the stock without a barcode, link the key to the confirmed item, and scan again. The link SHALL be confirmed only when a scan after it names exactly the created item. A key owned before the create SHALL stop the line and its dependants as `attribution_key_taken`. A received lot SHALL follow "Apply receive" instead.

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
