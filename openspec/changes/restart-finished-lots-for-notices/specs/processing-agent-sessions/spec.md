# Capability delta

## MODIFIED Requirements

### Requirement: Lots leave a group individually

A lot whose identity is changed after the claim by anyone but the group's own session SHALL be released and requeued, with the session told. A failed session's incomplete lots SHALL be requeued one by one, and Start fresh on a lot SHALL move it to a new session.

A lot that a failed session had finished SHALL read as Done and keep its output. An output is in force until Processing shows it as stale. That is so once it was marked stale, once a note it rests on was replaced, or once a lot it rests on has moved on from the Match outcome, identity or binding it was published under. Once the lot has no output in force from that session, and has an unread notice that would wake a session, whether it came before, during or after the failure, the system SHALL queue the lot's stage again when Match lets it start, and its next session SHALL be given every unread notice. A notice that would wake no session yet, such as a value notice still settling or one sent as context, SHALL NOT queue it by itself.

The system SHALL take such a lot from its last session's attempt only in the transaction that sealed its input and found that one session can take it. While its input can't be sealed, for example because its Part has a selected attachment or a photo is still being decoded, the lot SHALL stay Done with its out-of-date output, and the notice SHALL wait. The system SHALL look at the lot again within 30 seconds of a change to its batch or to the agent settings, and otherwise at least every 15 minutes, and SHALL NOT seal its input again in between.

While such a lot's output is in force, a notice SHALL NOT queue it, and the output SHALL stay visible. The notice SHALL wait, and SHALL be given to the lot's next session, whatever starts it.

When Match gave such a lot, with its notice unread, another outcome while its input couldn't be sealed, and so didn't queue it, the system SHALL queue it once its input fits, whatever failed before, and SHALL leave it Done until then.

Otherwise restarting SHALL be limited. When the failed session had finished the lot, and the lot's group before that failed too, with no Start fresh since, a notice that would queue the lot SHALL leave it Failed instead, whether or not the earlier group had finished it. A session started for a notice that fails before finishing the lot SHALL still get the one retry any unfinished lot gets. A lot whose input can be sealed, but whose photos and notes are over what one session can take when the notice would queue it, SHALL be marked Failed without being queued. In both cases the lot SHALL keep its last session's attempt, Start fresh SHALL be available once nothing else prevents it, and a session started that way SHALL be given the notice.

Start fresh SHALL measure a lot's input as the lot's next claim would seal it for a session of its own. While that is over what one session can take, Start fresh SHALL be refused and the lot SHALL stay as it is.

#### Scenario: Amendment releases one Images lot

- **GIVEN** a running Images session serving lots A and B
- **WHEN** lot A's Research session amends A's identity and the new search finds a candidate
- **THEN** A is released from the Images group with the session told, B keeps running, and A joins a later Images group once Match allows it.

#### Scenario: Session fails

- **GIVEN** an Images session that finished one of its three lots
- **WHEN** it fails
- **THEN** the two unfinished lots are requeued individually, and the finished lot keeps its proposal.

#### Scenario: A failed worker still occupies its slot

- **WHEN** a failed group still holds its worker slot
- **THEN** completed lot outputs remain available and every unfinished lot from the group waits for confirmed worker exit before another group can claim it, regardless of what requeued it
- **AND** unrelated groups can continue

#### Scenario: Start fresh on the last active lot

- **WHEN** the operator restarts the last active lot of a group whose provider process still holds its slot
- **THEN** the command accepts the restart, the lot waits for a replacement, and the worker can claim the replacement once the old slot is released after confirmed process exit.

#### Scenario: A notice after the group failed

- **GIVEN** a Research session that finished a lot and then failed, once, so that recovery left the lot Done
- **WHEN** the operator corrects the count of an observation the lot's output relied on
- **THEN** the lot's Research is queued again although its identity is unchanged, and the new session reads what was corrected.

#### Scenario: A note the output cites is replaced

- **GIVEN** a finished lot whose session failed, with an unread notice beside its output in force
- **WHEN** the operator replaces a photo note the output cites
- **THEN** Processing shows the output as stale and the lot's stage is queued again
- **AND** its next session is given the notice.

#### Scenario: A notice that leaves the output in force

- **GIVEN** a lot left Done by a session that finished it and then failed
- **WHEN** its Research is told that an amendment was dropped, which stales nothing in the output
- **THEN** no session starts for the notice alone, and the lot stays Done with its output shown and Start fresh available
- **AND** its next session, from Start fresh, Match or a later notice that stales the output, is given the notice.

#### Scenario: A notice the failed session never read

- **GIVEN** a session that finished a lot, was then told that a count the output relied on had changed, and failed before reading it
- **WHEN** the failed group is recovered
- **THEN** the lot is queued again and its next session is given the notice.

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

#### Scenario: The lot no longer fits a session

- **GIVEN** a lot left Done by a session that finished it and then failed, whose notes have since grown past the size limit of one session's input
- **WHEN** the operator corrects a count that its output relied on
- **THEN** no session starts and the lot shows as Failed, with Start fresh once its input fits again.

#### Scenario: Start fresh at the size limit

- **GIVEN** a lot whose last session failed, whether or not it had finished the lot, and whose notes put its next claim's input just over the limit
- **WHEN** the operator reads Processing or asks for Start fresh
- **THEN** Start fresh is refused for the size of the input, and the lot keeps its last session's attempt
- **AND** once the notes are short enough to fit, Start fresh is accepted and the lot gets a session.

#### Scenario: The lot can't be sealed yet

- **GIVEN** a lot left Done by a session that finished it and then failed, whose Part has a selected attachment
- **WHEN** the operator corrects a count that its output relied on
- **THEN** the lot stays Done with its out-of-date output, and Start fresh is refused because of the attachment
- **AND** once the operator clears the attachment, the lot is queued again, or shows as Failed if its photos and notes no longer fit a session.

#### Scenario: A new identity after the failure

- **GIVEN** a lot left Done by a session that finished it and then failed
- **WHEN** Examine names the lot as something else
- **THEN** Match queues its stages under the new identity as for any finished lot, once, and the session that starts reads every notice waiting for the lot.
