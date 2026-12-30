# Changes commit delta

## ADDED Requirements

### Requirement: When a round needs the operator

A round SHALL ask for the operator only while they have something left to do about it, and attention, Added, the header and the Batches page SHALL agree on what that is. A round SHALL ask while it was approved but not queued, while anything can be recovered, while any result is unknown, and while something it didn't make isn't accounted for. When it can't be shown that nothing is left to do, the round SHALL ask.

What a round didn't make SHALL be accounted for when a later round took it up, when the operator kept the record as it was found, or when no lot that needs it is open and one of these holds:

- the round left it out because it needed a record the operator kept;
- InvenTree already had what it would add;
- every lot it was for is in a later round, excluded, or was split or merged into others that ask for it themselves, and it wasn't to go on a record this round made.

A change to an existing Part SHALL also be accounted for once the operator has cleared it for every lot that had confirmed it, and so SHALL a company or file that was only for it. Another lot's own change to the same Part SHALL NOT keep it asking. Only a lot that confirms a change SHALL count as one it can be sent again for.

#### Scenario: Kept as found

- **GIVEN** a settled round whose only unmade step is one whose record the operator kept as it was found
- **WHEN** the batch's attention is read
- **THEN** the round isn't listed and doesn't count as failed.

#### Scenario: Cleared change

- **GIVEN** a settled round that added its lot but not a value change, which someone else had made impossible
- **WHEN** the operator clears that change in Records
- **THEN** the round stops asking. Until then it asks.

#### Scenario: Excluded lot

- **GIVEN** a settled round whose only unmade lot was refused
- **WHEN** the operator excludes the lot, then includes it again
- **THEN** the round stops asking, then asks again.

#### Scenario: Only by hand

- **GIVEN** a round that made a new Part but not one of its parameters, nor its lot
- **WHEN** a later round adds the lot
- **THEN** the first round still asks, because no round can add the parameter.

## MODIFIED Requirements

### Requirement: Added failures

Each failure in Added SHALL come with its own fix, and never a plain retry that could duplicate a record:

- an attachment never sent offers its retry;
- a stock item left without its intake barcode says so, and that a lost link may still put the barcode on it;
- a value InvenTree refused is named and linked to where it is set: its Part record or lot in Review, or its draft in Capture;
- a create with no retained record names the record to look for in InvenTree;
- a step no round can send any more says to do it in InvenTree and links to the record it goes on there, when that record is known. It links to no other page, except that a change confirmed in Records also says to clear it there and links to it.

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

#### Scenario: Step left to do by hand

- **GIVEN** a round that added a stock item but whose barcode link InvenTree refused
- **WHEN** Added renders
- **THEN** it says to do it on the stock item in InvenTree, and its one link opens that item there.
