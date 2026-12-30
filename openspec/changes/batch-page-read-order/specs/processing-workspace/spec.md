## MODIFIED Requirements

### Requirement: Answered questions fold away

Once an answer is saved, the question SHALL fold to one line in an "Answered" group below the open questions, newest first, in the drawer, the step page and the session page alike. With the answer's summary, the line SHALL say what was answered and, given its delivery, whether the session read it. Expanded, it SHALL show the question, the assumption it replaced, the answer, what it changed, the sent and read times known, and links to the lot and, when one exists, the session.

#### Scenario: Answering on the step page shows it answered, never superseded

- **GIVEN** the Examine step page pinned to an open choice question through its question link
- **WHEN** the operator picks "Contents verified" and sends it, and Processing then re-reads
- **THEN** the question shows as one line "You chose Contents verified · waiting for Examine to read it" under "Answered", no form or "superseded" warning shows, and focus moves to the next open question or the "Answered" heading.

#### Scenario: Read by the session

- **GIVEN** an answered question whose answer waits in a running session's inbox
- **WHEN** the session reads its inbox past the answer at 13:14
- **THEN** the line's clock becomes a tick reading "Examine read it 13:14".

#### Scenario: Session not running

- **GIVEN** an answer saved while its session waits for capacity
- **WHEN** the Answered line shows
- **THEN** it reads "Examine will read it when it resumes".

#### Scenario: Expanded answer

- **GIVEN** an answered number question "How many 1N4148 diodes are in the loose bag?", answered 186 counted
- **WHEN** the operator expands its line
- **THEN** it shows the question, "It assumed 200 (estimate)" struck through, "186 · counted", "Lot 4's quantity is now 186 (counted)", when it was sent and read, and links to the session and Lot 4.
