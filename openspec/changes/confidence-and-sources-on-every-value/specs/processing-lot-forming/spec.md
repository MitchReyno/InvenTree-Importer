## MODIFIED Requirements

### Requirement: Observations with regions

The lead session SHALL record each item it sees as an observation. An observation SHALL reference one evidence version and a region: a pixel rectangle on a photo or rendered page, or a line range of a document. It SHALL carry what the region shows: markings and label text with citations, and an optional visible count. In `/7` work its readings SHALL carry a confidence level. Regions SHALL be validated against the evidence version's dimensions, and the region's crop SHALL be retrievable through the media boundary.

#### Scenario: One photo, three items

- **GIVEN** a photo showing a bag of diodes, a crystal and a strip of LEDs
- **WHEN** the lead session examines it
- **THEN** three observations are recorded on that photo, each with its own region and readings.

#### Scenario: Region outside the image

- **GIVEN** a proposed observation whose region extends beyond the evidence version's bounds
- **WHEN** the tool server validates it
- **THEN** it is refused with a validation error, and no observation is recorded.

### Requirement: Quantity without double counting

A lot's quantity proposal SHALL state its basis: the observations or document lines it counted, and any observations it treated as the same physical items. Observations of the same items SHALL NOT be added together. The proposal SHALL remain an estimate, attributed to the session, until the operator accepts or replaces it. In `/7` work it SHALL be the quantity in the lot's facts, with its basis, a confidence level and the observations or document lines it counted as its sources.

#### Scenario: Bag seen in two photos

- **GIVEN** a lot with a packet label reading 500 and a second photo of the same bag
- **WHEN** the quantity is proposed
- **THEN** it is 500 with the basis “label · same bag in two photos”, not 1000.

### Requirement: Agent-attributed lot writes stay within draft authority

The system SHALL record each agent-created observation, lot, observation link and Part link as a capture revision attributed to the agent session. Agent writes MUST NOT set counted quantities or other human-only values, approve anything, or bypass Review before inventory effects.

#### Scenario: Estimated count only

- **GIVEN** a lead session on an input earlier than `/7` proposes a lot with a count of 50
- **WHEN** the lot is created
- **THEN** its quantity is an estimated suggestion attributed to the session, and Review still requires the operator to accept or replace it before approval.

#### Scenario: Estimate from the typed output

- **GIVEN** a `/7` Examine session
- **WHEN** it proposes a lot with a count, retries without the count, and then publishes the created lot's facts with a quantity of 50
- **THEN** the first call is refused naming the count argument, the retry creates the lot, and the estimate of 50 reaches Review as an estimated suggestion attributed to the session that the operator must accept or replace before approval.
