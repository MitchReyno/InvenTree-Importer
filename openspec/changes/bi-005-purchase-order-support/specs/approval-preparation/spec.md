# Capability delta

## ADDED Requirements

### Requirement: Purchase order in the plan

When the batch asks for an order, the frozen plan SHALL name it, new or made by an earlier round, with every value it will send, each lot's line or the reason it has none, whether lots are received or linked, and whether the round finishes the order. A lot whose supplier isn't the order's SHALL be left off it and named. A batch that asks for none SHALL prepare the same plan as before.

#### Scenario: First round

- **GIVEN** two ready lots and an order set to receive
- **WHEN** the operator prepares them
- **THEN** the plan holds one new order, two lines, one issue and two receives

#### Scenario: Another supplier

- **GIVEN** a lot whose own supplier differs from the batch's
- **WHEN** it is prepared
- **THEN** its stock is planned without the order, and the preparation names the lot

#### Scenario: No order

- **GIVEN** a batch with the setting off
- **WHEN** it is prepared
- **THEN** the plan's bytes hold nothing about an order

### Requirement: An order needs a supplier

Preparation SHALL block with `order_supplier_missing` when the batch asks for an order and has no supplier, linking to Batch settings.

#### Scenario: No supplier chosen

- **GIVEN** an order asked for and no supplier
- **WHEN** a lot is prepared
- **THEN** it is blocked, and the issue links to the supplier setting

### Requirement: The supplier part on a line

A line SHALL use the supplier part this plan makes for the lot's Part, else the Part's supplier part with the lot's number, else the only one the Part has with the order's supplier. When the Part has several and none matches, preparation SHALL block with `order_supplier_part_unclear`, listing them.

#### Scenario: Several supplier parts

- **GIVEN** an existing Part with two part numbers at the supplier, and a lot with neither
- **WHEN** it is prepared
- **THEN** the lot is blocked and both numbers are listed

#### Scenario: Only one

- **GIVEN** an existing Part with one part number at the supplier, and a lot with none
- **WHEN** it is prepared
- **THEN** the line uses that supplier part

### Requirement: Lots without a supplier part number

When a lot has no number and its Part has no supplier part with the order's supplier, the batch's setting SHALL decide. Link without a line SHALL plan its stock linked to the order, and name the lot. Ask SHALL block with `order_sku_required`. Placeholder SHALL plan a supplier part whose number is `NO-SKU-` and eight hexadecimal characters, always the same for one Part.

#### Scenario: Link without a line

- **GIVEN** the setting Link without a line and a lot with no number
- **WHEN** it is prepared
- **THEN** its stock names the order, it has no line, and the preparation says so

#### Scenario: Ask

- **GIVEN** the setting Ask for a number and the same lot
- **WHEN** it is prepared
- **THEN** the lot is blocked, and the issue opens its supplier part number

#### Scenario: Placeholder

- **GIVEN** the setting Placeholder and two lots of one new Part with no number
- **WHEN** they are prepared
- **THEN** one supplier part with one placeholder is planned, and both lines use it

### Requirement: Packs on a line

A line's quantity SHALL be the lot's quantity divided by its supplier part's pack size, and its price the lot's unit price multiplied by it. When either doesn't fit exactly in the 5 and 6 decimal places InvenTree keeps, preparation SHALL block with `order_pack_mismatch`, showing the pack size.

#### Scenario: Exact packs

- **GIVEN** 100 pieces at 0.02 and a pack size of 50
- **WHEN** the lot is prepared
- **THEN** the line is 2 at 1.00

#### Scenario: Not exact

- **GIVEN** 100 pieces and a pack size of 30
- **WHEN** the lot is prepared
- **THEN** it is blocked, and the issue shows the pack size

### Requirement: What receiving needs

For a lot that will be received, preparation SHALL block when it has no location (`receive_needs_location`), when its Part is virtual (`receive_virtual_part`), and when it has a price in another currency while InvenTree converts prices on receipt (`order_converts_currency`). It SHALL say before approval when InvenTree will drop a zero price, and when it will use the supplier part's packaging because the lot has none.

#### Scenario: No location

