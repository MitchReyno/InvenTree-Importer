## ADDED Requirements

### Requirement: The identity revision follows what the identity says

A lot's identity revision SHALL advance only when what its identity says changes: its MPN, manufacturer, aliases with their kinds, or which of them could not be determined, an operator's SKU counting as an alias. Which proposal, stage or operator gave a value, and match notes other than aliases, SHALL NOT count. A lot that keeps its revision SHALL keep Research's match notes.

#### Scenario: The same identifiers from a new identity

- **GIVEN** a lot at identity revision 3 whose identity gives MPN 74HC00 by Texas Instruments
- **WHEN** Examine's identity replaces a stale one with the same MPN, manufacturer and aliases
- **THEN** the lot stays at revision 3, and its outcome stays in force

#### Scenario: The same identifiers after a note's Part was accepted

- **GIVEN** a lot decided as add stock on a Part only Research's match note found
- **WHEN** Examine publishes the same MPN, manufacturer and aliases again
- **THEN** Match still searches the note's key, the decision stays in force, and nothing is asked

#### Scenario: The same identifiers at a higher confidence

- **GIVEN** a lot at identity revision 3 whose current identity gives MPN 74HC00 at Low
- **WHEN** Examine publishes the same MPN, manufacturer and aliases with the MPN at High
- **THEN** the new identity is stored, the lot stays at revision 3, and its outcome stays in force

#### Scenario: The operator confirms Examine's identifiers

- **GIVEN** a lot at identity revision 3 from Examine's identity
- **WHEN** the operator confirms the same MPN and manufacturer
- **THEN** the lot stays at revision 3

#### Scenario: The operator corrects the MPN

- **GIVEN** a lot at identity revision 3 whose operator identity gives MPN 74HC00
- **WHEN** the operator corrects the MPN to 74HCT00
- **THEN** the lot moves to revision 4, and outputs published under revision 3 are no longer current

#### Scenario: The operator changes only a SKU

- **GIVEN** a lot at identity revision 3 whose operator identity gives MPN 74HC00 and supplier SKU 296-1563-5-ND
- **WHEN** the operator changes the SKU to 296-1564-5-ND
- **THEN** the lot moves to revision 4

#### Scenario: A new alias

- **GIVEN** a lot at identity revision 3
- **WHEN** an amendment merged by the app adds the alias SN74HC00N
- **THEN** the lot moves to revision 4, and Match searches again

#### Scenario: Changed and changed back

- **GIVEN** a lot at identity revision 3 giving MPN 74HC00
- **WHEN** its identity changes to 74HCT00 and later back to 74HC00
- **THEN** the lot moves to revision 4 and then 5, and outputs published under revision 3 stay not current

## MODIFIED Requirements

### Requirement: Stage work is sealed with the binding

Each queued `/7` Research or Images attempt SHALL seal the lot's Capture binding with its Match outcome. An attempt works under the binding and outcome of the latest `match` item it applied, or else those it was sealed with. One that works under no Match outcome SHALL NOT start or resume and SHALL NOT hold a place in the slot queue. The same holds for one that works under another binding or outcome revision than the lot's, unless its binding can continue and its session has a `match` item waiting that gives it the lot's current outcome. When Match's search settles, each stage that the outcome runs, and whose current work, finished or not, is under a binding that cannot continue, SHALL be queued again under that outcome. Cancelled or failed work SHALL stay as it is when the search keeps the outcome.

#### Scenario: Operator lot moved between drafts

- **GIVEN** an operator lot on draft A confirming MPN A, cleared by Match, with Research queued
- **WHEN** it is moved to draft B confirming MPN B with its maker, by Review or any other path
- **THEN** Research does not start from the old outcome; Match searches MPN B, and the stages are queued again under the result, sealed with draft B.

#### Scenario: Moved to a draft with the same identifiers

- **GIVEN** an operator lot on a draft, cleared by Match, with Research queued
- **WHEN** it is moved to another draft confirming the same identifiers
- **THEN** the search keeps the outcome and its revision, and Research is queued again sealed with the new draft; the attempt sealed with the old one never resumes.

#### Scenario: New Part that could not be queued

- **GIVEN** a lot decided as add stock, with Images queued, in a batch at its job limit
- **WHEN** the operator answers New Part, whose new Research job doesn't fit
- **THEN** the decision is recorded, the Images attempt sealed under add stock neither starts nor holds a place ahead of other lots' sessions, and the operator can Start the stages once the batch has room.

### Requirement: A lot waits until it is matched without its stale amendment

From when a merged amendment goes stale until the lot has been matched again without it, the lot's Research and Images SHALL wait, its match question SHALL NOT be answered and validation SHALL refuse it. Where the new match lets Research run, it SHALL then be able to amend the identity again.

#### Scenario: An amendment waiting to be applied

- **GIVEN** a lot whose amendment gave an MPN that Examine's identity didn't, and a second amendment from its Research that isn't applied yet
- **WHEN** the first goes stale and is dropped, which changes what the identity says
- **THEN** the second is superseded, and Research can publish it again on the new identity.

#### Scenario: An amendment waiting while what the identity says stays the same

- **GIVEN** a lot with two merged amendments giving the same identifiers, and a third that isn't applied yet
- **WHEN** the first alone goes stale, and is dropped before the third is reached
- **THEN** the third is still applied, because the identity it was built on says the same.

#### Scenario: A waiting amendment reached before the drop

- **GIVEN** that lot, with the first stale but not dropped yet
- **WHEN** the server comes to apply the third
- **THEN** the third is superseded, and Research is told in a turn that it wasn't applied, even when its work had finished
- **AND** the first is still dropped, and Research can publish the third again.

#### Scenario: Research that began with the dropped amendment had finished

- **GIVEN** a lot with two merged amendments giving the same identifiers, whose Research began with both and has finished
- **WHEN** the first goes stale and is dropped
- **THEN** Research stays finished with its output, in the same session, and is told of the drop there
- **AND** when its group had failed after it finished, its output still counts, whichever of the drop and the recovery comes first.
