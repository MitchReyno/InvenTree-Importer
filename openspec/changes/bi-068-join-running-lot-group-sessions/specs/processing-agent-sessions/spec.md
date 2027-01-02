# Capability delta

## ADDED Requirements

### Requirement: A late lot joins an existing session between turns

A queued Research or Images lot SHALL join a session of its batch and stage that can take it, before a new session is formed: a queued one first, then one waiting for an answer or finished, and the oldest of several.

#### Scenario: A lot arrives after the session finished

- **GIVEN** a finished Research session that served one lot under a cap of 5, with the finished-session setting on Always
- **WHEN** a second lot of the batch becomes ready 10 minutes later with a slot to spare
- **THEN** it joins that session after the quiet period, and no session is created.

### Requirement: Which sessions can take a late lot

A session can take a late lot only when it was sealed with the provider, sign-in method, model, effort, instructions, description style, web settings and Match mode the lot would be, has served fewer lots than its room allows, counting those done or gone, and has never held that lot. The lot's step instructions SHALL be those saved when it was queued. A finished session SHALL also need the finished-session setting to allow it.

#### Scenario: Settings changed since the session was formed

- **GIVEN** a finished Images session sealed with one model
- **WHEN** the operator picks another model and a late lot becomes ready
- **THEN** the lot goes to a new session with the new model.

#### Scenario: Step instructions saved while a lot waits

- **GIVEN** a lot queued before the operator changed the Research step instructions, and a finished session sealed after the change
- **WHEN** the lot is claimed
- **THEN** it doesn't join that session, and its own session follows the instructions it was queued with.

### Requirement: Some queued lots always get a new session

A lot queued by Start fresh, after its session failed, or after a session's turn failed to introduce it, SHALL get a new session.

#### Scenario: Start fresh gets a new session

- **GIVEN** two Research sessions of a batch, both with room
- **WHEN** the operator presses Start fresh on a lot of the first
- **THEN** the lot goes to a new session, not the second one.

### Requirement: A late lot waits for a session's turn to end

A lot SHALL NOT join a session whose turn is running. When only a running session could otherwise take it, the lot SHALL stay queued until that turn ends or passes its time limit, with that as its shown reason, and other lots SHALL still be claimed.

#### Scenario: A lot arrives during a turn

- **GIVEN** an Images session with room in the middle of a turn, and a second slot free
- **WHEN** a lot with the same terms becomes ready
- **THEN** the lot stays queued, saying it waits for that session's turn to end, and joins it once the turn ends.

#### Scenario: More lots than room

- **GIVEN** a running Research session with room for one more lot and a slot to spare
- **WHEN** three lots with its terms become ready
- **THEN** the oldest waits for that session, and a new session takes the other two.

### Requirement: A joined lot is introduced by the session's next turn

A lot that joins a session that has already had a conversation SHALL wake it. The session's next turn SHALL open with the lot's own brief, within the opening's budget and naming where the rest is, and SHALL say that the lot has joined. The lot SHALL stay owed that turn while the turn is put back before it is sent. A joined lot Match holds SHALL NOT wake the session on its own.

#### Scenario: Introduced on a resumed conversation

- **GIVEN** a finished session that published lot A's result
- **WHEN** lot B joins
- **THEN** the session's conversation is resumed with lot B's brief in its first prompt, B's result is published by the same session, and A's result is unchanged.

### Requirement: A failed introduction leaves the session as it was

When the turn that introduces a joined lot fails for any reason but the operator's cancel, the lot SHALL be queued again for a new session, unless it already has a current output from that turn. When the turn had no other work, the session SHALL return to the state it was in before the lot joined, and its other lots SHALL keep their state, their outputs and what the operator can do with them. The session's history SHALL keep the turn's failure.

#### Scenario: Provider signed out

- **GIVEN** three finished sessions with room, whose lots are done, and a provider that is signed out
- **WHEN** a late lot joins the first and its turn needs a sign-in
- **THEN** that session is finished again with its lots done and runs no further turn, the late lot goes to a new session that waits for the sign-in, and the other two sessions are untouched.

#### Scenario: The conversation is lost

- **GIVEN** a finished session holding lot A, which is done, and lot B, which has just joined
- **WHEN** the session's conversation can't be resumed
- **THEN** B goes to a new session, and A still reads as done and is told of later corrections as before.

#### Scenario: The worker stops during the turn

- **GIVEN** a finished session whose only work is introducing lot B
- **WHEN** the worker is lost in the middle of the turn and another starts
- **THEN** the session is finished again, and B goes to a new session.

#### Scenario: The turn had other work

- **GIVEN** a session with an unread message for lot A, which lot B has joined
- **WHEN** the turn crashes
- **THEN** B goes to a new session, and the session is interrupted with the message still pending, as without a join.

### Requirement: Nothing about a lot counts for its session until it is introduced

Until a turn has introduced a joined lot, neither a hold on it, its departure nor a question it asked SHALL wake the session, keep it waiting or count as other work. After a failed introduction the session SHALL take no more late lots until another of its turns has run.

#### Scenario: The lot leaves before its first turn

- **GIVEN** a finished session woken only by a joined lot
- **WHEN** the lot is retired before the turn starts
- **THEN** no turn runs, and the session returns to finished.

#### Scenario: The failing lot had asked a question

- **GIVEN** a finished session whose only work is introducing lot B
- **WHEN** B's turn asks a question and then crashes
- **THEN** the session is finished again, B goes to a new session, and the question is closed.

### Requirement: Lots that join before the first conversation are part of the opening

A lot that joins a session that has had no conversation yet SHALL be covered by its opening and settled with it, like the lots it was formed with.

