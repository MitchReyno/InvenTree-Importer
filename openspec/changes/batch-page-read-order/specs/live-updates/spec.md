## ADDED Requirements

### Requirement: The batch page shows the newest batch it has read

On every tab but Changes, the batch page SHALL take a newer batch once it is read, unless something is unsaved or a command is unanswered, and SHALL take it as soon as neither holds. Processing SHALL show the newest batch even while something is unsaved, and SHALL never go back to an older one. A reply or read that lands late SHALL NOT replace a newer batch.

#### Scenario: Examine forms a lot while Processing is open

- **GIVEN** Processing is open with nothing unsaved
- **WHEN** Examine forms a lot
- **THEN** the page counts the new lot without a reload, and no banner says the review is unavailable or changed.

#### Scenario: Live updates are down

- **GIVEN** live updates are disconnected
- **WHEN** a polled read shows a revision Capture hasn't been read at
- **THEN** Capture is read once for that revision, and the page takes it.

#### Scenario: Capture recovers while an approval is being sent

- **GIVEN** an approval is unanswered on Changes and Capture couldn't be read
- **WHEN** Capture is read again at a newer revision, before the approval is answered
- **THEN** the page isn't reloaded under it, and the approved round is never called unavailable.

#### Scenario: Another change arrives under unsaved input

- **GIVEN** unsaved input on Processing, which shows a lot formed since
- **WHEN** another change is read before its operator review
- **THEN** the page keeps showing that lot until it can show the newer batch.

### Requirement: Reads and replies never drop unsent input

A newer batch, a reply or a late read SHALL NOT drop unsent input or close an open session drawer; only the operator's own discard SHALL. Unsaved input SHALL stay as typed and SHALL be saved against the revision it was made on.

#### Scenario: Examine forms a lot under unsaved instructions

- **GIVEN** Processing is open with unsaved batch instructions
- **WHEN** Examine forms a lot
- **THEN** the page counts the new lot and the instructions stay as typed; once they are saved or discarded, the next save names the newest revision.

#### Scenario: Examine forms a lot under an unsaved correction

- **GIVEN** Processing's Examine page holds an unsaved reading
- **WHEN** Examine forms another lot
- **THEN** Lots formed lists the new lot and the reading stays as typed.

#### Scenario: The batch is archived elsewhere under unsaved input

- **GIVEN** unsaved input on Processing
- **WHEN** another client archives the batch
- **THEN** the page shows it as archived, keeps the input locked as typed, and lets the operator discard it.

#### Scenario: A save is answered after the operator moved on

- **GIVEN** batch instructions or a session answer sent from Processing and unanswered
- **WHEN** the operator begins a correction in Examine and the reply then lands
- **THEN** the correction stays as typed.

#### Scenario: A question is answered in a session drawer

- **GIVEN** a session drawer open on two questions
- **WHEN** the operator answers one
- **THEN** the drawer stays open, focus moves to the other question, and its answer names the newest revision.

### Requirement: Only a change held back is announced

The batch page SHALL say that the batch changed elsewhere, or that the operator review changed, only when the batch moved on and the page keeps showing the earlier one: on Changes, under unsaved input in Review or Capture, or when the newer Capture can't be read. While a read, or the operator's own save sent before the change was read, could still explain the difference, commands that need the review SHALL wait without a banner. A read that fails SHALL still say so.

#### Scenario: A save's reads land before its reply

- **GIVEN** a lot edit in Review whose save is unanswered
- **WHEN** a live update brings the reads of that save first
- **THEN** no banner names another client or an unavailable review, before or after the reply.

#### Scenario: A change is held back before any review was read

- **GIVEN** an unsaved title in Capture, whose operator review was never read
- **WHEN** another client changes the batch and both are read
- **THEN** the page says the review changed and keeps the title as typed.

#### Scenario: Another client changes the batch under a draft

- **GIVEN** an unsaved lot edit in Review
- **WHEN** another client changes the batch
- **THEN** the page says the saved capture changed, keeps the edit and offers to load the saved values.

### Requirement: A failed read of the batch is read again

While the batch or its operator review can't be read, the batch page SHALL say so, including when it was never read. It SHALL read again every failed read of the batch on screen until it works, waiting longer after each failure up to a minute. It SHALL NOT read again while the page is hidden or offline, SHALL NOT repeat a read the server refused for a reason that asking again can't change, and SHALL stop once the read works. The recovery SHALL NOT remount what is open.

#### Scenario: The first operator review fails

- **GIVEN** Capture is open, live updates are connected and the first operator review failed
- **WHEN** the server can answer again and nothing in the batch changes
- **THEN** a banner said the review was unavailable, and it goes once the review is read by itself.

#### Scenario: The list of lots to review fails

- **GIVEN** Review is open, live updates are connected and its first read of the lots failed
- **WHEN** the server can answer again and nothing in the batch changes
- **THEN** the lots show without a reload.

#### Scenario: Capture recovers on Changes at a newer batch

- **GIVEN** a round open on Changes and a failed read of Capture
- **WHEN** Capture is read again at a newer revision
- **THEN** the round stays as shown and the page says the batch changed elsewhere.

### Requirement: Unknown lineage is not shown as no lots

Until the operator review says which lots a split or merged lot became, Capture SHALL show no lot count for a photo group whose batch has retired lots, rather than 0.

#### Scenario: A photo of a split lot before the review is read

- **GIVEN** a photo linked only to a lot that was split
- **WHEN** Capture shows it before the operator review is read
- **THEN** no lot count shows, and once the review is read it counts the lots the split made.
