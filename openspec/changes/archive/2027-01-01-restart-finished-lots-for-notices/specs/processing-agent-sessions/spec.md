# Capability delta

## ADDED Requirements

### Requirement: A finished lot starts again for a notice once its output is out of force

A lot that a failed session had finished SHALL stay Done and keep its output. Once the newest output that session published for it is no longer in force, and it has an unread notice that would wake a session, the system SHALL queue the lot's stage again, unless its batch is paused, Match doesn't let it start, or a limit below applies. Its next session SHALL be given every unread notice. A notice that would wake no session yet SHALL NOT queue it.

#### Scenario: A notice after the group failed

- **GIVEN** a Research session that finished a lot and then failed, once, so that recovery left the lot Done
- **WHEN** the operator corrects the count of an observation the lot's output relied on
- **THEN** the lot's Research is queued again although its identity is unchanged, and the new session reads what was corrected.

#### Scenario: A notice the failed session never read

- **GIVEN** a lot's first session, which finished it, was then told that a count the output relied on had changed, and failed before reading it
- **WHEN** the failed group is recovered
- **THEN** the lot is queued again and its next session is given the notice.

#### Scenario: A new identity after the failure

- **GIVEN** a lot left Done by its first session, which finished it and then failed
- **WHEN** Examine names the lot as something else, and its photos can be used
- **THEN** Match queues its stages under the new identity as for any finished lot, once, and the session that starts reads every notice waiting for the lot.

### Requirement: A finished lot's output is in force until Processing shows it as stale

An output SHALL count as in force until it is marked stale, a note it rests on is replaced, or a lot it rests on moves on from the Match outcome, identity or binding it was published under. While a finished lot's output is in force, a notice SHALL NOT queue the lot, and the output SHALL stay visible. The notice SHALL wait for the lot's next session, whatever starts it.

#### Scenario: A note the output cites is replaced

- **GIVEN** a finished lot whose first session failed, with an unread notice beside its output in force
- **WHEN** the operator replaces a photo note the output cites
- **THEN** Processing shows the output as stale and the lot's stage is queued again
- **AND** its next session is given the notice.

#### Scenario: A notice that leaves the output in force

- **GIVEN** a lot left Done by its first session, which finished it and then failed
- **WHEN** its Research is told that an amendment was dropped, which stales nothing in the output
- **THEN** no session starts for the notice alone, and the lot stays Done with its output shown and Start fresh available
- **AND** its next session, from Start fresh, Match or a later notice that stales the output, is given the notice.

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
- **THEN** the lot's job stays Done, and Processing shows it as superseded, as it does any job whose photos can't be used, with its out-of-date output
- **AND** once the photo is decoded, the lot is queued again.

### Requirement: Restarting a finished lot for notices is limited

When the failed session had finished the lot, and the lot's group before that failed too, with no Start fresh since, a notice that would queue the lot under an unchanged Match outcome and Capture binding SHALL leave it Failed instead. A session started for a notice that fails before finishing the lot SHALL still get the one retry any unfinished lot gets. A lot left Failed this way SHALL keep its last attempt, and a session that Start fresh gives it SHALL be given the notice.

#### Scenario: The sessions keep failing

- **GIVEN** a lot started again for a notice, whose new session finished it and then failed too
- **WHEN** the operator then corrects a count that its output relied on
- **THEN** no third session starts, and the lot shows as Failed with Start fresh
- **AND** Start fresh gives a new session the notice.

#### Scenario: The session started for the notice fails before finishing

- **GIVEN** a lot started again for a notice
- **WHEN** the new session fails without finishing the lot
- **THEN** the lot is queued once more, and is Failed if that session fails before finishing too
- **AND** its next session is given the notice again only if no session has acknowledged it.

### Requirement: A finished lot too large for a session is marked Failed

When a notice would queue a finished lot whose input can be sealed but is over what one session can take, the system SHALL mark the lot Failed without queueing it, and the lot SHALL keep its last attempt. Under a new Match outcome or Capture binding that Match didn't queue it for, because its photos couldn't be used then, the lot SHALL instead stay Done, and SHALL be queued once its input fits, whatever failed before.

#### Scenario: The lot no longer fits a session

- **GIVEN** a lot left Done by its first session, which finished it and then failed, whose notes have since grown past the size limit of one session's input
- **WHEN** the operator corrects a count that its output relied on
- **THEN** no session starts and the lot shows as Failed, with Start fresh once its input fits again.

### Requirement: The rules on notices leave other ways to queue a finished lot alone

The rules on notices to a finished lot SHALL NOT limit Match, Start or Start fresh, which queue it by rules of their own.

#### Scenario: A new identity while the lot can't be sealed

- **GIVEN** a finished lot with a notice waiting, whose Part has a selected attachment
- **WHEN** the operator says that the lot is something else
- **THEN** Match queues its stage for the new identity at once, and it waits without an attempt, with its out-of-date output still listed
- **AND** once the operator clears the attachment, a session starts if the input fits, and is given the notice.

### Requirement: Start fresh measures a lot as its next claim would

Start fresh SHALL measure a lot's input as the lot's next claim would seal it for a session of its own. While that is over what one session can take, Start fresh SHALL be refused and the lot SHALL stay as it is.

#### Scenario: Start fresh at the size limit

- **GIVEN** a lot whose last session failed, whether or not it had finished the lot, and whose notes put its next claim's input just over the limit
- **WHEN** the operator reads Processing or asks for Start fresh
- **THEN** Start fresh is refused for the size of the input, and the lot keeps its last session's attempt
- **AND** once the notes are short enough to fit, Start fresh is accepted and the lot gets a session.

### Requirement: A lot its session kept isn't started again for the same notice

A lot that a live session keeps through an identity change SHALL NOT be given another session for the notice of that change. If that session fails before it publishes under the new identity, the lot is unfinished. It SHALL then be queued once more, unless its group before also failed without finishing it, with no Start fresh since.

#### Scenario: A live session keeps the lot through a new identity

- **GIVEN** a lot's first session, still running, that published its output for the lot
- **WHEN** the lot gets a new identity, and Match tells the session what to do with it
- **THEN** the lot stays in that session, and no other session starts for that notice
- **AND** if the session then fails without publishing again, the lot is queued once. Its next session works under the new identity, and is given the notice only if no session has acknowledged it.
