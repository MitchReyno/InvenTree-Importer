# Capability delta

## ADDED Requirements

### Requirement: Purchase order in the plan

When the batch asks for an order, the frozen plan SHALL name it, new or made by an earlier round, with every value it will send, each lot's line or the reason it has none, whether lots are received or linked, and whether the round finishes the order. A lot that neither follows the batch's supplier nor names the same one SHALL be left off it and named, one whose supplier is unknown among them. A batch that asks for none SHALL prepare the same plan as before.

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

#### Scenario: Merged from two suppliers

- **GIVEN** a lot merged from two suppliers' lots, whose supplier is unknown
- **WHEN** it is prepared
- **THEN** it is left off the order, and the preparation says how to put it on

### Requirement: An order needs a supplier

Preparation SHALL block with `order_supplier_missing` when the batch asks for an order and has no supplier, linking to Batch settings.

#### Scenario: No supplier chosen

- **GIVEN** an order asked for and no supplier
- **WHEN** a lot is prepared
- **THEN** it is blocked, and the issue links to the supplier setting

### Requirement: The supplier part on a line

A line SHALL use the supplier part chosen for the lot, else the one with the lot's number, among those the lot's Part has with the order's supplier and the one this plan makes for it. A chosen one that is no longer there SHALL be asked about again, whatever the number matches. A lot with no number SHALL use the only one there. Otherwise, or when a planned one shared by several lots has another number than the lot, preparation SHALL block with `order_supplier_part_unclear`, and Records SHALL offer the choice.

#### Scenario: Several supplier parts

- **GIVEN** an existing Part with two part numbers at the supplier, and a lot with neither
- **WHEN** it is prepared
- **THEN** the lot is blocked and both numbers are listed

#### Scenario: Another packaging

- **GIVEN** an existing Part whose only DigiKey number is the reel's, and a lot with the cut-tape number
- **WHEN** it is prepared
- **THEN** the lot is blocked, both numbers are shown, and the operator can choose the existing one

#### Scenario: Only one

- **GIVEN** an existing Part with one part number at the supplier, and a lot with none
- **WHEN** it is prepared
- **THEN** the line uses that supplier part

### Requirement: A number its Part doesn't have yet

When a lot has a number, its Part has no supplier part with the order's supplier and none is planned, preparation SHALL block with `order_sku_required`, naming the number. The issue SHALL open the field that adds it to the Part, and SHALL let the operator say that the lot has no number.

#### Scenario: First order from this supplier

- **GIVEN** an existing Part never bought from this supplier, and a lot whose label shows its number
- **WHEN** it is prepared
- **THEN** it is blocked, and the issue offers to add that number as a supplier part

#### Scenario: Misread label

- **GIVEN** the same lot, whose number the operator says isn't one
- **WHEN** it is prepared again
- **THEN** the setting for lots without a number decides

### Requirement: Where a lot's supplier part number comes from

A lot's number SHALL be the one the operator confirmed for it, else the one read from its evidence. One that Research found SHALL NOT count, since nothing says whose it is. A number read with no supplier SHALL count as the order's supplier's, whether read as a supplier's, house or distributor number, and one known to be another supplier's SHALL NOT count. Of several from one source, the only one its Part has or will have there SHALL be used. Otherwise several SHALL count as unclear, or as missing when the Part has none there and will have none, and never as no number.

#### Scenario: Read but not confirmed

- **GIVEN** a lot whose label shows a cut-tape number that nobody confirmed, and a Part with only the reel's
- **WHEN** it is prepared
- **THEN** the lot is blocked as unclear, not put on the reel's supplier part

#### Scenario: Another supplier's number

- **GIVEN** a lot whose label shows a number that Records gives to another supplier
- **WHEN** it is prepared
- **THEN** that number isn't compared, and the lot counts as having none

#### Scenario: Several numbers on one label

- **GIVEN** a label with a house number and the supplier's number, and a Part that has the second
- **WHEN** it is prepared
- **THEN** the line uses the Part's supplier part, with nothing asked

#### Scenario: Two packagings of a new Part

- **GIVEN** two lots of one new Part, whose labels show different numbers
- **WHEN** they are prepared
- **THEN** the lot whose number isn't the planned one is blocked, and can choose it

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
- **WHEN** the lot is prepared and received
- **THEN** the line and the receive are for 2 at 1.00, and the stock is 100 pieces at 0.02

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

Before planning a new order with a number, preparation SHALL read the supplier's orders, and SHALL block with `order_exists` when one that isn't cancelled, lost or returned has the same supplier order number, naming and linking it. A list it can't read in full SHALL block as an incomplete read. A number InvenTree refuses, over 64 characters or read as HTML, SHALL block with `order_number_unusable`. An order with no number SHALL be planned without this check.

#### Scenario: Made by hand

- **GIVEN** PO-0009 in InvenTree with the same supplier and order number
- **WHEN** the first round is prepared
- **THEN** it is blocked and links to PO-0009

#### Scenario: Replacing a cancelled order

- **GIVEN** an order the batch made that was cancelled, and the setting turned off and on
- **WHEN** the next round is prepared
- **THEN** a new order with the same number is planned

#### Scenario: Number differs in case

- **GIVEN** an InvenTree order whose supplier number differs only in letter case
- **WHEN** the first round is prepared
- **THEN** it is blocked, as the same number

### Requirement: An order that can't take the round

