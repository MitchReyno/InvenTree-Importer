# Capability delta

## MODIFIED Requirements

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
