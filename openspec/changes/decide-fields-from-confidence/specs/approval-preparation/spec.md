## ADDED Requirements

### Requirement: Doubtful values block approval

For a `/7` lot, preparation and approval SHALL raise a blocking issue for each field that asks whose value is provisional on the lot's selected records, naming the fields, and for each asked field whose value is held. They SHALL replace the requirement to accept or replace an estimated quantity for `/7` lots, except that a `/7` lot with no accepted or operator quantity SHALL still be blocked; earlier pipelines SHALL keep it.

#### Scenario: An unconfirmed condition

- **GIVEN** a `/7` lot whose condition is "new, unused" at Medium, and condition is not important
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked until the operator confirms or replaces the condition

#### Scenario: A question that holds approval

- **GIVEN** a `/7` lot whose quantity is asked and held, since it is important
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked until the question is answered

#### Scenario: An accepted estimate

- **GIVEN** a `/7` lot whose quantity is 100 at High from the label photo
- **WHEN** the operator prepares the lot
- **THEN** no issue asks the operator to accept or replace the quantity

#### Scenario: No quantity at all

- **GIVEN** a `/7` lot whose quantity Examine could not determine, while quantity is not important
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked until the lot has a quantity

#### Scenario: An earlier pipeline

- **GIVEN** a `/6` lot whose quantity is an agent's estimate
- **WHEN** the operator prepares the lot
- **THEN** preparation still requires the operator to accept or replace it

### Requirement: Other provisional values wait for confirmation

For a `/7` lot, a provisional value in a field that does not ask, such as a Research Part value, SHALL NOT block preparation or approval, and SHALL be planned only once the operator confirms it.

#### Scenario: A doubtful Research parameter

- **GIVEN** a `/7` lot whose agent-made Part is already started, and a later Research output with the parameter "Package SOD-123" at Medium, which the operator thinks is wrong
- **WHEN** the operator prepares and approves the lot without confirming it
- **THEN** approval is not blocked by it, and the Part is planned without that parameter

#### Scenario: A Research MPN does not block

- **GIVEN** a `/7` lot whose agent-made Part is started with no MPN, and a later Research output giving MPN 1N4148W-7-F by Diodes Inc. at High, which Match has not searched
- **WHEN** the operator prepares and approves the lot without confirming it
- **THEN** approval is not blocked by it, and the Part is planned with no MPN

### Requirement: Accepted values reach the plan

Preparation SHALL plan each accepted agent value of a `/7` lot's selected records, with its stage and output as its source, beside the operator's values. Approval SHALL work the plan out again under its lock and refuse a preparation whose plan has changed, including after a newer output, an answer or a changed setting.

#### Scenario: A setting changed after preparation

- **GIVEN** a prepared `/7` lot with a High condition and no sources, while condition is not important
- **WHEN** the operator marks condition as important and then approves
- **THEN** approval is refused, and preparing again blocks on the condition as unconfirmed

### Requirement: Accepted stock details follow the operator's path

Accepted stock details, everything on a stock item but its quantity, SHALL be prepared by the same path and capability checks as the operator's confirmed stock details, so they are planned, left out with a notice, or block preparation exactly when the operator's would.

#### Scenario: Accepted values are imported

- **GIVEN** a build that applies stock details, and a `/7` lot whose date code 2318 is High from the label photo
- **WHEN** the operator prepares and approves it without confirming the date code
- **THEN** the plan writes the date code 2318, attributed to Examine's facts record

#### Scenario: Stock details not applied yet

- **GIVEN** a build that does not apply stock details, and a `/7` lot whose quantity of 500 and date code 2318 are High from the label photo
- **WHEN** the operator prepares the lot
- **THEN** the plan adds 500 attributed to Examine's facts record, has no date code, and Review says stock details are not applied yet

#### Scenario: A deployment that cannot apply stock details

- **GIVEN** a build that checks each deployment's capability, and a `/7` lot whose date code 2318 is accepted, for a deployment that cannot apply stock details
- **WHEN** the operator prepares the lot
- **THEN** preparation is blocked as it is for an operator's confirmed date code

### Requirement: A changed agent value voids the lot's review

A lot's review, and its Part's, SHALL bind to the accepted and provisional agent values the lot uses, and to whether each is accepted or provisional, but not to which output gave them. A newer output that changes one SHALL void the review, as a capture edit does, and one that keeps them SHALL NOT.

#### Scenario: A newer date code after review

- **GIVEN** a `/7` lot marked reviewed while its date code 2318 was accepted
- **WHEN** Examine publishes facts giving date code 2320 at High, and the operator prepares the lot
- **THEN** the lot is no longer reviewed, and preparation does not use the earlier review

#### Scenario: A republish with the same date code

- **GIVEN** a `/7` lot marked reviewed while its date code 2318 was accepted
- **WHEN** Examine publishes facts again giving date code 2318 at High
- **THEN** the lot stays reviewed
