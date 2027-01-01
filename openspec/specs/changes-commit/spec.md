# changes-commit Specification

## Purpose

Changes is where the operator commits a batch to InvenTree and sees what happened. It shows everything that will change before approval and every outcome afterwards, using the existing preparation, frozen-plan and results authority.

## Requirements

### Requirement: Ready to add

Changes › Ready to add SHALL list reviewed lots, each with a tick (the shown preparation's lots, or up to 10 ready lots before one is prepared), lots left out with links to the matching Review filter, and “What will change in InvenTree”. The approval action SHALL name its scope (“Approve 5 lots and add to InvenTree”) and freeze exactly the shown preparation, as the current approval does. When the target is a designated server, the action SHALL also name that server ("Approve 5 lots and add to Workshop InvenTree"). Until the server has said where approvals write, the action SHALL read "InvenTree" and stay disabled, and while a preparation is shown the page SHALL say approval waits for the connection check. Values SHALL NOT be edited here; in By type, each Part, stock item, attachment or parameter row SHALL link to its Part record or lot in Review.

#### Scenario: Untick a lot

- **GIVEN** a current preparation of six lots
- **WHEN** the operator unticks one
- **THEN** a new preparation is made for five lots, the summary and button update, and approval stays disabled until that preparation is current.

#### Scenario: Approval names a designated server

- **GIVEN** five ready lots on a target designated as "Workshop InvenTree"
- **WHEN** Ready to add renders
- **THEN** the approval action reads "Approve 5 lots and add to Workshop InvenTree", and the footer shows no test-target note.

#### Scenario: Where approvals write is not known yet

- **GIVEN** a current preparation of five lots that nothing else holds from approval, and a connection read that has not answered or has failed without an earlier answer
- **WHEN** Ready to add renders
- **THEN** the approval action is disabled and the page says approval waits until the connection check says where approvals write; once a read answers, the action becomes available, naming a designated server by its label.

### Requirement: By type view

“What will change” SHALL offer a By type view of the preparation, grouped as stock items, Parts, categories, companies, manufacturer parts, supplier parts, parameters, images and attachments, purchase order, order lines, and changes to existing records, each with counts and a New, Update or Exists state per row.

#### Scenario: Counts match the preparation

- **GIVEN** a preparation creating 15 records and updating 1
- **WHEN** By type renders
- **THEN** the group counts total 15 new and 1 update, matching the approve button's summary.

### Requirement: Tree view

"What will change" SHALL offer a Tree view of the same preparation: Category › Part, with the Part's parameters, manufacturer part, supplier part, stock items (with location) and images under it, grouped by category or by location. Every node SHALL show New, Update, Exists or Choose, and the tree SHALL follow the WAI-ARIA tree keyboard pattern. "Lots to include" SHALL stay beside the tree, as in the By type view, stacking above it at narrow widths, and unticking a lot SHALL update the tree.

#### Scenario: Keyboard through the tree

- **GIVEN** the Tree view grouped by category
- **WHEN** the operator uses the arrow keys, Home and End
- **THEN** focus moves between nodes and expands or collapses them, and each node's state is announced as text.

#### Scenario: Untick a lot in Tree view

- **GIVEN** the Tree view with five lots ticked
- **WHEN** the operator unticks packet A
- **THEN** the lot list stays visible beside the tree, and packet A's stock item shows "Not ticked"

### Requirement: Added

Changes › Added SHALL show:

- an outcome strip;
- each approval run's records, linking its stock items and ready Parts into InvenTree when the connection gives an InvenTree address;
- failures with their own fix, as "Added failures" describes;
- lots not included;
- new pending changes;
- an activity log.

The test-target note SHALL appear here and in the Ready to add footer only when approvals write to the owned test inventory.

#### Scenario: Uncertain stock result

- **GIVEN** a stock item whose create result is unknown
- **WHEN** Added renders
- **THEN** it says the item's result isn't known, offers no create-again action, and updates once the result is known.

#### Scenario: Lost create under the `/4` plan

- **GIVEN** a stock create, on the owned test inventory or a designated server, whose response was lost before any primary key was retained
- **WHEN** Added renders, whatever the connection now says about where approvals write, including after a read-only restart or before the connection is read
- **THEN** it says it isn't known whether the lot was added to where approvals now write (a designated server by its label; otherwise, or before the connection is read, InvenTree), names the Part and location to inspect there, takes the operator's answer, never mentions an import reference, offers no create-again action, and keeps the lot's later rounds blocked until an answer settles it.

#### Scenario: Matched stock under the `/4` plan

- **GIVEN** a stock create whose result is unknown but whose primary key was retained
- **WHEN** Added renders
- **THEN** it says the lot's result isn't known yet and names the matched stock item, never mentions an import reference, and offers no create-again action.

#### Scenario: Run that names no plan

- **GIVEN** a run read without its plan's capability and a stock create whose result is unknown
- **WHEN** Added renders
- **THEN** it says the same as for any other run: the result isn't known yet when a record is matched, otherwise which Part and location to inspect.

### Requirement: Lot rows name only an overriding location

Ready-to-add lot rows SHALL show a location only when it differs from the batch default.

#### Scenario: Default location omitted

- **GIVEN** four lots going to the batch default and one to Bench bin B3
- **WHEN** "Lots to include" renders
- **THEN** only the Bench bin B3 lot names a location

### Requirement: Added failures

Each failure in Added SHALL come with its own fix while there is one, and never a plain retry that could duplicate a record:

- an attachment never sent offers its retry;
- a stock item the operator kept without its intake barcode says so, and that a lost link may still put the barcode on it;
- a refused write names the value InvenTree refused, when InvenTree named it, and links to where that value is set;
- a create with no retained record names the record to look for in InvenTree, when no check can find it;
- a step no round can send any more says to do it by hand in InvenTree, and links to the record it goes on there and to nothing else. When that record was since found deleted it says so instead.

Added SHALL offer a fix or a link only while it can be used. Whatever else this requirement says:

- a retry needs a round that can still send the step;
- a link to where a value is set needs a page that still sets it, and a step no later round took up;
- a link into InvenTree needs its address, and one to the record of a step to do by hand also needs that record not to have been last found deleted;
- a record to look for needs a create that isn't being sent or checked now.

An archived batch SHALL say and link the same about a step to do by hand.

A step to do by hand SHALL get that advice only once its round is over and the record it goes on is known, and never when:

- it was to create a Part, stock item, location, company, category, parameter template, a template's link to a category, an order or an order line, or to issue an order;
- InvenTree already had what it was to add, or the server has worked out that nobody needs it any more;
- what stopped it was a deleted record, other than the value it was to change, a barcode already on an item or left off on purpose, or an order or order setting that wasn't as planned. The step's reason says that already.

#### Scenario: Refused value

- **GIVEN** a round whose only failure is a parameter template InvenTree refused, naming its units
- **WHEN** Added renders
- **THEN** it says InvenTree refused the template's units and nothing was created, links to the draft while the batch still has it, and counts nothing as unknown.

#### Scenario: Refused update

- **GIVEN** a round that added every lot of its Part, and filled an existing parameter with a value InvenTree refused
- **WHEN** Added renders
- **THEN** it says InvenTree refused the new value and the value wasn't changed, links to the Part in InvenTree, and offers no check.

#### Scenario: Refused upload

- **GIVEN** a stock photo whose upload InvenTree answered with a 400
- **WHEN** Added renders
- **THEN** it says it isn't known whether InvenTree kept the file, names the item to look on, and never says nothing was created.

#### Scenario: Create still being sent

- **GIVEN** a create the runner has sent and has no answer for yet
- **WHEN** Added renders
- **THEN** it says InvenTree may be adding it now and its result isn't known yet, and names nothing to look for.

#### Scenario: Step left to do by hand

- **GIVEN** a round that added a stock item but whose barcode link InvenTree refused
- **WHEN** Added renders
- **THEN** it says to set it on the stock item in InvenTree, and its one link opens that item there.

#### Scenario: Record of a step to do by hand deleted

- **GIVEN** that round, and a later one that found the item or its Part deleted
- **WHEN** Added renders, whether or not the batch is archived
- **THEN** it says the item was deleted in InvenTree, so it can't be done there either, and links to nothing.

### Requirement: Files in Changes say which they are

Each file of a Part or its manufacturer part in Ready to add and Added SHALL give its role (`Datasheet`, `Datasheet (full document)`, image or PDF), its file name, the source pages when it is a cut, and the record it goes on. Added SHALL list a file once: a file an earlier round had already sent is named with the attachment it became, and every other has the row of its own upload. Until the batch's files are read, Added SHALL keep the role alone.

#### Scenario: Two files on two records

- **GIVEN** a new Part NH5550D with pages `140-142` of `timers.pdf`, going on the Part and its manufacturer part
- **WHEN** By type renders
- **THEN** four rows name `timers.pdf`, two of them with pages 140–142, and each says whether it goes on Part NH5550D or its manufacturer part.

#### Scenario: The same files once added

- **GIVEN** that plan carried out
- **WHEN** Added renders
- **THEN** each of the four uploads has one row with the same name, pages and record, and nothing still says it is to be created.

### Requirement: Added stock checks follow the run's plan

A stock create carries no import reference, so nothing looks an uncertain one up by it. Whatever the current connection, Added SHALL say the result isn't known yet when a record is matched, and otherwise which Part and location to look in.

#### Scenario: Fifth plan version

- **GIVEN** a stock create whose response was lost before any primary key was retained
- **WHEN** Added renders
- **THEN** it names the Part and location to look in, and never mentions an import reference.

### Requirement: Added answers for a lost create

A create with no retained record SHALL take an InvenTree ID or link, or "Nothing was made". Added SHALL say from the server's own answer when "Nothing was made" becomes available, and offer it from then without a reload. For stock that may be the item, it SHALL show each one's ID with a link, quantity, location, batch and creation time, labelled as InvenTree's own time, and offer to use it or to rule out every item shown.

#### Scenario: Stock that may be the item

- **GIVEN** an answer that nothing was made, contradicted by item 42
- **WHEN** Added renders
- **THEN** it offers to use stock item 42, and to say nothing was made and 42 isn't it.

#### Scenario: Named record differs

- **GIVEN** a category the operator named, whose description differs from what was sent
- **WHEN** Added renders
- **THEN** it names the field that differs, and offers another ID, "Nothing was made" and "Keep it as it is".

### Requirement: Provenance files in Changes

Ready to add SHALL say in one line how many records can get a provenance file, and what a file holds and leaves out. Added SHALL show each round's files as one line apart from its lots' steps, with how many are attached, why any isn't, and one action that tries them all again. An import archive SHALL have a line of its own, before approval with a choice to leave it out, and afterwards with its result and the files it left out. Files SHALL NOT count as uncertain, refused or needing attention, or change what the round says.

#### Scenario: Two files not attached

- **GIVEN** a complete round of ten lots with 38 of its 40 provenance files attached
- **WHEN** Added renders
- **THEN** the round reads as complete with ten stock items added, and one line says 38 of 40 files are attached and offers to try again.

#### Scenario: Before approval

- **GIVEN** a preparation of ten lots with new Parts
- **WHEN** Ready to add renders
- **THEN** one line says it also attaches provenance files, no lot's steps list one, and opening it says that the photos aren't in them, and that notes and markings are only where a value or a name repeats them.

#### Scenario: Archive too large

- **GIVEN** a round whose archive left out one file of 6 MiB
- **WHEN** Added renders
- **THEN** the archive's line says it is attached and names the file it left out.

### Requirement: Preparing again what a round never made

Added, Records, the lot page and Ready to add SHALL say, from one claim, what a round did with a lot and its changes, name that round, and give the same way on. A lot whose claim was released SHALL be listed as ready to add, marked with the round and the reason. A lot whose claim is live SHALL NOT be.

#### Scenario: Refused lot listed again

- **GIVEN** round 2 settled with a lot's stock refused for its currency
- **WHEN** the operator opens Ready to add
- **THEN** the lot is listed with "Not added in round 2" and the refused currency as the reason.

#### Scenario: Prepared again since

- **GIVEN** the lot was then approved in round 3
- **WHEN** the operator opens round 2 in Added
- **THEN** the refused line says it was prepared again in round 3, links to it, and gives no other way on.

#### Scenario: Round still running its other lots

- **GIVEN** round 2 never added a lot and still has other lots to settle
- **WHEN** the operator opens the lot
- **THEN** it says round 2 didn't add it but isn't finished, and doesn't say it can be prepared again now.

#### Scenario: Excluded lot

- **GIVEN** a refused lot the operator has since excluded
- **WHEN** Added renders
- **THEN** its refused line says the lot is excluded, and not to prepare it again.

#### Scenario: InvenTree can't be read

- **GIVEN** a confirmed change in Records
- **WHEN** the page's read of InvenTree fails
- **THEN** the change says it wasn't checked, and not that it is confirmed.

### Requirement: When a round needs the operator

A round SHALL ask for the operator only while they have something left to do about it, and attention, Added and its count, the header and the Batches page SHALL agree on what that is for the same round. The Batches page speaks only of a batch's latest round. A round SHALL ask while it was approved but not queued, while anything can be recovered, while any result is unknown, and while something it didn't make isn't accounted for. When it can't be shown that nothing is left to do, the round SHALL ask. An unfinished round that the runner is working on SHALL NOT ask, since what isn't known yet may still be answered. What a round didn't make SHALL still be said and counted as not made once nobody is needed for it, unless a later round took it up. A record the operator kept as it was found SHALL be said as kept and not counted, while what it ruled out is counted. Added's filter SHALL cover every round, so a page open on one round of several SHALL link to all of them in its place, and say how many need attention when any do.

What a round fell short in SHALL be accounted for when a later round took it up, when it is a record the operator kept as it was found, or when one of these holds:

- it needed a record the operator kept, and no lot it could be for can be prepared again;
- every lot it could be for is excluded and in no round, and it wasn't to go on a record this round made.

Every lot that uses the same Part or record SHALL count as one a step could be for. A step for a lot that was since split or merged SHALL keep asking.

#### Scenario: Kept as found

- **GIVEN** a settled round that fell short only in a record the operator kept as it was found
- **WHEN** the batch's attention is read
- **THEN** the round isn't listed and doesn't count as failed.

#### Scenario: Cleared change

- **GIVEN** a settled round that added its lot but not a value change
- **WHEN** the operator clears that change in Records
- **THEN** the round still asks.

#### Scenario: Excluded lot

- **GIVEN** a settled round whose only unmade lot was refused
- **WHEN** the operator excludes the lot, then includes it again
- **THEN** the round stops asking, then asks again.

#### Scenario: File missing from a new Part

- **GIVEN** a round that made a new Part but neither its file nor its lot
- **WHEN** the operator excludes the lot
- **THEN** the round still asks, because the Part is there without its file.

#### Scenario: Only by hand

- **GIVEN** a round that made a new Part but not one of its parameters, nor its lot
- **WHEN** a later round adds the lot
- **THEN** the first round still asks, because no round can add the parameter.

### Requirement: The order in What will change

What will change SHALL show the order with its supplier, number and date, each line with its lot, quantity, pack and price, each lot with no line and why, whether lots are received or linked, and whether the round finishes the order. An order made earlier SHALL be shown as Exists.

#### Scenario: New order

- **GIVEN** a preparation with a new order and three lines
- **WHEN** By type shows
- **THEN** the purchase order group has one new order and the order lines group three new lines, all counted in the approve button's total

#### Scenario: Second round

- **GIVEN** a preparation that adds to PO-0012
- **WHEN** By type shows
- **THEN** PO-0012 is shown as Exists, with only the new lines counted

### Requirement: The order in Added

Added SHALL show each order step with its result, the order's number as a link to InvenTree, and its status as last read with the time. An unknown order, line or receive SHALL offer only the recovery that its step allows, in words that say what the choice does.

#### Scenario: Lost receive

- **GIVEN** a receive whose reply was lost, and a check that found nothing
- **WHEN** Added shows it
- **THEN** it offers to receive again, and says that InvenTree won't take it twice

#### Scenario: Left open

- **GIVEN** a finished round that didn't finish the order, and no round has read the order since
- **WHEN** Added shows it
- **THEN** it says that the order was still open when last read, and links to it

#### Scenario: Finished by a later round

- **GIVEN** a round that left the order open, and a later round that completed it
- **WHEN** Added shows both
- **THEN** only the later round says how the order stands now
