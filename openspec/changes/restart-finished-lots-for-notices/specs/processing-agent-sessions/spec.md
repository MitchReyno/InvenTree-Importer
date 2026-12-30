# Capability delta

## MODIFIED Requirements

### Requirement: Lots leave a group individually

A lot whose identity is changed after the claim by anyone but the group's own session SHALL be released and requeued, with the session told. A failed session's incomplete lots SHALL be requeued one by one, and Start fresh on a lot SHALL move it to a new session.

A lot that a failed session had finished SHALL keep its output and read as Done while it has no notice waiting that would wake a session. When it has one, whatever the notice says and whether it came before, during or after the failure, the system SHALL queue the lot's stage again once Match lets it start, and its next session SHALL be given the notice. A notice that would wake no session yet, such as a value notice still settling or one sent as context, SHALL NOT queue it by itself.

This SHALL be limited. When the failed session had finished the lot, and the lot's group before that failed too, with no Start fresh since, a waiting notice SHALL leave the lot Failed instead of queueing it, whether or not the earlier group had finished it. A session started for a notice that fails before finishing the lot SHALL still get the one retry any unfinished lot gets. The lot's output SHALL stand as the notice left it, Processing SHALL show it as Failed with Start fresh, and a session started that way SHALL be given the notice.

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

#### Scenario: A notice that leaves the output in force

- **GIVEN** a lot left Done by a session that finished it and then failed, once
- **WHEN** its Research is sent a notice that stales nothing it published
- **THEN** its Research is queued again to read the notice, and its earlier output stays current until another replaces it.

#### Scenario: A notice the failed session never read

- **GIVEN** a session that finished a lot, was then sent a notice about it, and failed before reading it
- **WHEN** recovery takes the lot out of the failed group
- **THEN** the lot is queued again and its next session is given the notice.

#### Scenario: The sessions keep failing

- **GIVEN** a lot started again for a notice, whose new session finished it and then failed too
- **WHEN** another notice that would wake a session waits for it
- **THEN** no third session starts, the lot shows as Failed with Start fresh, and its last output is kept
- **AND** Start fresh gives a new session the notice.

#### Scenario: The session started for the notice fails before finishing

- **GIVEN** a lot started again for a notice
- **WHEN** the new session fails without finishing the lot
- **THEN** the lot is queued once more with the notice, and is Failed if that session fails before finishing too.

#### Scenario: The lot no longer fits a session

- **GIVEN** a lot left Done by a session that finished it and then failed, whose photos and notes have since grown past what one session can take
- **WHEN** a notice that would wake a session waits for it
- **THEN** no session starts and the lot shows as Failed, with Start fresh once its inputs fit again.

#### Scenario: A new identity after the failure

- **GIVEN** a lot left Done by a session that finished it and then failed
- **WHEN** Examine names the lot as something else
- **THEN** Match queues its stages under the new identity as for any finished lot, once, and the session that starts reads every notice waiting for the lot.

### Requirement: Briefs list dropped amendments as context only

The briefs of the lot's Research and of the Examine lead SHALL list a dropped amendment with what it said, marked as context only, including for a Research session that starts after the drop, and after the identity it was merged into is replaced. A proposal citing it SHALL be refused.

#### Scenario: Citing a dropped amendment

- **GIVEN** a Research session whose brief lists a dropped amendment
- **WHEN** it publishes a new amendment that cites the dropped one
- **THEN** the new one is refused as stale.

#### Scenario: The lot's Research session had failed at the drop

- **GIVEN** a lot whose Research finished, whose session then failed, once, and whose amendment gave the MPN 1N4148W-7-F
- **WHEN** the amendment is dropped
- **THEN** Research starts again once Match lets it, even when the identity is unchanged
- **AND** the new session's brief lists the amendment with 1N4148W-7-F and why it went stale, and its inbox still has the unread notice, before it can publish.

#### Scenario: The lot has no Research session at the drop

- **GIVEN** a lot whose Research is Failed because its last two sessions failed, and whose amendment gave the MPN 1N4148W-7-F
- **WHEN** the amendment is dropped
- **THEN** no session is started for the drop alone
- **AND** once the operator starts Research fresh, or Match starts it for a new identity, the new session's brief lists the amendment and its inbox still has the unread notice, before it can publish.
