## ADDED Requirements

### Requirement: The batch page shows the newest batch it has read

On every tab but Changes, the batch page SHALL take a newer batch once it is read, unless something is unsaved or a command is unanswered, and SHALL take it as soon as neither holds. Processing SHALL show the newest batch even while something is unsaved, and SHALL keep open drawers and unsent input when it changes. Unsaved input SHALL stay as typed and SHALL be saved against the revision it was made on. A reply or read that lands late SHALL NOT replace a newer batch.

#### Scenario: Examine forms a lot while Processing is open

- **GIVEN** Processing is open with nothing unsaved
- **WHEN** Examine forms a lot
- **THEN** the page counts the new lot without a reload, and no banner says the review is unavailable or changed.

#### Scenario: Examine forms a lot under unsaved instructions

- **GIVEN** Processing is open with unsaved batch instructions
- **WHEN** Examine forms a lot
- **THEN** the page counts the new lot and the instructions stay as typed; once they are saved or discarded, the next save names the newest revision.

#### Scenario: Live updates are down

- **GIVEN** live updates are disconnected
- **WHEN** a polled read shows a revision Capture hasn't been read at
- **THEN** Capture is read once for that revision, and the page takes it.

#### Scenario: Capture recovers while an approval is being sent

- **GIVEN** an approval is unanswered on Changes and Capture couldn't be read
- **WHEN** Capture is read again at a newer revision, before the approval is answered
- **THEN** the page isn't reloaded under it, and the approved round is never called unavailable.

### Requirement: Only a change held back is announced

The batch page SHALL say that the batch changed elsewhere, or that the operator review changed, only when the batch moved on and the page keeps showing the earlier one: on Changes, under unsaved input in Review or Capture, or when the newer Capture can't be read. While a read, or the operator's own save sent before the change was read, could still explain the difference, commands that need the review SHALL wait without a banner. A read that fails SHALL still say so.

#### Scenario: A save's reads land before its reply

- **GIVEN** a lot edit in Review whose save is unanswered
- **WHEN** a live update brings the reads of that save first
- **THEN** no banner names another client or an unavailable review, before or after the reply.

#### Scenario: Another client changes the batch under a draft

- **GIVEN** an unsaved lot edit in Review
- **WHEN** another client changes the batch
- **THEN** the page says the saved capture changed, keeps the edit and offers to load the saved values.

### Requirement: Unknown lineage is not shown as no lots

Until the operator review says which lots a split or merged lot became, Capture SHALL show no lot count for a photo group whose batch has retired lots, rather than 0.

#### Scenario: A photo of a split lot before the review is read

- **GIVEN** a photo linked only to a lot that was split
- **WHEN** Capture shows it before the operator review is read
- **THEN** no lot count shows, and once the review is read it counts the lots the split made.
