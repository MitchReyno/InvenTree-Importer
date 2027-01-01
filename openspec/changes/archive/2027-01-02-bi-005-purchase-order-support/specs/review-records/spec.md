# Capability delta

## ADDED Requirements

### Requirement: Which supplier part a lot was bought as

When a lot on an order can't be tied to one of its Part's supplier parts, Records SHALL list those of the order's supplier with their numbers and pack sizes, and SHALL let the operator choose one for the lot, or say that it has no number. The choice SHALL count only while the lot has the same Part and number and the order the same supplier.

The list SHALL include a supplier part that another lot of the Part adds to it, and say so. A choice that counts, but that the Part no longer has, SHALL be asked about again, whatever else the lot's number matches. Lots made by a split, or by a merge of lots that agree, SHALL keep the choice, which counts for them by the same rule.

When the lot would go on a supplier part only once another lot has added it, Records SHALL also say what happens before that.

#### Scenario: Choose the existing one

- **GIVEN** a lot with a cut-tape number, and a Part with only the reel's
- **WHEN** the operator chooses the reel's in Records
- **THEN** the choice is kept, and the next preparation puts the lot on that supplier part

#### Scenario: Number corrected since

- **GIVEN** that choice, and the lot's number then corrected
- **WHEN** it is prepared
- **THEN** the choice isn't used, and the corrected number is compared

#### Scenario: Part changed since

- **GIVEN** that choice, and a lot then matched to another Part
- **WHEN** it is prepared
- **THEN** the choice isn't used, and Records asks again if it needs one

#### Scenario: Another lot adds the supplier part

- **GIVEN** a Part with no supplier part from the supplier, and two lots of it, one of which adds the reel's number
- **WHEN** Records shows the other
- **THEN** it offers the reel's, says that another lot adds it, and gives the same result as preparing both lots

#### Scenario: The chosen one was deleted

- **GIVEN** a lot with a cut-tape number whose operator chose the reel's, which was then deleted in InvenTree
- **WHEN** it is prepared, and the Part has the cut tape's
- **THEN** it is asked about again, and isn't put on the cut tape's line

### Requirement: A new supplier can be chosen for a Part

A supplier drafted in the batch SHALL be offered wherever one of its Parts chooses a supplier, marked as new, and SHALL be listed under Companies. The batch SHALL keep it while a Part names it, even when its settings choose another. Once a round has made it, its record and the Part's own SHALL show it as created.

#### Scenario: Chosen for a new Part

- **GIVEN** a supplier typed in Capture and a new Part
- **WHEN** the operator opens the Part's supplier picker
- **THEN** the new supplier is offered, and choosing it lets a supplier part number be entered

#### Scenario: Settings changed since

- **GIVEN** a new Part whose supplier is the batch's new one
- **WHEN** Capture's settings are changed to an existing supplier
- **THEN** the Part keeps the new supplier, and a round that adds it makes that supplier

#### Scenario: After the round

- **GIVEN** a round that made the supplier
- **WHEN** Records opens
- **THEN** the supplier is shown as created, not as new

### Requirement: Placeholder numbers are shown as placeholders

A supplier part number that the app made up SHALL be shown as "Placeholder" beside the number, wherever Review or Changes shows it, and never as the supplier's own number.

#### Scenario: Placeholder in Records

- **GIVEN** a Part whose planned supplier part has a placeholder number
- **WHEN** Records shows it
- **THEN** it reads Placeholder beside the number, and says that the supplier gave none
