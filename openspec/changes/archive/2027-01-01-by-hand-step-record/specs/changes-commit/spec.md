# Changes commit delta

## MODIFIED Requirements

### Requirement: Added failures

Each failure in Added SHALL come with its own fix, and never a plain retry that could duplicate a record:

- an attachment never sent offers its retry;
- a stock item left without its intake barcode says so, and that a lost link may still put the barcode on it;
- a value InvenTree refused is named and, while a round can still send it, linked to where it is set: its Part record or lot in Review, or its draft in Capture;
- a create with no retained record names the record to look for in InvenTree;
- a step no round can send any more says to do it by hand in InvenTree, and links to the record it goes on there and to nothing else. When that record was since found deleted it says so instead, and links to nothing. While Added has no address for InvenTree it says the same without the link. An archived batch says and links the same.

A step to do by hand SHALL get that advice only once its round is over and the record it goes on is known, and never when:

- it was to create a Part, stock item, location, company, category, parameter template, a template's link to a category, an order or an order line, or to issue an order;
- InvenTree already had what it was to add, or nobody needs it any more;
- what stopped it was a deleted record, other than the value it was to change, a barcode already on an item or left off on purpose, or an order or order setting that wasn't as planned. The step's reason says that already.

#### Scenario: Refused value

- **GIVEN** a round whose only failure is a parameter template InvenTree refused, naming its units
- **WHEN** Added renders
- **THEN** it says InvenTree refused the template's units and nothing was created, links to the draft, and counts nothing as unknown.

#### Scenario: Refused update

- **GIVEN** a round that added every lot of its Part, and filled an existing parameter with a value InvenTree refused
- **WHEN** Added renders
- **THEN** it says InvenTree refused the new value and the value wasn't changed, links to the Part in InvenTree when its address is known, and offers no check.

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
- **THEN** it says to set it on the stock item in InvenTree, and its one link, when InvenTree's address is known, opens that item there.

#### Scenario: Record of a step to do by hand deleted

- **GIVEN** that round, and a later one that found the item or its Part deleted
- **WHEN** Added renders, whether or not the batch is archived
- **THEN** it says the item was deleted in InvenTree, so it can't be done there either, and links to nothing.
