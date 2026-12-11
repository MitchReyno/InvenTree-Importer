# Capability delta

## ADDED Requirements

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

Any new search of the lot, including Check again, SHALL end its follow-up, as SHALL Change, a split or retirement of the lot, or the lead being replaced. A reply or ask SHALL name its follow-up, and SHALL be refused once it has ended; a follow-up reply SHALL be pinned and refused as an answer to a match question is.

#### Scenario: A late reply

- **GIVEN** a Something else sent to Examine, then Check again and a second Something else on the new question
- **WHEN** Examine replies to the first
- **THEN** the reply is refused and the lot waits on the second follow-up

#### Scenario: Change while Examine follows up

- **GIVEN** a Something else sent to Examine on packet B
- **WHEN** the operator selects Change on packet B, and Examine then replies
- **THEN** the reply is refused, and packet B's new question waits for the operator

### Requirement: Answers to a follow-up's questions after it ends

An answer to a question Examine asked for a follow-up that has ended SHALL reach Examine without changing the lot's Match, while the session attempt that asked it is current and the lot is not retired. Once that attempt is replaced, or the lot is split or retired, the question SHALL close and its answer SHALL be refused; nothing SHALL pass to the new attempt, and nothing SHALL be delivered for a retired lot.

#### Scenario: A late answer after Check again

- **GIVEN** Examine asked the operator about packet B for its follow-up, and the operator then selects Check again
- **WHEN** the operator answers that question
- **THEN** the answer reaches Examine, and packet B's Match is unchanged by it

#### Scenario: A late answer after Start fresh

- **GIVEN** Examine asked the operator about packet B for its follow-up, and the operator then selects Start fresh for Examine
- **WHEN** the operator answers that question
- **THEN** the answer is refused as stale, nothing reaches the new session, and packet B no longer waits for the operator on it

#### Scenario: A late quantity answer after a split

- **GIVEN** Examine asked the operator for packet B's quantity for its follow-up, and the operator then splits packet B while the same Examine session attempt is current
- **WHEN** the operator answers that question
- **THEN** the answer is refused as stale, packet B's lots are unchanged by it, and nothing reaches Examine

### Requirement: Follow-up actions are checked against the lot

A reply or ask SHALL be refused while the lot's binding in Capture differs from the one its follow-up was sent under, or once the lot is retired, even before Match has searched again. A follow-up's ask SHALL be about its own lot only, and a question it returns SHALL be linked to the follow-up only when it is about that lot.

#### Scenario: A reply after a Review rebind

- **GIVEN** a Something else sent to Examine on packet B, and the operator then moves packet B to another Part in Review before Match notices
- **WHEN** Examine replies
- **THEN** the reply is refused, the question doesn't reopen, and Match searches packet B again

#### Scenario: A follow-up ask about another lot

- **GIVEN** a Something else sent to Examine on packet B
- **WHEN** Examine asks about packet C, or about the whole batch, naming packet B's follow-up
- **THEN** the ask is refused, and packet B doesn't show as waiting on it

### Requirement: Something else without an eligible lead is held

Something else on a question Research owns, or with no current lead sealed with the second profile, SHALL hold the lot until Check again.

#### Scenario: A question Research owns

- **GIVEN** a lot whose Research has run, with an open question
- **WHEN** the operator answers Something else
- **THEN** no agent is told, and the lot is held until Check again
