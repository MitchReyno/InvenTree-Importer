# Capability delta

## ADDED Requirements

### Requirement: A ready lot joins an existing session

For `/7` work, the claim SHALL place a ready Research or Images lot in an existing session of its batch and stage that can take it, before forming a new one. When several sessions can take the lot, the oldest SHALL take it. The lot SHALL be sealed with its own input at the join, and the inputs of the session's other lots SHALL NOT change. The joined lot's job SHALL follow the session's state.

#### Scenario: A lot joins a running session

- **GIVEN** a running Research session with a cap of 10 that holds one lot in full mode
- **WHEN** a second lot of the batch is decided in full mode
- **THEN** the second lot joins that session, no new Research session is created, and the session still holds one slot.

#### Scenario: A lot joins a session that has not started

- **GIVEN** a queued Images session that has not sent its opening brief
- **WHEN** another lot of the batch becomes ready
- **THEN** the lot joins the session, and the opening brief lists it with the others.

#### Scenario: A finished session takes a late lot

- **GIVEN** an Images session that has published its lots' proposals and is finished
- **WHEN** a photo added to the batch gives a new lot that Match allows
- **THEN** the lot joins the session, and the session is queued for another turn.

#### Scenario: Two sessions have room

- **GIVEN** two running Research sessions in full mode, both with room
- **WHEN** a lot becomes ready in full mode
- **THEN** it joins the one queued first.

### Requirement: When a session can take a lot

A session SHALL take a joining lot only when: its attempt is queued, running, waiting for the user or finished, with an active lot; the lot's mode, step text and agent settings equal those the session was created with; it has never held the lot; it has room under "Lots per session settings"; and its sealed media with the lot's stays within one input's limits. A lot that no session can take SHALL go to a new session.

#### Scenario: The session is full

- **GIVEN** a running Research session that has held as many lots as its cap, one of which has since left
- **WHEN** another lot becomes ready
- **THEN** the lot goes to a new session.

#### Scenario: Another mode

- **GIVEN** a running Research session created in full mode
- **WHEN** a lot becomes ready in identify mode
- **THEN** the lot does not join it, and joins an identify-mode session or a new one.

#### Scenario: Other step text

- **GIVEN** a running Images session created before the operator edited the Images instructions
- **WHEN** a lot queued after the edit becomes ready
- **THEN** the lot does not join it.

#### Scenario: Settings saved between lots

- **GIVEN** a running Research session created with public pages on
- **WHEN** the operator turns public pages off, or changes Research's model or effort, and another lot then becomes ready
- **THEN** the lot does not join it, and its new session runs with the saved settings.

#### Scenario: Media over the limits

- **GIVEN** a session whose sealed media, with a ready lot's media, would pass one input's limits
- **WHEN** the lot is claimed
- **THEN** the lot goes to another session that can take it, or to a new one.

#### Scenario: A photo removed from an earlier lot

- **GIVEN** a session that was sealed with lot A's photo, which the operator has since removed from A
- **WHEN** lot B is checked against the session's media limits
- **THEN** A's removed photo still counts, and media added to A after the session was sealed does not.

#### Scenario: The session fails as the lot is claimed

- **GIVEN** a ready lot and a running session that could take it
- **WHEN** the session fails before the join is committed
- **THEN** the lot does not join it, stays queued, and is claimed by a later pass.

#### Scenario: An interrupted session

- **GIVEN** an interrupted Research session with room under its cap
- **WHEN** a lot becomes ready
- **THEN** the lot does not join it.

### Requirement: A session is told when a lot joins

A join SHALL send the session a `lot_joined` change in a `bench-intake-revision/2` item on the session's control path, naming the lot. A running turn SHALL receive it ahead of the lot's own items. A session that holds no slot SHALL be woken for it as for its other control items, and not while its batch is paused or archived. With the notice, the session SHALL be told that the lot is new work to read with `read_lot`, and that a lot already listed in the opening brief needs no second read.

#### Scenario: Told during a turn

- **GIVEN** a Research session running a turn on lot A
- **WHEN** lot B joins
- **THEN** the turn's next delivery carries `lot_joined` for B before any of B's own items.

#### Scenario: Told while idle

- **GIVEN** a finished Images session holding no slot, in a batch that is not paused
- **WHEN** lot B joins
- **THEN** the session is queued, and its next turn starts with `lot_joined` for B and the instruction to read it.

#### Scenario: A paused batch

- **GIVEN** a finished Images session in a paused batch
- **WHEN** lot B joins
- **THEN** the session is not queued until the batch is resumed.

