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