#### Scenario: Joining a session that waits for a slot

- **GIVEN** a Research session formed with one lot, still queued for its first turn
- **WHEN** a second lot joins it
- **THEN** its opening covers both lots, and no lot reads as having joined late.

### Requirement: Session history shows late lots

A session's history SHALL show when each lot joined after its first conversation, the same through every lot.

#### Scenario: A late lot in the history

- **GIVEN** a session that lot B joined after it finished lot A
- **WHEN** its history is read through either lot
- **THEN** both show that B joined, and when.

### Requirement: Finished sessions take late lots by setting

Settings › Agents › Sessions SHALL hold "Add late lots to finished sessions", one of Always, If it finished in the last hour, and Never, starting as Always. It SHALL cover Research and Images and apply from the next claim after a save. It SHALL NOT affect sessions that are queued or waiting for an answer.

#### Scenario: Only recently finished

- **GIVEN** the setting on "If it finished in the last hour", and a session with room that finished 90 minutes ago
- **WHEN** a late lot with its terms becomes ready
- **THEN** the lot goes to a new session.

#### Scenario: Never, with a session waiting for an answer

- **GIVEN** the setting on Never, and a session with room that waits for the operator's answer
- **WHEN** a late lot with its terms becomes ready
- **THEN** the lot joins that session.

## MODIFIED Requirements

### Requirement: Research and Images sessions serve lot groups

For `/7` work, a Research or Images session SHALL serve a lot group: 1 to N lot jobs of its stage, all in the same mode when taken, in one batch, taken oldest first, from queued lots that Match allows and that are neither superseded nor stale. N SHALL be at most the attempt's sealed cap for its stage. A lot that becomes ready after the claim SHALL join an existing session of its batch and stage as "A late lot joins an existing session between turns" says, or go to a new one. Each lot SHALL keep its own job, and the session SHALL hold one concurrency slot.

A lot whose own inputs no session can take SHALL stay queued with no session, and a session SHALL still be able to take the stage's other lots under the sealing rules below: one whose linked Part has a selected attachment, or one with no photo or meaningful note left. Processing SHALL show such a lot's reason and what to change. Once the operator removes that reason, later claims SHALL treat the lot like any other queued lot, with no other action. A lot whose own notes or media are over what one session input can hold, with no such attachment selected, SHALL fail on its own, and the stage's other lots SHALL still be claimed.

#### Scenario: Three lots in one session

- **GIVEN** a Research cap of 5 and three lots decided as new Parts while a fourth waits on its match question
- **WHEN** a Research session is claimed
- **THEN** it serves the three decided lots, and the fourth is taken by a later claim once decided.

#### Scenario: A lot whose Part has a selected attachment

- **GIVEN** a concurrency slot to spare and two lots of a batch with a note, queued for Research, one of them linked to a Part with a selected attachment
- **WHEN** the claim runs after 20 seconds with no lot queued
- **THEN** a session serves the other lot, and the linked lot stays queued with a reason naming its Part's attachment.
- **WHEN** the operator sets the attachment to Not chosen
- **THEN** a later claim takes the linked lot.

### Requirement: Lot groups are sealed when a session can start and the queue is still

The claim SHALL seal a lot group only when a session queued now could take a concurrency slot: fewer queued sessions that could start are waiting for a slot than slots are free under the session limit. A queued session that can't start, as "Sessions that can't start hold nothing back" in processing-coordination says, SHALL NOT count, while one put back to wait for a free VM connection SHALL. It SHALL also wait until no lot still queued has joined or rejoined the stage's queue in that batch within a quiet period of 20 seconds, unless the claim can fill a group to the stage's cap or the oldest lot it can take has been queued for 60 seconds. A lot the claim cannot take now SHALL NOT end the quiet period, however long it has been queued. Until then the lots SHALL stay queued with no session. The same waits SHALL apply before lots join a session that is waiting for an answer or finished, and SHALL NOT apply before they join one that is already queued.

#### Scenario: Lots that become ready seconds apart

- **GIVEN** a Research cap of 5, a concurrency slot to spare and two lots of one batch whose Research is queued 10 seconds apart
- **WHEN** 20 seconds have passed since the second lot was queued
- **THEN** one Research session is claimed and serves both lots, and no session was claimed for the first lot alone.

#### Scenario: No slot to spare

- **GIVEN** every concurrency slot is held or already awaited by a queued session that could start
- **WHEN** lots are queued for Research and no queued session can take them
- **THEN** they stay queued with no session until a slot is to spare.

#### Scenario: A full group does not wait

- **GIVEN** a Research cap of 2, a concurrency slot to spare and three lots queued for Research within a second
- **WHEN** the claim next runs
- **THEN** one session is claimed with the two oldest lots, and the third waits for the quiet period.

#### Scenario: One lot is queued again and again

- **GIVEN** a Research cap of 5, a concurrency slot to spare, one lot queued for Research and another that is queued again every 10 seconds
- **WHEN** the first lot has been queued for 60 seconds
- **THEN** the next claim seals a session that serves it.

### Requirement: Lots per session settings

Settings › Agents › Sessions SHALL hold "Lots per Research session" and "Lots per Images session", each an integer from 1 to 20, defaulting to 5 and 8, sealed into each new `/7` Research and Images attempt. A cap of 1 SHALL give one-lot sessions. An existing session SHALL take late lots only up to the lower of its sealed cap and the setting now.

#### Scenario: Cap changed mid-batch

- **GIVEN** a running Images session sealed with a cap of 8
- **WHEN** the operator sets the cap to 2
- **THEN** the running session keeps its lots and takes no more once it has served 2, and the next Images session takes at most 2.
