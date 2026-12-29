# Capability delta

## ADDED Requirements

### Requirement: Apply purchase order create

A new order SHALL be created once, after its supplier and before its lines, without a number, so that InvenTree gives it one. It SHALL carry a tag that only this order has. The orders with that tag SHALL be read before the create, and after a lost or unreadable reply: exactly one is this order, and none after a lost reply leaves it unknown for the operator's answer. No order SHALL be adopted by its supplier, number or other values.

#### Scenario: Created

- **GIVEN** a plan with a new order
- **WHEN** it applies
- **THEN** one create is sent, and the result shows the number InvenTree gave

#### Scenario: Reply lost, order made

- **GIVEN** a create whose reply was lost after InvenTree stored it
- **WHEN** the operator checks it
- **THEN** the tag finds it, and the round goes on with that order

#### Scenario: Landed after the answer

- **GIVEN** a create the operator answered as not made, which then landed
- **WHEN** the lots are prepared again
- **THEN** the plan uses that order, and makes no other

#### Scenario: Reply lost, nothing found

- **GIVEN** a create whose reply was lost, and no order with its tag
- **WHEN** the operator checks it
- **THEN** it stays unknown, nothing is sent again, and the operator is asked

### Requirement: Apply order lines

Each planned line SHALL be created once, before the round's first receive, never merged into another line, and SHALL carry a reference that only this lot's line has. After a refusal, or a reply that is lost or unreadable, the executor SHALL read the order's lines for that reference. Found, the line is confirmed. Not found, a refused line SHALL settle as refused and a lost one SHALL stay unknown.

#### Scenario: Two lots of one Part

- **GIVEN** two lots with the same supplier part
- **WHEN** they apply
- **THEN** the order has two lines

#### Scenario: Refused after storing

- **GIVEN** InvenTree stores a line and then answers 400
- **WHEN** the refusal is read
- **THEN** the line is found by its reference and confirmed

#### Scenario: One line refused

- **GIVEN** two lots, the first line refused with nothing stored
- **WHEN** the round goes on
- **THEN** the first lot is not added, and the second is

### Requirement: Apply receive

A received lot's stock SHALL be made by one receive of its own line, carrying its `bi1:` key, in place of a stock create and a barcode link. The key SHALL be scanned and the line read first. An owner of the key, or anything already received on the line, SHALL stop it. The receive SHALL be confirmed only when InvenTree's reply, or a read of the item the key names, matches the plan. Tags, the note and photos SHALL follow only a confirmed receive.

#### Scenario: Received

- **GIVEN** a confirmed line for 10 pieces
- **WHEN** it is received
- **THEN** one stock item of 10 holds the key and the order, and the line shows 10 received

#### Scenario: Received by hand

- **GIVEN** a line someone received in InvenTree since the round was approved
- **WHEN** the lot applies
- **THEN** nothing is received again, no stock is made, and the result says that the line was already received

#### Scenario: Key already used

- **GIVEN** a key that InvenTree holds on another item
- **WHEN** the line applies
- **THEN** nothing is received, and the result names that item

### Requirement: Apply receive after a lost reply

A receive whose reply was lost SHALL be settled by scanning its key. When a scan after it finds no owner, the operator SHALL be offered one resend, which InvenTree refuses if the first one landed. A refusal that says the barcode is in use SHALL be settled by a scan. No other refusal of a receive leaves stock.

#### Scenario: Landed

- **GIVEN** a receive that landed, with its reply lost
- **WHEN** the operator checks it
- **THEN** the scan names the item, it is confirmed, and nothing is sent again

#### Scenario: First one lands late

- **GIVEN** a resend offered after a scan that found no owner
- **WHEN** the first receive lands before the resend arrives
- **THEN** the resend is refused, a scan names the one item, and the line shows its quantity received once

### Requirement: Apply stock linked to an order

When the batch only links, or a lot has no line, its stock create SHALL also send the order, and its supplier part when it has one, with its quantity in pieces. The barcode link SHALL follow as for other stock. The order SHALL be left as it is, neither issued nor received.

#### Scenario: Link only

- **GIVEN** an order set to link only, with two lots
- **WHEN** they apply
- **THEN** the order is Pending with two lines, nothing is received, and both items name the order

#### Scenario: No line

