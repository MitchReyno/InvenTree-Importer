# Capability delta

## MODIFIED Requirements

### Requirement: Match questions are pinned

A match question SHALL be pinned to the lot's match revision and the candidates it quotes. While a newer search for the lot is requested and not yet settled, or after it has replaced the question, an answer SHALL be refused and nothing queued from it. Advice SHALL be pinned and refused the same way. Match questions are app questions; the non-blocking rule for agent questions doesn't stop them holding Research and Images.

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
- **THEN** the advice shows again, and Examine can still advise on the question

## ADDED Requirements

### Requirement: Examine advises on the match questions it owns

When a match question opens on a lot whose Match belongs to Examine while the batch's current Examine lead is sealed with the second stage tool profile, the lead SHALL be told of it and MAY record advice: one of the question's options, short reasons and up to two evidence references, each either the lot's delivered evidence or a fact the question stores about a candidate. Advice SHALL NOT answer the question by itself.

#### Scenario: A question Research owns gets no advice

- **GIVEN** a lot whose Research has run, and a new question after Check again
- **WHEN** the question opens
- **THEN** Examine is not told of it and the question shows no "Examine suggests" mark

#### Scenario: A lead sealed before the second tool profile

- **GIVEN** a `/7` batch whose Examine lead was sealed with `native-session-stage-tools/1`
- **WHEN** a question opens on a lot Examine owns
- **THEN** the lead is not told of it, has no `match_advice` tool, and the question is answered only by the operator

### Requirement: A question is told to a lead only when it opens

A question that opened while the batch had no Examine lead sealed with the second stage tool profile SHALL NOT be told to a later lead, including one Start fresh seals with that profile. Only the operator SHALL answer it.

#### Scenario: A question opened before Start fresh

- **GIVEN** an open question on a lot Examine owns, opened while the batch's Examine lead was sealed with `native-session-stage-tools/1`
- **WHEN** the operator selects Start fresh for Examine and the new lead is sealed with `native-session-stage-tools/2`
- **THEN** the new lead is not told of the question, and the question is answered only by the operator

### Requirement: The lead reads the question it was told of

The notice that tells the lead of a question SHALL stay within the inbox's limit for any valid question, so it never stops the question opening. The lead SHALL read the whole stored question, in pages each within the read's limit for any valid question, through a read the app allows only to the lead it told.

#### Scenario: A question at the largest size the contract allows

- **GIVEN** a search that opens packet B's question with its steps, keys and notes at their largest and five candidates, each with every missing field and label at its largest
- **WHEN** the question opens on a lot Examine owns
- **THEN** the question opens, the lead is told of it, and the lead can read the whole stored question page by page, with every page within the read's limit

#### Scenario: Another session reads the question

- **GIVEN** packet B's question, told to the batch's Examine lead
- **WHEN** a Research session of the batch tries to read it
- **THEN** the read is refused

### Requirement: The question shows Examine's advice

Where Examine has advised on the question, the question SHALL mark the suggested option "Examine suggests" with Examine's reasons. The mark SHALL show only while the app would accept an answer to the question, by the same check that accepts answers and advice.

#### Scenario: Examine suggests an option

- **GIVEN** packet B's question offers Add as new stock of RES-0144, Add stock and fill what's missing, It's a new Part and Something else
- **WHEN** Examine advises Add as new stock of RES-0144, with "Date code 2407; RES-0144's stock is 2318 (#1712)" marked differs
- **THEN** the question shows that option marked "Examine suggests" with Examine's reasons, and it stays open for the operator

#### Scenario: A search that couldn't run hides the advice

- **GIVEN** packet B's open question with Examine's advice
- **WHEN** Check again can't read InvenTree, and packet B's question stays open
- **THEN** the question shows no "Examine suggests" mark, and Examine's advice on it is refused, until a search settles the question again

#### Scenario: A rebind before the drift search

- **GIVEN** packet B's open question with Examine's advice
- **WHEN** the operator binds packet B to another Part in Review, before Match searches it again
- **THEN** the question shows no "Examine suggests" mark, and Examine's advice on it is refused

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
