# Capability delta

## MODIFIED Requirements

### Requirement: Fillable gaps

Only a missing datasheet, key parameters and Part image SHALL be fillable on an existing Part. A missing manufacturer or supplier Part SHALL be shown in the match question, but SHALL NOT by itself offer fill what's missing. When a decision adds stock to a Part candidate the question showed, the lot names its manufacturer and MPN, or its supplier and SKU, and the Part lacks that manufacturer or supplier Part, the outcome SHALL name it as to be created, and apply SHALL create it under the existing Part.

#### Scenario: Only a supplier Part missing

- **GIVEN** an exact candidate Part that lacks only a supplier Part for this supplier
- **WHEN** the match question is asked
- **THEN** it shows the missing supplier Part and offers add stock, but not add stock and fill what's missing.

### Requirement: The match question

A lot with candidates SHALL get one app-owned question, listed in Needs you, quoting the candidates, the keys that matched, the agents' match notes, what the Part is missing and the Part's stock without a batch code, or that it has more stock than Match can list. Its options SHALL be add stock, add stock and fill what's missing (only when a fillable field is missing), new Part, already imported (leave the lot out) and something else. Research and Images for the lot SHALL NOT start while it is open. Several lots with exact matches MAY be offered as one batch question listing each. Where Examine has advised on the question, the question SHALL mark the suggested option "Examine suggests" with Examine's reasons.

#### Scenario: Waiting for the decision

- **GIVEN** a lot with an exact candidate
- **WHEN** the match question is open
- **THEN** Research and Images for that lot stay unstarted, and other lots continue.

#### Scenario: A reel without a batch code

- **GIVEN** a reel matched to CAP-0210, which has stock #1712 with no batch code, and no batch code on the label
- **WHEN** the match question is asked
- **THEN** CAP-0210's candidate shows #1712 as stock without a code, and the operator can choose Add as new stock of CAP-0210 or Already imported

### Requirement: Match questions are pinned

A match question SHALL be pinned to the lot's match revision and the candidates it quotes. While a newer search for the lot is requested and not yet settled, or after it has replaced the question, an answer SHALL be refused and nothing queued from it. Advice, provisional answers and follow-up replies SHALL be pinned and refused the same way. Match questions are app questions; the non-blocking rule for agent questions doesn't stop them holding Research and Images.

#### Scenario: Candidates changed before the answer

- **GIVEN** an open match question quoting RES-0144
- **WHEN** a new search adds RES-0201 and replaces the question, and the operator then answers the old one
- **THEN** the answer is refused and Needs you shows the new question.

#### Scenario: Advice while a newer search is pending

- **GIVEN** packet B's open question, and a Check again requested but not yet settled
- **WHEN** Examine advises on the question
- **THEN** the tool refuses it as stale and the question shows no advice

#### Scenario: Advice after an equivalent search

- **GIVEN** packet B's open question with Examine's advice
- **WHEN** Check again settles with the same candidates and keeps the question
- **THEN** the advice shows again, and Examine can still advise on or answer the question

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

### Requirement: Validation compares the resolved target

Preparation and approval SHALL compare a lot's Match outcome with the Part its stock would actually go to: the existing Part Capture chose, else the Part an earlier run created for the lot's draft, else a Part the run creates. A decided existing Part SHALL be that Part; an explicit New Part SHALL need a Part the run creates; a clear verdict SHALL take a new Part or the earlier run's Part for the same draft. Records SHALL apply the same rule. For an existing Part, pass 3 SHALL also read the outcome's manufacturer and supplier Part again, and SHALL block the lot when an existing one is gone, one to be created now exists, more than one matches, or the read fails.

#### Scenario: New Part against an earlier run's Part

- **GIVEN** lots A and B on one draft, A approved so its run created Part 144, and B then decided New Part with 144 among its candidates
- **WHEN** B is prepared
- **THEN** it is blocked until the operator gives B a draft of its own, while B with a clear verdict would add its stock to 144.