- **GIVEN** an order set to receive, and a lot with no supplier part number
- **WHEN** it applies
- **THEN** its stock names the order, and the order has no line for it

### Requirement: Apply order issue and completion

An order SHALL be issued once, after the round's lines and before its first receive. It SHALL be completed only when the plan says so, after every receive of the round is confirmed, and never with lines outstanding. A refusal or lost reply of either SHALL be settled by reading the order's status.

#### Scenario: One receive refused

- **GIVEN** a round that finishes the order, with one receive refused
- **WHEN** it applies
- **THEN** the order isn't completed, and the result says why

#### Scenario: Completed by InvenTree

- **GIVEN** automatic completion on, and a round that finishes the order
- **WHEN** the last receive completes it
- **THEN** the completion is confirmed from the order's status

### Requirement: Apply the order's state at the time

Before the round's first line the executor SHALL read the order. It SHALL stop the order's steps when the order isn't Pending or Placed, or has another supplier. Before the first receive it SHALL read whether InvenTree completes orders automatically, and SHALL stop when that was off at preparation, is now on, and the round leaves the order open.

#### Scenario: Cancelled since approval

- **GIVEN** an order cancelled after the round was approved
- **WHEN** it applies
- **THEN** no line is sent, the lots aren't added, and the result names the status

#### Scenario: Setting changed

- **GIVEN** automatic completion turned on since preparation, and a round that leaves the order open
- **WHEN** the round reaches its first receive
- **THEN** nothing is received, and the lots can be prepared again

### Requirement: Apply what an order's failure rules out

An order that was refused, not made or deleted SHALL rule out its note, lines, issue, receives, linked stock, completion and archive. A refused line SHALL rule out only its lot's receive or linked stock, and completion. Parts and other records SHALL still be made. Every lot ruled out can be prepared again.

#### Scenario: Order refused

- **GIVEN** a round of two new Parts whose order is refused
- **WHEN** it applies
- **THEN** the Parts are made, no stock is, and both lots can be prepared again

### Requirement: Apply the import archive

A round that writes to an order SHALL attach one zip of the batch's evidence to it after its stock, unless the operator left it out or the same list was attached before. The same evidence SHALL give the same bytes. The largest files SHALL be left out until the zip fits InvenTree's upload limit, and the zip and the result SHALL name each one. Its failure SHALL NOT affect the stock.

#### Scenario: Unchanged evidence

- **GIVEN** a second round with the same evidence
- **WHEN** it applies
- **THEN** no second archive is sent

#### Scenario: Too large

- **GIVEN** evidence of 14 MiB, with one file of 6 MiB
- **WHEN** the archive is made
- **THEN** that file is left out, and the zip and the result name it

### Requirement: Provenance on an order

A round that makes an order, or adds a line to it, SHALL attach a provenance file to it, as it does to every other record it writes to.

#### Scenario: New order

- **GIVEN** a round that makes an order with two lines
- **WHEN** it settles
- **THEN** the order has one provenance file for the round

## MODIFIED Requirements

### Requirement: Apply unknown outcomes block further creates

An unknown create SHALL block its sibling operations, earlier recovery selections, later rounds for the same source and any further create attempt, until a check or the operator's answer settles it. No stock, Part or record SHALL be adopted by searching for a matching payload, name or barcode. A run MAY look up only its own exact keys, and a key scan SHALL never confirm or adopt a stock create whose own response gave no primary key. A receive, whose request carries the key, and an order or line found by its own key are not such creates.

#### Scenario: Unknown create in round A

- **GIVEN** lot A's stock create is unknown
- **WHEN** recovery of A's untouched operations or a round for lot B is requested
- **THEN** both are refused and no request is sent.

#### Scenario: Lost create is not adopted by its key

- **GIVEN** a `/4` stock create whose response was lost before any primary key was retained
- **WHEN** recovery is requested
- **THEN** the create blocks as above until the operator answers for it, and no barcode scan is offered as a way to adopt it, because the key is linked only after a confirmed create.

#### Scenario: Exact keys a run may look up

- **GIVEN** a `/4` link, or an owned-fake stock attachment of a media or `/1`–`/3` plan
- **WHEN** its result is checked
- **THEN** the link is confirmed by scanning its `bi1:` key as "Apply real stock attribution" describes, the attachment is found by its artifact key, and nothing else is looked up.
