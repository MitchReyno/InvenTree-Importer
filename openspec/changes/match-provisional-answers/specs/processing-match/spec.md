# Capability delta

## MODIFIED Requirements

### Requirement: Decisions set stage modes

The decision, the operator's or a provisional one, SHALL set the lot's target and its stages' modes: new Part (Research full, Images full); fill what's missing (Research for the missing fields only, or skipped when only the Part image is missing; Images stock, with a Part image only if the Part has none); add stock (Research skipped; Images as for fill); already imported (the lot left out).

#### Scenario: Only the Part image missing

- **GIVEN** an exact candidate whose only gap is its Part image
- **WHEN** the operator chooses add stock and fill what's missing
- **THEN** Research is skipped, and Images runs for the stock images and the Part image.

#### Scenario: Add stock

- **GIVEN** the decision "add stock to RES-0144", whose Part already has an image
- **WHEN** it is recorded
- **THEN** no Research session runs for the lot, Images runs for stock images only, and the lot targets RES-0144.

### Requirement: Approval checks the lot's Match state

Under the lot's Match lock, approval SHALL refuse a preparation whose `/7` lot has an open match question, a pending amendment, an identity or outcome revision different from the one pass 3 pinned, or an answer Examine gave provisionally that the operator hasn't confirmed. It SHALL name every lot with an unconfirmed provisional answer in one refusal.

#### Scenario: Amendment published but not yet applied

- **GIVEN** a prepared lot whose Research has just published an amendment that the app hasn't applied yet
- **WHEN** the operator approves
- **THEN** approval is refused until the amendment is applied or its question opens.

#### Scenario: Question opened after preparation

- **GIVEN** a prepared lot whose validation passed
- **WHEN** a replacing amendment opens a question without a search, and the operator approves the original preparation
- **THEN** approval is refused for the open question.

#### Scenario: Unconfirmed provisional answers

- **GIVEN** a prepared selection where Examine answered packets B and C provisionally
- **WHEN** the operator approves before confirming either
- **THEN** approval is refused naming packets B and C, and nothing is sent to InvenTree

## ADDED Requirements

### Requirement: Provisional answers within the app's checks

Examine MAY answer a question it owns provisionally with add as new stock of the one exact candidate, or add stock and fill what's missing for that Part, only when the app's own checks agree. A provisional answer SHALL be pinned and refused as an answer to a match question is. A provisional answer SHALL settle the lot as any decision does, and its stage modes SHALL apply at once. The operator SHALL be able to change it at any time.

#### Scenario: A provisional answer starts the lot's work

- **GIVEN** packet B's only candidate RES-0144 matches its MPN and manufacturer exactly, has no stock with date code 2407 and no stock without a code
- **WHEN** Examine answers Add as new stock of RES-0144 provisionally
- **THEN** packet B's Match is decided, marked provisional with Examine's reason, Research is skipped, and Images starts in stock mode without waiting for the operator

#### Scenario: The app's checks disagree

- **GIVEN** a question with two plausible Parts
- **WHEN** Examine tries to answer it provisionally
- **THEN** the answer is refused, the advice is kept, and the question stays open for the operator

#### Scenario: The operator changes it

- **GIVEN** packet B's provisional Add as new stock of RES-0144
- **WHEN** the operator selects Change and answers It's a new Part
- **THEN** the outcome revision advances, Research runs in full for packet B and Images adds a Part image

#### Scenario: A provisional answer after an equivalent search

- **GIVEN** packet B's open question with Examine's advice
- **WHEN** Check again settles with the same candidates and keeps the question
- **THEN** Examine can still answer the question provisionally

### Requirement: Provisional add stock needs clear stock and levels

Examine SHALL answer add stock, or add stock and fill what's missing, provisionally only when the lot has a batch code that no stock of the Part carries, Match has read all the Part's stock and found none without a batch code, and neither its manufacturer nor its supplier Part is ambiguous, unresolved or unknown. A partial stock list SHALL NOT make the answer eligible.

#### Scenario: Stock with the lot's batch code

- **GIVEN** one exact candidate whose stock #1840 has the lot's batch code 2402
- **WHEN** Examine tries to answer Add as new stock provisionally
- **THEN** the answer is refused and the question stays open

#### Scenario: Stock without a code

- **GIVEN** one exact candidate with stock #1712 that has no batch code
- **WHEN** Examine tries to answer Add as new stock provisionally
- **THEN** the answer is refused, the advice is kept, and the question stays open

#### Scenario: More stock than Match can list

- **GIVEN** one exact candidate with more stock than one page of InvenTree's list holds
- **WHEN** Examine tries to answer Add as new stock provisionally
- **THEN** the answer is refused and the question says the Part has more stock than Match can list

#### Scenario: A manufacturer Part Match couldn't settle

- **GIVEN** one exact candidate, and the lot's part numbers leave its manufacturer Part unresolved
- **WHEN** Examine tries to answer Add as new stock provisionally
- **THEN** the answer is refused, the advice is kept, and the question stays open

### Requirement: Only a complete batch-code lookup clears the lot's code

A lot with no batch code, or a batch-code lookup that was not read, failed or could not be proved complete, SHALL NOT make a provisional add stock eligible. A batch-code lookup proved complete that finds no stock with the code SHALL count as no stock carrying it.

#### Scenario: No batch code, or a batch-code lookup that failed

- **GIVEN** one exact candidate, and either packet B has no batch code or the lookup of its batch code failed or couldn't be proved complete
- **WHEN** Examine tries to answer Add as new stock provisionally
- **THEN** the answer is refused, the advice is kept, and the question stays open

#### Scenario: A complete lookup with no stock

- **GIVEN** one exact candidate, and the complete lookup of packet B's batch code 2407 finds no stock
- **WHEN** Examine answers Add as new stock provisionally, and the other checks agree
- **THEN** the answer is accepted

### Requirement: Questions Examine may not answer

Examine SHALL NOT answer New Part or already imported provisionally; it MAY advise them. It SHALL NOT answer a question the operator has answered, nor a question opened by Change, which only the operator may answer.

#### Scenario: The operator answers first

- **GIVEN** packet B's open question
- **WHEN** the operator answers It's a new Part, and Examine then tries to answer it provisionally
- **THEN** Examine's answer is refused and the operator's decision stands

#### Scenario: Change opens a question for the operator

- **GIVEN** packet B's provisional Add as new stock of RES-0144
- **WHEN** the operator selects Change, and Examine then tries to answer the new question provisionally
- **THEN** Examine's answer is refused, its advice is kept, and the question waits for the operator
