# Changes commit delta

## MODIFIED Requirements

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
