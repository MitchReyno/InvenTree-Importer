## MODIFIED Requirements

### Requirement: Steering routed to the proposing step

Each record SHALL show which step proposed each field. When the proposing step has an open session for the record, an “Ask” control SHALL send a message to that session; when it has none, Ask SHALL be hidden. Direct edits SHALL apply immediately, independently of the message.

#### Scenario: Ask about a proposed value

- **GIVEN** a Part field proposed by Research, while Research's session works on that Part
- **WHEN** the operator asks Research about it
- **THEN** the message is queued to Research's session for that Part, and the field shows “Asked Research” until its value changes; the reply is in the session's drawer in Processing.

#### Scenario: No agent sessions yet

- **GIVEN** a Part field whose proposing step's session for that Part was cancelled
- **WHEN** the Part record opens
- **THEN** the field still shows its proposing step, no Ask control appears, and direct edits work.

### Requirement: Locations view

Records SHALL include Locations, listing the stock locations the batch's stock goes into, with each location's path, why it is used (batch default or lot override) and its stock count. Selecting one SHALL show its name, path, description, location type and the stock going there. Changing the mapping SHALL follow the existing unsupported-change rule where the app can't yet store it.

No ask box SHALL be shown, because no batch has an Inventory step. A batch's locations SHALL instead be proposed by the app from the batch defaults and the matched Part's existing stock locations, each shown as proposed with its reason until the operator confirms it in Review; confirming one not yet in Capture first retains its location observation through a scoped read in the current target context.

#### Scenario: Override location

- **GIVEN** two lots override the batch default location with Bench bin B3
- **WHEN** the operator opens Records › Locations
- **THEN** Bench bin B3 is listed with "from 2 lot overrides" and its two stock items

#### Scenario: Location proposed for a matched Part

- **GIVEN** a batch whose lot was decided as add stock to RES-0144, which has stock in Drawer 4
- **WHEN** the operator opens Records › Locations
- **THEN** Drawer 4 is listed as proposed "from RES-0144's existing stock" with no ask box, and confirming it sets that lot's location