#### Scenario: Supplier Part created meanwhile

- **GIVEN** packet B's outcome names its Mouser supplier Part as to be created under RES-0144
- **WHEN** someone adds that supplier Part in InvenTree before preparation
- **THEN** pass 3 blocks packet B as changed, and Check again asks packet B's question again with the supplier Part as existing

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

### Requirement: Examine advises on the match questions it owns

When a match question opens on a lot whose Match belongs to Examine, and the batch's Examine lead was sealed with the second stage tool profile, the lead SHALL be told of it and MAY record advice: one of the question's options, short reasons and up to two evidence references, each either the lot's delivered evidence or a fact the question stores about a candidate. Advice SHALL NOT answer the question by itself.

#### Scenario: Examine suggests an option

- **GIVEN** packet B's question offers Add as new stock of RES-0144, Add stock and fill what's missing, It's a new Part and Something else
- **WHEN** Examine advises Add as new stock of RES-0144, with "Date code 2407; RES-0144's stock is 2318 (#1712)" marked differs
- **THEN** the question shows that option marked "Examine suggests" with Examine's reasons, and it stays open for the operator

#### Scenario: A question Research owns gets no advice

- **GIVEN** a lot whose Research has run, and a new question after Check again
- **WHEN** the question opens
- **THEN** Examine is not told of it and the question shows no "Examine suggests" mark

#### Scenario: A lead sealed before the second tool profile

- **GIVEN** a `/7` batch whose Examine lead was sealed with `native-session-stage-tools/1`
- **WHEN** a question opens on a lot Examine owns
- **THEN** the lead is not told of it, has no `match_advice` tool, and the question is answered only by the operator

### Requirement: Advice is checked against the question

The app SHALL accept advice only from the batch's current Examine lead, only while Examine owns the lot, and only while the question is answerable at its pins. It SHALL refuse advice that names an option the question doesn't offer, or that cites evidence outside the lot's delivered evidence and the question's candidate facts.

#### Scenario: Advice on a replaced question is refused

- **GIVEN** packet B's question was replaced by a newer search
- **WHEN** Examine advises on the old question
- **THEN** the tool refuses it as stale and the new question shows no advice

#### Scenario: Advice naming an option the question lacks

- **GIVEN** packet B's question has no fill what's missing option
- **WHEN** Examine advises fill what's missing
- **THEN** the tool refuses it and the question shows no advice

### Requirement: Provisional answers within the app's checks

Examine MAY answer a question it owns provisionally with add as new stock of the one exact candidate, or add stock and fill what's missing for that Part, only when the app's own checks agree. A provisional answer SHALL settle the lot as any decision does, and its stage modes SHALL apply at once. The operator SHALL be able to change it at any time.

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

### Requirement: Provisional add stock needs clear stock and levels

Examine SHALL answer add stock, or add stock and fill what's missing, provisionally only when the lot has a batch code that no stock of the Part carries, Match has read all the Part's stock and found none without a batch code, and neither its manufacturer nor its supplier Part is ambiguous or unknown. An empty batch-code read, or a partial stock list, SHALL NOT make the answer eligible.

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

### Requirement: Questions Examine may not answer

Examine SHALL NOT answer New Part or already imported provisionally; it MAY advise them. It SHALL NOT answer a question the operator has answered, nor a question opened by Change or by an agent's reply, which only the operator may answer.

#### Scenario: The operator answers first

- **GIVEN** packet B's open question
- **WHEN** the operator answers It's a new Part, and Examine then tries to answer it provisionally
- **THEN** Examine's answer is refused and the operator's decision stands

#### Scenario: Change opens a question for the operator

- **GIVEN** packet B's provisional Add as new stock of RES-0144
- **WHEN** the operator selects Change, and Examine then tries to answer the new question provisionally
- **THEN** Examine's answer is refused, its advice is kept, and the question waits for the operator

