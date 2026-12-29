# Capability delta

## ADDED Requirements

### Requirement: The order in What will change

What will change SHALL show the order with its supplier, number and date, each line with its lot, quantity, pack and price, each lot with no line and why, whether lots are received or linked, and whether the round finishes the order. An order made earlier SHALL be shown as Exists.

#### Scenario: New order

- **GIVEN** a preparation with a new order and three lines
- **WHEN** By type shows
- **THEN** the purchase order group has one new order and three new lines, counted in the approve button's total

#### Scenario: Second round

- **GIVEN** a preparation that adds to PO-0012
- **WHEN** By type shows
- **THEN** PO-0012 is shown as Exists, with only the new lines counted

### Requirement: The order in Added

Added SHALL show each order step with its result, the order's number as a link to InvenTree, and its status as last read with the time. An unknown order, line or receive SHALL offer only the recovery that its step allows, in words that say what the choice does.

#### Scenario: Lost receive

- **GIVEN** a receive whose reply was lost, and a check that found nothing
- **WHEN** Added shows it
- **THEN** it offers to receive again, and says that InvenTree won't take it twice

#### Scenario: Left open

- **GIVEN** a finished round that didn't finish the order
- **WHEN** Added shows it
- **THEN** it says that the order is still open, and links to it