- **GIVEN** a lot with no location and an order set to receive
- **WHEN** it is prepared
- **THEN** it is blocked, and the issue opens its location

#### Scenario: Virtual Part

- **GIVEN** a lot matched to a Part that InvenTree marks virtual
- **WHEN** it is prepared for receiving
- **THEN** it is blocked, because InvenTree would receive it without making stock

#### Scenario: Zero price

- **GIVEN** a lot priced at zero
- **WHEN** it is prepared for receiving
- **THEN** the preparation says that the stock will have no price

#### Scenario: Linked instead

- **GIVEN** the same lot with no location and an order set to link only
- **WHEN** it is prepared
- **THEN** it isn't blocked for its location

### Requirement: An order InvenTree already has

Before planning a new order with a number, preparation SHALL read the supplier's orders, and SHALL block with `order_exists` when one has the same supplier order number, naming and linking it. A list it can't read in full SHALL block as an incomplete read. An order with no number SHALL be planned without this check.

#### Scenario: Made by hand

- **GIVEN** PO-0009 in InvenTree with the same supplier and order number
- **WHEN** the first round is prepared
- **THEN** it is blocked and links to PO-0009

#### Scenario: Number differs in case

- **GIVEN** an InvenTree order whose supplier number differs only in letter case
- **WHEN** the first round is prepared
- **THEN** it is blocked, as the same number

### Requirement: An order that can't take the round

Preparation SHALL read an order an earlier round made. It SHALL block with `order_not_open` while the order is on hold or cancelled, and with `order_deleted` once InvenTree says it is deleted. When it is complete, the lots SHALL be linked to it without lines, and the preparation SHALL say so. A new order SHALL be blocked with `order_needs_responsible` while InvenTree requires a responsible person.

#### Scenario: Complete already

- **GIVEN** a second round, after InvenTree completed the order
- **WHEN** it is prepared
- **THEN** its lots are linked without lines, and no second order is planned

#### Scenario: Cancelled

- **GIVEN** an order someone cancelled
- **WHEN** a later round is prepared
- **THEN** it is blocked, naming the order's status

### Requirement: Warning before an order closes early

When InvenTree completes orders automatically, the round would receive every line, and the batch still has lots to add, preparation SHALL warn that the order will close, that those lots then can't have lines, and which InvenTree setting to turn off. The operator MAY go on.

#### Scenario: Twelve lots

- **GIVEN** automatic completion on, and ten of twelve lots selected
- **WHEN** they are prepared
- **THEN** the warning names the setting and the two lots left

#### Scenario: All lots

- **GIVEN** automatic completion on, and every lot selected
- **WHEN** they are prepared
- **THEN** no such warning is shown

### Requirement: Finishing the order is chosen

A round that receives lots SHALL offer **This finishes the order**. It SHALL start ticked only when the round takes every lot of the batch still to be added. The plan SHALL complete the order only when it is ticked. It SHALL NOT be offered while another line of the order is outstanding, and the page SHALL name that line.

#### Scenario: Last lots

- **GIVEN** a round with the batch's last two lots
- **WHEN** Prepare opens
- **THEN** the box is ticked, and the plan ends by completing the order

#### Scenario: Line of an excluded lot

- **GIVEN** an order with a line for a lot that was then excluded
- **WHEN** the last lots are prepared
- **THEN** the order can't be finished from the app, and the page names the line

#### Scenario: Lots remain

- **GIVEN** a round that leaves lots out
- **WHEN** Prepare opens
- **THEN** the box isn't ticked, and the plan leaves the order open

### Requirement: A line made earlier must still match

When an earlier round made a lot's line but not its stock, preparation SHALL use that line. When its quantity, price or supplier part differs from the lot, it SHALL block with `order_line_differs`, showing both values.

#### Scenario: Refused receive, then prepared again

- **GIVEN** a lot whose line was made and whose receive was refused for its status
- **WHEN** it is corrected and prepared again
- **THEN** no second line is planned

#### Scenario: Quantity changed since

- **GIVEN** that line for 10, and a lot now counted as 9
- **WHEN** it is prepared
- **THEN** it is blocked, and says to change the line in InvenTree or the lot here
