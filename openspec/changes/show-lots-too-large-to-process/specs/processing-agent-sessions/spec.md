# Capability delta

## ADDED Requirements

### Requirement: A lot over a session's limits says so

In a live batch, a lot over the media limits, for how many photos and documents one session takes and how much their notes hold, SHALL be shown in its own state with that as the reason, and SHALL NOT read as replaced by other work. A lot refused for its size when a session was due to take it SHALL be shown as Failed with the same reason until it is queued again. The reason SHALL say to remove photos or documents, and that shortening long notes may be enough.

#### Scenario: A lot fails its first wait

- **GIVEN** a lot no session has had, waiting for Research
- **WHEN** its notes grow past what one session takes before a session is due to take it
- **THEN** Processing lists its Research as Failed with that reason
- **AND** once the operator shortens the notes and queues it again, a session takes it.

#### Scenario: A finished lot gets more photos

- **GIVEN** a lot whose Research is Done
- **WHEN** it gets more photos than one session takes
- **THEN** its Research still reads as Done, with that reason, and Start fresh is refused.

#### Scenario: A question on a lot that grew

- **GIVEN** a lot with an open question from its session
- **WHEN** it gets more photos than one session takes
- **THEN** the question stays open and can be answered.

### Requirement: The size reason gives way where another says more

A waiting lot whose Part has a selected attachment SHALL give the attachment as its reason in place of its size. A lot whose wait was cancelled or replaced SHALL give no reason. The limit on a session's whole input, which the media and all other text share, SHALL be checked only when a session is due or Start fresh is offered, so a lot over that limit alone SHALL give no reason before then.

#### Scenario: The attachment comes first

- **GIVEN** a waiting lot over the limit, whose Part has a selected attachment
- **WHEN** the operator opens Processing
- **THEN** the lot says that a session can't take the attachment
- **AND** once the operator clears it, the lot says that it is over the limit.

## MODIFIED Requirements

### Requirement: A lot whose wait ended stays listed

The Processing read SHALL list a lot job that has no current attempt because its wait for a session ended, when a session took it before or, in a live batch, the wait failed, and its lot is not retired. It SHALL show the job in its own state, or as superseded in an archived batch, with the outputs that still count and nothing to cancel. Any other job no session ever took SHALL NOT be listed once its wait ends.

#### Scenario: Cancelled while waiting

- **GIVEN** a lot with a Research output, started fresh and waiting for a session
- **WHEN** the operator cancels the wait
- **THEN** Processing lists the lot as cancelled with its Research output.

#### Scenario: Never had a session

- **GIVEN** a lot waiting for its first session
- **WHEN** the operator cancels the wait
- **THEN** Processing does not list the job.

#### Scenario: A failed wait in an archived batch

- **GIVEN** a lot no session has had, whose wait failed for its size
- **WHEN** the operator archives the batch
- **THEN** neither Processing nor the header shows the job.

### Requirement: A notice leaves a finished lot Done while its input can't be sealed

For a notice, the system SHALL take a finished lot from its last session's attempt only in the transaction that sealed its input and found that one session can take it. While the input can't be sealed, the notice SHALL wait and leave the lot Done with its out-of-date output. The system SHALL look again within 30 seconds of a change to the batch or the agent settings, and otherwise at least every 15 minutes, and SHALL NOT seal the input in between.

#### Scenario: The lot can't be sealed yet

- **GIVEN** a lot left Done by its first session, which finished it and then failed, whose Part has a selected attachment
- **WHEN** the operator corrects a count that its output relied on
- **THEN** the lot stays Done with its out-of-date output, and Start fresh is refused because of the attachment
- **AND** once the operator clears the attachment, the lot is queued again, or shows as Failed if its photos and notes no longer fit a session.

#### Scenario: A photo is still being decoded

- **GIVEN** a lot left Done by its first session, which finished it and then failed, with a photo still being decoded
- **WHEN** the operator corrects a count that its output relied on
- **THEN** the lot's job stays Done, and Processing shows it as superseded, as it does any job whose photos aren't ready and aren't over a session's limits, with its out-of-date output
- **AND** once the photo is decoded, the lot is queued again.