### Requirement: Match settles the manufacturer and supplier Part

A decision that adds stock to a Part candidate the question showed SHALL name the lot's manufacturer Part and supplier Part, each as existing (with its InvenTree key), to be created, not applicable, or ambiguous, from complete reads of that Part's manufacturer Parts by MPN and supplier Parts by SKU. A read that fails or can't be proved complete SHALL make the search unavailable. A change in either SHALL ask the question again.

#### Scenario: A missing supplier Part is created under an existing Part

- **GIVEN** packet B decided as new stock of RES-0144, whose manufacturer Part exists and which has no Mouser supplier Part
- **WHEN** the outcome is recorded and the lot is approved
- **THEN** the outcome names the manufacturer Part as existing and the supplier Part 603-RC0603FR-0710KL as to be created, and apply creates it and links the new stock item to it

#### Scenario: Two lots need the same supplier Part

- **GIVEN** packets B and C both decided as new stock of RES-0144, each needing the same missing Mouser supplier Part
- **WHEN** they are approved together
- **THEN** apply creates the supplier Part once and links both stock items to it

### Requirement: Lots that disagree on a shared create are blocked

Preparation SHALL block two lots that need the same missing supplier Part linked to different manufacturer Parts, and SHALL create nothing for them.

#### Scenario: Two lots disagree on a shared supplier Part

- **GIVEN** packets B and C both need the same missing Mouser supplier Part of RES-0144, linked to different manufacturer Parts
- **WHEN** they are prepared together
- **THEN** both are blocked as conflicting, and nothing is created

### Requirement: Something else goes to the Examine lead

Answering Something else on a question Examine owns SHALL send the operator's text to the batch's current Examine lead, when it was sealed with the second stage tool profile, and the lot SHALL stay held until the lead follows up. The follow-up SHALL be one of: correcting the lot, after which Match searches again; asking the operator, which keeps the lot held; or replying without a change, which reopens the question with the reply on it, for the operator alone to answer.

#### Scenario: Examine splits the lot

- **GIVEN** packet B's question owned by Examine
- **WHEN** the operator answers Something else "Packet B is two strips: one 10 kΩ, one 1 kΩ" and Examine splits it into two lots
- **THEN** Match searches both new lots, and nothing about packet B waits on Examine any more

#### Scenario: The agent replies without a change

- **GIVEN** a Something else sent to Examine
- **WHEN** Examine replies "Both strips are 10 kΩ" without changing the lot
- **THEN** the question opens again with Examine's reply on it, and the operator can choose an option or answer Something else again

#### Scenario: A finished session follows up

- **GIVEN** Examine's lead session has finished
- **WHEN** the operator answers Something else on a question Examine owns
- **THEN** the session is resumed for the follow-up

### Requirement: When a follow-up ends

Any new search of the lot, including Check again, SHALL end its follow-up, as SHALL Change, a split or retirement of the lot, or the lead being replaced. An answer to a question Examine asked for an ended follow-up SHALL reach Examine without changing the lot's Match. A reply or ask SHALL name its follow-up, and SHALL be refused once it has ended. Something else on a question Research owns, or with no current lead sealed with the second profile, SHALL hold the lot until Check again.

#### Scenario: A late reply

- **GIVEN** a Something else sent to Examine, then Check again and a second Something else on the new question
- **WHEN** Examine replies to the first
- **THEN** the reply is refused and the lot waits on the second follow-up

#### Scenario: Change while Examine follows up

- **GIVEN** a Something else sent to Examine on packet B
- **WHEN** the operator selects Change on packet B, and Examine then replies
- **THEN** the reply is refused, and packet B's new question waits for the operator

#### Scenario: A question Research owns

- **GIVEN** a lot whose Research has run, with an open question
- **WHEN** the operator answers Something else
- **THEN** no agent is told, and the lot is held until Check again