Preparation SHALL read an order an earlier round made. It SHALL block with `order_not_open` while the order is on hold, and with `order_ended` once it is cancelled, lost, returned or deleted, saying that turning the setting off and on starts a new one. When it is complete, the lots SHALL be linked to it without a line or receive, and the preparation SHALL say so. A new order SHALL be blocked with `order_needs_responsible` while InvenTree requires a responsible person.

#### Scenario: Complete already

- **GIVEN** a second round, after InvenTree completed the order
- **WHEN** it is prepared
- **THEN** its lots are linked without lines, and no second order is planned

#### Scenario: Cancelled

- **GIVEN** an order someone cancelled
- **WHEN** a later round is prepared
- **THEN** it is blocked, and says how to start a new order or go on without one

### Requirement: Warning before an order closes early

When InvenTree completes orders automatically, the round would receive every line, and it doesn't finish the order itself, preparation SHALL warn that the order will close, name any lots still to add, which then can't have lines, and say which InvenTree setting to turn off. The operator MAY go on.

#### Scenario: Twelve lots

- **GIVEN** automatic completion on, and ten of twelve lots selected
- **WHEN** they are prepared
- **THEN** the warning names the setting and the two lots left

#### Scenario: All lots

- **GIVEN** automatic completion on, and every lot selected
- **WHEN** they are prepared
- **THEN** no such warning is shown, since the round finishes the order

#### Scenario: All lots, with the order to stay open

- **GIVEN** automatic completion on, every lot selected, and This finishes the order unticked
- **WHEN** they are prepared
- **THEN** the warning says InvenTree will complete the order, and nothing says it stays open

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

### Requirement: A line made earlier is found and compared

Preparation SHALL look for each lot's own reference in the order's lines. One that equals the lot SHALL be used while the order is open. One with another quantity, price or supplier part, or a second with the same reference, SHALL block with `order_line_differs`. A line whose lot is gone, or excluded with nothing received, SHALL be named in a warning.

#### Scenario: Completed with the line outstanding

- **GIVEN** a lot whose line was never received, on an order someone completed
- **WHEN** it is prepared
- **THEN** its stock is linked to the order, and the line is left as it is

#### Scenario: Line deleted

- **GIVEN** a lot whose unreceived line someone deleted in InvenTree
- **WHEN** it is prepared again
- **THEN** a new line is planned

#### Scenario: Lot split since

- **GIVEN** a lot that was split after its line was made
- **WHEN** its new lots are prepared
- **THEN** each gets its own line, and a warning names the old one

#### Scenario: Refused receive, then prepared again

- **GIVEN** a lot whose line was made and whose receive was refused for its status
- **WHEN** it is corrected and prepared again
- **THEN** no second line is planned

#### Scenario: Quantity changed since

- **GIVEN** that line for 10, and a lot now counted as 9
- **WHEN** it is prepared
- **THEN** it is blocked, and says to change the line in InvenTree or the lot here

### Requirement: A line someone received stops its lot

Preparation SHALL block a lot with `order_line_received` when anything was received on its line, or on the line of a lot it was split or merged from. This SHALL cover every order the batch made and InvenTree still has, whatever the order's status, the receiving choice, and whether the lot is still on an order.

#### Scenario: Received by hand, then the order completed

- **GIVEN** a lot whose receive was refused, whose line someone then received in InvenTree, which completed the order
- **WHEN** the lot is prepared again
- **THEN** it is blocked, no stock is planned, and the issue says that its stock may already be there

#### Scenario: Received by hand, then link only

- **GIVEN** the same lot, with the order still open and the batch changed to link only
- **WHEN** it is prepared again
- **THEN** it is blocked in the same way

#### Scenario: Received, then the setting turned off

- **GIVEN** a lot whose line on a since cancelled order was received by hand, and the setting now off
- **WHEN** it is prepared
- **THEN** it is blocked in the same way, though the plan has no order

#### Scenario: Received, then split

- **GIVEN** a lot whose line was received by hand, and which was then split
- **WHEN** its new lots are prepared
- **THEN** both are blocked, naming the line

## MODIFIED Requirements

### Requirement: Provenance in the plan

Preparation SHALL store, and the plan SHALL name by digest, a provenance basis for the Parts, manufacturer parts, supplier parts, stock items, companies and purchase order the plan can create or change: each value, who gave it, the sources known for it, the files and the lots. Approval SHALL refuse the preparation when a file the basis names was removed since. The basis SHALL add no effect to the plan, and the preview SHALL say how many records can get a file.

#### Scenario: Removed evidence left out

- **GIVEN** a batch with one removed photo
- **WHEN** it is prepared
- **THEN** the provenance basis doesn't name the removed photo.

#### Scenario: Evidence removed before approval

- **GIVEN** a prepared batch, and a photo cited by one of its values
- **WHEN** the photo is removed and the preparation is then approved
- **THEN** approval refuses it because evidence was removed, and the batch can be prepared again.

#### Scenario: New proposal before approval

- **GIVEN** a prepared batch, and a new proposal that holds the same value as one the operator confirmed
- **WHEN** the preparation is approved
- **THEN** it is accepted, and the basis doesn't name the new proposal.

#### Scenario: Files don't count as effects

- **GIVEN** ten lots, each with a new Part, manufacturer part, supplier part and stock item
- **WHEN** they are prepared
- **THEN** the preview says 40 records can get a provenance file, and the plan has the effects it would have without them.
