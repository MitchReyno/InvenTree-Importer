# Capability delta

## ADDED Requirements

### Requirement: Examine advises on the match questions it owns

When a match question opens on a lot whose Match belongs to Examine, the batch's Examine session SHALL be told of it and MAY record advice: one of the question's options, short reasons and the evidence it compared. The app SHALL refuse advice that is stale, names an option the question doesn't offer, or cites evidence outside the lot's and the candidate's retained material. Advice SHALL NOT answer the question by itself.

#### Scenario: Examine suggests an option

- **GIVEN** packet B's question offers Add as new stock of RES-0144, Add stock and fill what's missing, It's a new Part and Something else
- **WHEN** Examine advises Add as new stock of RES-0144, with "Date code 2407; RES-0144's stock is 2318 (#1712)" marked differs
- **THEN** the question shows that option marked "Examine suggests" with Examine's reasons and the compared photos, and it stays open for the operator

#### Scenario: Advice on a replaced question is refused

- **GIVEN** packet B's question was replaced by a newer search
- **WHEN** Examine advises on the old question
- **THEN** the tool refuses it as stale and the new question shows no advice

#### Scenario: A question Research owns gets no advice

- **GIVEN** a lot whose Research has run, and a new question after Check again
- **WHEN** the question opens
- **THEN** Examine is not told of it and the question shows no "Examine suggests" mark

### Requirement: Provisional answers within the app's checks

Examine MAY answer a question it owns provisionally with add as new stock of the one exact candidate, add stock and fill what's missing for that Part, or new Part, only when the app's own checks agree. A provisional answer SHALL settle the lot as any decision does. Same stock and already imported SHALL never be answered provisionally, nor any question the operator answered. The operator SHALL be able to change it at any time.

#### Scenario: A provisional answer starts the lot's work

- **GIVEN** packet B's only candidate RES-0144 matches its MPN and manufacturer exactly and has no stock with date code 2407
- **WHEN** Examine answers Add as new stock of RES-0144 provisionally
- **THEN** packet B's Match is decided, marked provisional with Examine's reason, and Images starts in stock mode without waiting for the operator

#### Scenario: Advice naming an option the question lacks

- **GIVEN** packet B's question has no fill what's missing option
- **WHEN** Examine advises fill what's missing
- **THEN** the tool refuses it and the question shows no advice

#### Scenario: The app's checks disagree

- **GIVEN** a question with two plausible Parts
- **WHEN** Examine tries to answer it provisionally
- **THEN** the answer is refused, the advice is kept, and the question stays open for the operator

#### Scenario: Stock with the lot's batch code

- **GIVEN** one exact candidate whose stock #1840 has the lot's batch code 2402
- **WHEN** Examine tries to answer Add as new stock provisionally
- **THEN** the answer is refused and the question stays open

#### Scenario: The operator changes it

- **GIVEN** packet B's provisional Add as new stock of RES-0144
- **WHEN** the operator changes the answer to It's a new Part
- **THEN** the outcome revision advances, Research runs in full for packet B and Images adds a Part image

### Requirement: Match settles every level of the target

A decided or clear outcome SHALL name the lot's manufacturer Part, supplier Part and stock item, each as existing (with its InvenTree key) or to be created. When the target Part has stock and no code decides whether the lot is that stock, Match SHALL ask whether it is the stock already imported, more of the same stock, or new stock; Examine MAY advise on that question but SHALL NOT answer it provisionally.

#### Scenario: A missing supplier Part is created under an existing Part

- **GIVEN** packet B decided as new stock of RES-0144, whose manufacturer Part exists and which has no Mouser supplier Part
- **WHEN** the outcome is recorded
- **THEN** it names the manufacturer Part as existing, the supplier Part 603-RC0603FR-0710KL as to be created, and a new stock item linked to it

#### Scenario: A reel without a batch code

- **GIVEN** a reel matched to CAP-0210, which has stock #1712, and no batch code on the label
- **WHEN** the search settles
- **THEN** Match asks whether the reel is #1712 already imported, more of #1712, or new stock of CAP-0210, and never answers it provisionally

### Requirement: Something else goes to the stage's agent

Answering Something else SHALL send the operator's text to the agent of the stage that owns the question (Examine until the lot's Research has run, then Research), and the lot SHALL stay held until that agent follows up. The follow-up SHALL be one of: correcting the lot, after which Match searches again; asking the operator, which keeps the lot held; or replying without a change, which reopens the question with the reply on it. Check again SHALL still search the lot afresh at any time.

#### Scenario: Examine splits the lot

- **GIVEN** packet B's question owned by Examine
- **WHEN** the operator answers Something else "Packet B is two strips: one 10 kΩ, one 1 kΩ" and Examine splits it into two lots
- **THEN** Match searches both new lots, and nothing about packet B waits on Examine any more

#### Scenario: The agent replies without a change

- **GIVEN** a Something else sent to Examine
- **WHEN** Examine replies "Both strips are 10 kΩ" without changing the lot
- **THEN** the question opens again with Examine's reply on it, and the operator can choose an option or reply again

#### Scenario: A finished session follows up

- **GIVEN** Examine's lead session has finished
- **WHEN** the operator answers Something else on a question Examine owns
- **THEN** the session is resumed for the follow-up
