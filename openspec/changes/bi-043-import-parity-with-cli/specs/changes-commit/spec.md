## MODIFIED Requirements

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

- **GIVEN** a stock item, under a plan before `/4`, whose create result is unknown
- **WHEN** Added renders
- **THEN** it says the item's result isn't known yet and is checked by its import reference, offers no create-again action, and updates once the result is known.

#### Scenario: Lost create under the `/4` plan

- **GIVEN** a stock create under a `/4` plan, on the owned test inventory or a designated server, whose response was lost before any primary key was retained
- **WHEN** Added renders, whatever the connection now says about where approvals write, including after a read-only restart or before the connection is read
- **THEN** it says it isn't known whether the lot was added to where approvals now write (a designated server by its label; otherwise, or before the connection is read, InvenTree), names the Part and location to inspect there, takes the operator's answer, never mentions an import reference, offers no create-again action, and keeps the lot's later rounds blocked until an answer settles it.

#### Scenario: Matched stock under the `/4` plan

- **GIVEN** a stock create under a `/4` plan whose result is unknown but whose primary key was retained
- **WHEN** Added renders
- **THEN** it says the lot's result isn't known yet and names the matched stock item, never mentions an import reference, and offers no create-again action.

#### Scenario: Run that names no plan

- **GIVEN** a run read without its plan's capability and a stock create whose result is unknown
- **WHEN** Added renders
- **THEN** it makes no import-reference claim and uses the `/4` wording: the result isn't known yet when a record is matched, otherwise which Part and location to inspect.

## ADDED Requirements

### Requirement: Added failures

Each failure in Added SHALL come with its own fix, and never a plain retry that could duplicate a record:

- an attachment never sent offers its retry;
- a stock item left without its intake barcode says so, and that a lost link may still put the barcode on it;
- a value InvenTree refused is named and linked to where it is set: its Part record or lot in Review, or its draft in Capture;
- a create with no retained record names the record to look for in InvenTree.

#### Scenario: Refused value

- **GIVEN** a round whose only failure is a refused parameter template
- **WHEN** Added renders
- **THEN** it says InvenTree refused the template's units and nothing was created, links to the draft, and counts nothing as unknown.

#### Scenario: Refused update

- **GIVEN** a round that filled an existing parameter with a value InvenTree refused
- **WHEN** Added renders
- **THEN** it says InvenTree refused the new value and the value wasn't changed, links to the Part record in Review, and offers no check.

#### Scenario: Refused upload

- **GIVEN** a stock photo whose upload InvenTree answered with a 400
- **WHEN** Added renders
- **THEN** it says it isn't known whether InvenTree kept the file, names the item to look on, and never says nothing was created.

#### Scenario: Create still being sent

- **GIVEN** a create the runner has sent and has no answer for yet
- **WHEN** Added renders
- **THEN** it says InvenTree may be adding it now and its result isn't known yet, and names nothing to look for.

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

An uncertain stock result SHALL be checked as the run's own plan allows, whatever the current connection: by import reference under a plan before `/4`. Under `/4` and later, whose stock create carries no import reference, Added SHALL say the result isn't known yet when a record is matched, and otherwise which Part and location to look in.

#### Scenario: Fifth plan version

- **GIVEN** a stock create under a `/5` plan whose response was lost before any primary key was retained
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

Ready to add SHALL say in one line how many records can get a provenance file, and what a file holds and leaves out. Added SHALL show each round's files as one line apart from its lots' steps, with how many are attached, why any isn't, and one action that tries them all again. Files SHALL NOT count as uncertain, refused or needing attention, or change what the round says.

#### Scenario: Two files not attached

- **GIVEN** a complete round of ten lots with 38 of its 40 provenance files attached
- **WHEN** Added renders
- **THEN** the round reads as complete with ten stock items added, and one line says 38 of 40 files are attached and offers to try again.

#### Scenario: Before approval

- **GIVEN** a preparation of ten lots with new Parts
- **WHEN** Ready to add renders
- **THEN** one line says it also attaches provenance files, no lot's steps list one, and opening it says that the photos aren't in them, and that notes and markings are only where a value or a name repeats them.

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
