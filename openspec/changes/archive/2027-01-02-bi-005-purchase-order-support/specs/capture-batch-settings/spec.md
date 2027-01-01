# Capability delta

## ADDED Requirements

### Requirement: Purchase order settings

Batch settings SHALL offer **Create a purchase order** directly below the supplier, off in a new batch. On, it SHALL show the order number, purchase date and order notes, and two choices: **Receiving** (receive the lots, or only link their stock) and **Lots without a supplier part number** (link without a line, ask for a number, or use a placeholder). A new choice SHALL start as receive and link without a line. Turning it off SHALL keep every value. While no order is on, an app that can't make orders SHALL keep the setting disabled, say that it isn't set up to make them, and offer a disabled preview of the order number, date and notes kept with the batch. An order that is already on SHALL show there as it does elsewhere, so that it can be turned off, and preparation SHALL block with `order_unavailable` while it is on.

#### Scenario: Turn it on

- **GIVEN** a batch with a supplier
- **WHEN** the operator turns on Create a purchase order
- **THEN** the order fields and both choices show, set to receive and link without a line, and the save is kept

#### Scenario: No supplier

- **GIVEN** a batch marked No supplier, or with none chosen
- **WHEN** the operator turns it on
- **THEN** the setting is saved, and the panel says that the order needs a supplier

#### Scenario: Turned off and on

- **GIVEN** an order set to link only, with a number and notes
- **WHEN** the operator turns the setting off and on again before any round
- **THEN** the same number, notes and choices show

#### Scenario: App that can't make orders

- **GIVEN** an app that only reads InvenTree
- **WHEN** the panel shows a batch with no order on
- **THEN** the setting can't be turned on, and the panel says that the app isn't set up to make purchase orders

### Requirement: Order number and date choices

The order number and purchase date SHALL each offer Auto, None and Manual, Auto first. Auto and None SHALL send no value, and the panel SHALL say so for Auto. A manual number longer than the 64 characters InvenTree keeps SHALL be refused beside the field.

#### Scenario: Auto sends nothing

- **GIVEN** an order whose number is Auto
- **WHEN** the panel shows it
- **THEN** it says that no number will be sent unless one is entered

#### Scenario: Number too long

- **GIVEN** a manual order number of 65 characters
- **WHEN** the operator leaves the field
- **THEN** it is not saved, and the field says that InvenTree keeps 64

### Requirement: Settings of an order already made

Once a round has made the order, Batch settings SHALL show its InvenTree number as a link, and its supplier, order number and date as text that can't be edited. **Create a purchase order** SHALL NOT be turned off while the order exists and isn't cancelled, lost or returned, by a read made for that save. An order the operator kept as found, though it differs, SHALL NOT hold any of these. Receiving and Lots without a supplier part number SHALL stay editable, for later rounds.

#### Scenario: Order made

- **GIVEN** a batch whose first round made PO-0012
- **WHEN** Batch settings opens
- **THEN** PO-0012 links to InvenTree, and its supplier, number and date can't be edited

#### Scenario: Order cancelled or deleted in InvenTree

- **GIVEN** a made order that someone cancelled or deleted in InvenTree, as a later read showed
- **WHEN** the operator turns the setting off and on
- **THEN** the batch plans a new order, and the earlier round is unchanged

#### Scenario: InvenTree can't be read

- **GIVEN** a made order, and an InvenTree that doesn't answer
- **WHEN** the operator turns the setting off
- **THEN** the save is refused, saying the order couldn't be read, and nothing changes

#### Scenario: Saved from an older page

- **GIVEN** a page opened before the order was made
- **WHEN** it saves a different supplier
- **THEN** the save is refused, naming the order, and nothing changes

## REMOVED Requirements

### Requirement: Disabled purchase-order controls

**Reason**: The controls become working settings.

**Migration**: "Purchase order settings", "Order number and date choices" and "Settings of an order already made" replace it. The values already kept with a batch are used as they are.