#### Scenario: The lot leaves before it is read

- **GIVEN** a session holding lot A, which lot B joined, with B's `lot_joined` item not yet delivered
- **WHEN** B's identity is changed by Examine
- **THEN** B is released, and the session receives `lot_joined` and then `lot_left` for B in that order.

### Requirement: A joined lot is a full member

From the join, `read_lot`, the session's media tools and proposals SHALL treat the lot as they treat a lot the session was created with, under the same eligibility and validation. The lot's media SHALL be retained for as long as the session's own.

#### Scenario: Working on a joined lot

- **GIVEN** lot B joined a Research session that was created with lot A, and Match does not hold B
- **WHEN** the session reads B with `read_lot`, previews a photo that only B holds and submits a valid proposal for B
- **THEN** all three succeed.

#### Scenario: A lot that never joined

- **GIVEN** a Research session holding lots A and B
- **WHEN** it calls `read_lot` or proposes for lot C, which was claimed by another session
- **THEN** both are refused naming the lot.

#### Scenario: A lot that left

- **GIVEN** lot B joined a session and was then released
- **WHEN** the session calls `read_lot` for B
- **THEN** it is refused.

### Requirement: Session history shows a join

A session's history SHALL show each lot that joined it, at the time it joined, and the joined lot's own history SHALL show the same entry. The lot's brief SHALL be dated at its join.

#### Scenario: Opening the session page after a join

- **GIVEN** lot B joined a Research session ten minutes after the session was created with lot A
- **WHEN** the operator opens the session's page, or B's history
- **THEN** both show "Lot B joined this session" at the join's time, with B's brief dated then.

### Requirement: An unseen joined lot moves on when the conversation is gone

When a session cannot reopen its provider conversation, a lot whose `lot_joined` notice was never delivered SHALL be released and requeued. Lots the session had been told about SHALL keep their existing handling.

#### Scenario: A finished session cannot resume

- **GIVEN** a finished Images session that lot B joined, whose provider conversation no longer exists
- **WHEN** the session is resumed and settles as interrupted
- **THEN** B is released and requeued for another session, and the session's earlier lots wait for Start fresh as before.

## MODIFIED Requirements

### Requirement: Research and Images sessions serve lot groups

For `/7` work, a Research or Images session SHALL serve a lot group: 1 to N lot jobs of its stage, in one batch. A new group SHALL be formed, oldest first, from queued lots that Match allows, that are neither superseded nor stale, that are all in the same mode at claim, and that no existing session can take. N SHALL be the attempt's sealed cap for its stage. A lot that becomes ready after the claim SHALL join an existing session that can take it, and SHALL go to a new session only when none can. Each lot SHALL keep its own job, and the session SHALL hold one concurrency slot.

#### Scenario: Three lots in one session

- **GIVEN** a Research cap of 5 and three lots decided as new Parts while a fourth waits on its match question
- **WHEN** a Research session is claimed
- **THEN** it serves the three decided lots, and the fourth joins the same session once decided in the same mode.

### Requirement: Lots per session settings

Settings › Agents › Sessions SHALL hold "Lots per Research session" and "Lots per Images session", each an integer from 1 to 20, defaulting to 5 and 8, sealed into each new `/7` Research and Images attempt. A cap of 1 SHALL give one-lot sessions. A session SHALL take a joining lot only while the lots it has ever held number fewer than the lower of its sealed cap and the current setting.

#### Scenario: Cap changed mid-batch

- **GIVEN** a running Images session sealed with a cap of 8 that holds three lots
- **WHEN** the operator sets the cap to 2
- **THEN** the running session keeps its lots and takes no more, and the next Images session takes at most 2.

#### Scenario: Cap raised mid-batch

- **GIVEN** a running Research session sealed with a cap of 5 that has held five lots
- **WHEN** the operator sets the cap to 10
- **THEN** the session takes no more lots, and the next Research session takes up to 10.

### Requirement: Lots leave a group individually

A lot whose identity is changed after it joined by anyone but the group's own session SHALL be released and requeued, with the session told. A released lot SHALL NOT rejoin the session it left. A failed session's incomplete lots SHALL be requeued one by one, and Start fresh on a lot SHALL move it out of its session, to another session that can take it or to a new one.

#### Scenario: Amendment releases one Images lot

- **GIVEN** a running Images session serving lots A and B
- **WHEN** lot A's Research session amends A's identity and the new search finds a candidate
- **THEN** A is released from the Images group with the session told, B keeps running, and A joins another Images session that can take it, or a new one, once Match allows it.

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
