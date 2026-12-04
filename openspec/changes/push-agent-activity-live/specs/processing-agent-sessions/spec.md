## MODIFIED Requirements

### Requirement: Queued inbox in every session state

Operator answers, chat messages and new-evidence notices SHALL be accepted and persisted at once, whatever the session is doing, subject to the chat rules below. Submitting the same item twice with the same idempotency key SHALL return the original receipt. Operator chat SHALL also name the attempt it was written against, and that attempt SHALL be part of its receipt identity. After authorization, scope and request-identity checks, chat matching a committed receipt SHALL replay it. A new chat insert SHALL be refused unless, under the Processing locks, the attempt is still the job's current attempt, is neither cancelled nor superseded, its session is not cancelling, and the batch is not archived. A receipt-only request SHALL return a distinct not-committed result on a miss, before any insert path. Answers and server-inserted notices keep their existing contracts.

#### Scenario: Duplicate answer submission

- **GIVEN** an answer already accepted with idempotency key K
- **WHEN** the browser resubmits it with key K after a lost response
- **THEN** the original receipt is returned and only one inbox item exists.

#### Scenario: Unsent draft after a replacement

- **GIVEN** a chat draft typed against attempt A, and attempt B becoming current before it is sent
- **WHEN** the operator presses Send
- **THEN** the browser keeps the text but doesn't send it to B without an explicit retarget, so the server never receives A's text naming B without an explicit retarget.

#### Scenario: Message for a replaced attempt

- **GIVEN** a chat message written against attempt A, which has since been replaced by attempt B
- **WHEN** the browser sends it with a new idempotency key, naming A
- **THEN** it is refused as stale, and no inbox item is created.

#### Scenario: Cancellation committed before the worker settles

- **GIVEN** attempt A's cancellation has committed through the production cancel path while its session still reports `running`, settlement is withheld, and the hint has not reached the browser
- **WHEN** a new chat message naming A arrives
- **THEN** it is refused and nothing is inserted, while a retry of a message already committed for A still returns its receipt.

#### Scenario: Superseded queued attempt the job still points at

- **GIVEN** a queued attempt A, with a queued session, superseded by the production regroup path while the job's current-attempt pointer still names A
- **WHEN** a new chat message naming A arrives
- **THEN** it is refused and nothing is inserted, while a committed key for A still replays.

#### Scenario: Receipt-only recovery miss

- **GIVEN** a still-sendable attempt A and no committed message for key K
- **WHEN** a receipt-only request with key K names A
- **THEN** it returns not committed, and no inbox item or event is written.

#### Scenario: Same key naming another attempt

- **GIVEN** a chat message committed for attempt A with key K and text T
- **WHEN** a request with key K and text T names attempt B
- **THEN** it is refused as a conflicting reuse of the key, not answered with A's receipt.

#### Scenario: Records Ask after a relink

- **GIVEN** a Records Ask written about record R at Capture revision 7, whose lot has since been relinked so that R no longer leads to the named attempt
- **WHEN** it is sent with a new idempotency key, naming R, revision 7 and that attempt
- **THEN** it is refused and nothing is inserted, while a retry of an already committed key still returns its receipt.

#### Scenario: Replay after replacement

- **GIVEN** a chat message accepted for attempt A with key K, and A since replaced by B
- **WHEN** the browser retries with key K, naming A
- **THEN** the original receipt is returned.

#### Scenario: Chat with a finished current attempt

- **GIVEN** a finished, failed or interrupted session whose attempt is still the job's current attempt, not cancelled or superseded, in a batch that is not archived
- **WHEN** the operator sends a chat message naming that attempt
- **THEN** it is accepted, as before.

#### Scenario: Client that names no attempt

- **GIVEN** a browser loaded before this change, sending chat without an attempt
- **WHEN** its message matches an already committed key
- **THEN** the original receipt is returned; otherwise the send is refused with an update-required code and nothing is inserted.
