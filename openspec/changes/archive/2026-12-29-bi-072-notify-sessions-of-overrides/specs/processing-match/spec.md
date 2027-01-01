## ADDED Requirements

### Requirement: A stale match note leaves the lot in Match

A Research output whose match note gave the lot a search key SHALL still go stale when what it relies on changes, and its session SHALL be told. While its note is valid for the lot's identity revision and Capture binding, its being stale SHALL NOT hold the lot's stages, refuse an answer to the lot's match question or block validation, and its keys SHALL still be searched.

#### Scenario: Quantity edited after a note

- **GIVEN** a cleared lot whose Research output added the cross-reference 1N914 and relies on the quantity
- **WHEN** the operator changes the lot's quantity
- **THEN** the output is stale and its session is told, Research and Images may still run, Check again still searches 1N914, and Research can publish again.

#### Scenario: Quantity edited while the note's question is open

- **GIVEN** a match question on a Part found only by that note's key
- **WHEN** the operator changes the quantity and then answers new Part
- **THEN** the answer is accepted and the lot's stages may run.

### Requirement: What a lot is doesn't rely on its quantity

A Research identity amendment SHALL NOT rely on the lot's quantity. The server SHALL refuse one that names it, as correctable, naming the field to remove.

#### Scenario: Amendment naming the quantity

- **WHEN** Research publishes an amendment whose relied-on fields include `quantity`
- **THEN** it is refused, naming that field, and the same amendment without it is accepted and stays current when the quantity changes.

### Requirement: A stale amendment holds the lot

While an amendment merged into a lot's identity is stale, the lot's Research and Images SHALL wait, its match question SHALL NOT be answered and validation SHALL refuse it. Checking again on the same identity SHALL NOT release it.

#### Scenario: Evidence behind an amendment deleted

- **GIVEN** a cleared lot whose merged amendment cites a document
- **WHEN** the operator deletes that document
- **THEN** the lot's stages wait, and still wait after Check again.

### Requirement: Research match notes only add keys

A new `research/1` SHALL add its match notes' keys to its lot's search and SHALL remove none. A key the lot already has at the same strength, however it is spelled, SHALL record no identity work and request no search. A key the output leaves out SHALL still be searched until the notes expire. An output going stale before its note is applied SHALL NOT lose its keys. A new key past what the lot can hold SHALL be refused as correctable, naming the limit.

#### Scenario: A name left out

- **GIVEN** a lot decided as new Part after Research's note 1N914 found a Part
- **WHEN** Research publishes again naming only 1N4448, which finds nothing
- **THEN** Match searches both names, keeps the decision and asks nothing.

#### Scenario: The same names again

- **GIVEN** a cleared lot whose note named 1N914
- **WHEN** Research publishes again naming 1n914
- **THEN** the output is stored, nothing is searched, and Research can publish again at once.

#### Scenario: A house number that is a supplier's SKU

- **GIVEN** a lot searched with TK-1N4148 as a house number
- **WHEN** Research publishes a note naming TK-1N4148 as a SKU
- **THEN** Match searches again with it as a SKU, which can find a Part alone.

#### Scenario: A new name that finds a Part

- **WHEN** Research publishes again with a new name that finds another InvenTree Part
- **THEN** Match searches it and asks the operator about that Part.

#### Scenario: Stale before it is applied

- **GIVEN** an output with a new name, relying on the quantity, waiting to be applied
- **WHEN** the operator changes the quantity
- **THEN** the output is stale and its session is told, and the name is still searched.

### Requirement: An operator's identifiers stay their own

On a lot the operator added, Match SHALL keep the identifiers they confirmed apart from the keys Research adds. Once a decision puts the lot on an existing Part, those identifiers SHALL stay the lot's core keys, and a note's key SHALL NOT become the operator's.

#### Scenario: A note while filling what's missing

- **GIVEN** an operator's lot decided as add stock and fill what's missing on the Part its MPN found
- **WHEN** Research publishes a note with a cross-reference that finds nothing
- **THEN** the decision stays in force, and Check again keeps it.

## MODIFIED Requirements

### Requirement: No outcome carries across identities

When the identity core changes, settlement SHALL decide afresh among identify, unresolved, clear and a candidates question. A decision SHALL carry forward only within the same identity revision. Research match notes SHALL expire when the identity revision changes, or when Capture rebinds the lot other than by an answer to its match question. The next search SHALL use the new core keys. Decisions, answers and stage starts SHALL use only notes that haven't expired.

#### Scenario: New Part, then a new weak identity

- **GIVEN** a lot decided as New Part
- **WHEN** Examine publishes a new identity for it with no strong key
- **THEN** Research starts in identify mode and Images waits, rather than both running in full under the earlier decision.

#### Scenario: A note from an earlier identity

- **GIVEN** a cleared lot whose full-mode Research note named the cross-reference TK-OLD, and whose search on it found nothing
- **WHEN** an amendment that doesn't cite the note refines the MPN, and InvenTree now has a Part found only by TK-OLD
- **THEN** the new identity's search leaves TK-OLD out, and no question about that Part is asked.

#### Scenario: New operator identifiers

- **GIVEN** an operator lot decided as add stock on its confirmed MPN
- **WHEN** the operator confirms another MPN that finds the same Part
- **THEN** Match asks again rather than recording the earlier decision for the new identifiers.

#### Scenario: Accepting the Part a note found

- **GIVEN** a match question on a Part found only by a Research note's key
- **WHEN** the operator answers add stock, or add stock and fill what's missing
- **THEN** the note stands, the stages that answer runs may start, and Check again searches the note's key and keeps the decision.

#### Scenario: Unlinked after accepting

- **GIVEN** that decision
- **WHEN** the operator moves the lot to another Part, or off every Part
- **THEN** the lot's stages wait, and its next search leaves the note's key out.
