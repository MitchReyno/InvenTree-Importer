# capture-inference-preferences Specification

## Purpose

Separate requested automation from reviewed values so quantities, order context and shared tags remain attributable and correctable.

## Requirements

### Requirement: Evidence-derived quantity proposals

Removing Batch settings Quantity mode SHALL NOT remove exact per-lot review/correction or overwrite an existing human count. Agent quantities SHALL be evidence-grounded proposals carrying supporting evidence and estimated/inferred provenance. No defensible estimate SHALL produce an operator question. Proposed quantities MUST NOT become executable stock counts without explicit human review and the existing approval path; provider unavailability SHALL be shown honestly.

#### Scenario: Reasonable estimate for review

- **GIVEN** evidence sufficient for a defensible estimate and no chosen exact human count
- **WHEN** processing returns a quantity suggestion
- **THEN** Review labels its source/estimated status, allows correction or acceptance per physical lot and requires approval before any stock effect.

#### Scenario: Evidence cannot establish current count

- **GIVEN** an opened packet with only an ordered quantity or no defensible estimate
- **WHEN** processing considers current stock quantity
- **THEN** it asks for a count instead of inventing a usable quantity, and unresolved stock remains blocked without discarding other work.

#### Scenario: Older suggestion after a human correction

- **GIVEN** an exact human count or newer evidence revision
- **WHEN** an older attempt publishes an estimate
- **THEN** it remains stale history and cannot replace the human value or satisfy current review.

### Requirement: Auto None and Manual order context

Order/receipt number and purchase date SHALL each represent Auto, None and Manual as distinct intent. New fields default to Auto; manual numbers remain exact text and manual dates remain valid calendar dates. Auto SHALL mean evidence-derived proposal, not invented numbering or today's date; unresolved Auto SHALL remain unknown for review. An order SHALL be sent with no number or date for an unresolved Auto or a None, and its preparation SHALL say so, and that InvenTree dates such an order the day it is made. Hidden fields SHALL preserve retained values, and only an approved round SHALL make an order.

#### Scenario: New batch preview

- **GIVEN** a new batch with no explicit order context
- **WHEN** Create a purchase order is turned on
- **THEN** number and date initially show Auto, None and manual entry are represented by the reusable components, and only the setting itself is saved.

#### Scenario: Retained manual date and number

- **GIVEN** an imported or previously retained manual order reference and calendar date
- **WHEN** the panel loads or new evidence arrives
- **THEN** those values remain manual and unchanged; Auto extraction cannot overwrite them and date display introduces no timezone shift.

#### Scenario: Auto with nothing found

- **GIVEN** an order whose number and date are Auto, and no proposal for either
- **WHEN** its first round is prepared
- **THEN** the plan sends neither, and the preparation says that the order will have no supplier number and will be dated the day it is made

### Requirement: Shared manual and automatic Part tags

Shared part tags SHALL support explicit manual tags and an independent Auto checkbox, allowing manual-only, automatic-only, both or neither. Manual tags SHALL remain attributable. With Auto on, Research SHALL consider tags for each new Part it researches in full mode, and suggest none when nothing is worth a tag. The Auto checkbox's help text SHALL say that a Part whose Research has finished gets suggestions only after Start fresh. Suggestions SHALL be reviewable, compared by name as InvenTree compares tags, and scoped to the shared Part rather than repeated for its lots. A suggestion SHALL NOT be applied until the operator accepts it. Turning Auto off SHALL stop suggestions being made and offered, and SHALL keep tags already accepted. Existing-Part reuse MUST NOT silently authorize replacement of its tags. Removing a manual or accepted tag SHALL NOT be undone by replaying older automatic output.

#### Scenario: Manual plus Auto

- **GIVEN** manual tags and Auto enabled
- **WHEN** processing proposes additional tags
- **THEN** Review distinguishes human tags from suggestions, deduplicates accepted values and applies only approved supported new-Part effects once per shared Part.

#### Scenario: Auto disabled or existing Part reused

- **GIVEN** Auto disabled or an existing inventory Part selected
- **WHEN** capture context is processed
- **THEN** no automatic tags are added while disabled and no existing-Part tag collection is changed; unsupported requested effects are explained rather than implied saved to inventory.

#### Scenario: Auto turned off after suggestions

- **GIVEN** a Part with the suggestions `audio`, which the operator accepted, and `germanium`, which they didn't
- **WHEN** they turn Auto off
- **THEN** the Part keeps `audio`, and `germanium` is no longer offered.

#### Scenario: Auto turned on after Research

- **GIVEN** a Part whose Research finished with Auto off
- **WHEN** the operator turns Auto on in Batch settings
- **THEN** its help text says finished Parts get suggestions only after Start fresh, and the Part has none until then.

#### Scenario: Migrate capture-only tags

- **GIVEN** existing human capture tags and exact quantities
- **WHEN** the new schema is read
- **THEN** tags map to manual intent with Auto off, old values and provenance remain readable and neither tags nor quantities become newly approved effects.
