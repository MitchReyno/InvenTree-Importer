## ADDED Requirements

### Requirement: A lot stays in its sessions when its identity changes

For `/7` work, an identity change by anyone SHALL NOT end a lot's membership of its Research or Images group, before or after the group's first turn. The lot SHALL wait in the group until its identity is current and Match has settled it, while its other lots run.

#### Scenario: A reading corrected while the group runs

- **GIVEN** a running Research session serving lots A and B, which has published an output for each
- **WHEN** the operator corrects a reading on lot A that its identity cites
- **THEN** lot A stays in the group and waits, the session keeps working on B, and no new Research session is claimed for A

#### Scenario: Before the group's first turn

- **GIVEN** an Images session claimed with lots A and B that has not run
- **WHEN** Examine publishes lot A's identity with a different MPN
- **THEN** lot A stays in the group and waits for Match, the session starts for B, and A runs in the same session once Match allows it

#### Scenario: Every lot of the group waits

- **GIVEN** a finished one-lot Research session
- **WHEN** the lot's identity goes stale
- **THEN** the session stays waiting without a concurrency slot until its lot can run again

#### Scenario: Claimed again once the identity settles

- **GIVEN** that waiting one-lot Research session, after a reading correction staled its lot's identity
- **WHEN** the lead publishes the lot's identity again with a different MPN and Match settles it
- **THEN** the worker claims the session, which receives the `match` item for the lot's new revision and runs, and is not queued again before that turn

### Requirement: The session is told what went stale and why

When a lot's identity stops being current for a session, each group holding it SHALL get an `identity_hold` to stop work on that lot at the end of its turn, and the items naming the cause and the outputs it staled SHALL wait with the lot. When the lot can run again, the session SHALL get one decision item naming the identity change and the outputs, questions and flags to decide on; a continuation `match` item MAY also list the same outputs. Each item that lets a held lot go on SHALL say that any hold on it is over, since one read can give both. A resumed turn SHALL name in its prompt each lot that can run, whose `match` item the session has acknowledged, and for which it has since neither stored an output nor finished a turn that began owing it. If one of those lots is held before the prompt is sent, the turn SHALL go back to the queue.

#### Scenario: A revision the session has not reached

- **GIVEN** a Research group working on lot A at identity revision 3
- **WHEN** a request moves A's identity to revision 4, which is current
- **THEN** the group gets an `identity_hold` for A, since A's identity is no longer current for it

#### Scenario: The hold reaches a running turn

- **GIVEN** a Research session mid-turn on lots A and B
- **WHEN** the operator moves a region that lot A's identity cites
- **THEN** the turn receives an `identity_hold` for A by steering, ahead of A's other items, and A's items wait

#### Scenario: A new identity settles

- **GIVEN** that session, with output P on lot A no longer current
- **WHEN** Examine publishes A's identity with MPN 74HCT00 and Match settles it
- **THEN** the session receives Examine's identity notice and then one `match` item naming the identity's change from revision 3 to 4, the MPN as the changed field, and P as an output to keep or revise

#### Scenario: The same identity after a correction

- **GIVEN** the same session, lot A's identity stale after a reading correction
- **WHEN** the lead publishes A's identity with the same MPN, manufacturer and aliases, and Match settles it
- **THEN** the session receives one decision item naming A's identity at the same revision with no changed field, and P as an output to keep or revise, possibly followed by a continuation `match` item that also lists P

#### Scenario: A hold and its release in one read

- **GIVEN** an idle Images session whose lot A was held by a region correction and released before the session's next turn
- **WHEN** that turn reads its inbox and gets the `identity_hold` and the decision item together
- **THEN** the decision item says that any hold on A is over, including one given with it

#### Scenario: A turn owed for a released lot

- **GIVEN** a group session that acknowledged lot A's `match` item and ended its turn without storing an output for A, with nothing new in its inbox
- **WHEN** it is resumed for the turn it is owed
- **THEN** its prompt says it has no new inbox items and names A as released, with no output stored since

#### Scenario: Two changes in a row

- **GIVEN** a Research session that acknowledged the `match` item for lot A's revision 4, which listed output P, and has not yet kept or revised P
- **WHEN** a second change moves A to revision 5 and Match settles it
- **THEN** the `match` item for revision 5 lists P as an output to keep or revise

#### Scenario: An operator correction that stands

- **GIVEN** a Research session whose output P on lot A cites Examine's identity, while the operator's identity correction for A stands
- **WHEN** Examine publishes A's identity again and the operator's identity stays in force at the same revision
- **THEN** P is no longer current, and the session receives one item naming A's identity at the same revision and P as an output to keep or revise

#### Scenario: One hold until the session is told to decide

- **GIVEN** a running Research session holding lot A, whose identity a reading correction has just staled, sending the session a hold
- **WHEN** the lead publishes A's identity with a different MPN before Match settles
- **THEN** the session gets no second hold, and gets one decision item once Match settles

#### Scenario: A correction while a settlement is in flight

- **GIVEN** a Research session holding lot A, whose identity Examine replaced with the same content, at the same revision, and whose search Match has not yet settled
- **WHEN** the operator corrects a reading A's identity cites, and then Match settles the search
- **THEN** the session gets a hold, the settlement's item does not end it, and the session stays held until the lead publishes A's identity again and Match settles that

#### Scenario: A correction while a new revision's search is in flight

- **GIVEN** a Research session holding lot A, which got a hold when Examine published A's identity with a different MPN, before Match settled its search
- **WHEN** the operator corrects a reading A's identity cites, and then Match settles the search
- **THEN** the session gets no second hold, A still waits after the settlement because its identity is not current, and when the lead publishes A's identity again with other content the session gets a new hold, answered by that identity's `match` item; republished with the same content, it gets no new hold and is told to go on once Match settles

#### Scenario: Same content after a hold, nothing to decide

- **GIVEN** a running Research session holding lot A, with no output on A yet, held after a reading correction staled A's identity
- **WHEN** the lead publishes A's identity with the same content
- **THEN** the session gets one item saying A can be worked on again with nothing to decide, and a later correction of A sends it a new hold

#### Scenario: The session's own amendment

- **GIVEN** a Research session and an Images session both holding lot A
- **WHEN** the Research session amends A's identity and the app merges it
- **THEN** the Images session gets a hold for A and the Research session does not, since it already waits on its own amendment

#### Scenario: The hold alone does not wake a session

- **GIVEN** a finished Images session holding only lot A
- **WHEN** lot A's identity goes stale
- **THEN** the session is not resumed until A can run again, and is then resumed with the hold, the stale notice and the decision notice in order

### Requirement: A session can keep an earlier output

A `/7` Research or Images session SHALL be able to keep an earlier `research/1` or `images/1` of its lot's lineage that is no longer current, under the lot's current identity, as it was or with a patch of the fields it changes, restating `relies_on` where a cited source changed. A kept output SHALL pass every check publishing does. An empty patch SHALL be a plain keep.

#### Scenario: Keep after a moved region

- **GIVEN** an Images session told that lot A's region moved and its crop output C, citing that observation at revision 3, is no longer current, and A's new identity has settled
- **WHEN** the session keeps C with no patch and `relies_on` citing the observation at revision 4
- **THEN** a new output equal to C apart from its reliance is stored, pinned to A's current outcome and identity revision, and named as kept from C

#### Scenario: A cited observation changed

- **GIVEN** a Research output P citing observation O at revision 3, which the operator's correction moved to revision 4
- **WHEN** the session keeps P without restating `relies_on`
- **THEN** it is refused as stale naming O, and keeping P with `relies_on` citing O at revision 4 is accepted

#### Scenario: Keeping while the lot waits

- **GIVEN** lot A's identity is stale and Match has not settled a new one
- **WHEN** the session keeps P
- **THEN** it is refused as stale, and nothing is stored

#### Scenario: Keeping a current output

- **GIVEN** output P, or a plain kept copy of P, is the lot's newest current output of its kind
- **WHEN** the session keeps P with no patch
- **THEN** the current one is returned and nothing is stored

#### Scenario: Keeping an output again after a patched copy

- **GIVEN** the session kept P with a patch, so the patched copy is the lot's newest current output of its kind
- **WHEN** the session keeps P with no patch
- **THEN** a new copy of P is stored and is the newest

#### Scenario: The lot stays reviewed

- **GIVEN** a lot marked reviewed whose Research output gave an accepted description, which went stale with a reading correction
- **WHEN** the session keeps that output with no patch
- **THEN** the lot stays reviewed

### Requirement: A partial redo is a patched keep

A session that finds part of an earlier output wrong SHALL be able to keep it with a patch that sets or removes only those fields. The app SHALL apply the patch to the earlier output, validate the whole result against its kind, and refuse it as a publish of that value would be refused. A value equal to the earlier output's SHALL count as unchanged for the lot's review.

#### Scenario: One value patched

- **GIVEN** a reviewed lot whose Research output gives an accepted description and an accepted Part name, and whose identity was replaced at the same revision after a reading correction, leaving its MPN and manufacturer as they were
- **WHEN** the session keeps the output with a patch setting a new name
- **THEN** the new output has the earlier description and the new name, it is current, and the lot's review is voided by the changed name alone

#### Scenario: A patch that breaks the output

- **GIVEN** a Research output whose description has one source
- **WHEN** the session keeps it with a patch removing that source
- **THEN** it is refused naming the description's sources, and nothing is stored

#### Scenario: A patch path that does not exist

- **GIVEN** an Images output with two images
- **WHEN** the session keeps it with a patch setting a field of the fourth image
- **THEN** it is refused naming that operation, and nothing is stored

#### Scenario: A patch of a field it may not change

- **WHEN** the session keeps an output with a patch setting `subject_id` or `relies_on`
- **THEN** it is refused naming that operation, and nothing is stored

### Requirement: A session closes its own questions after an identity change

An identity change SHALL close no question. A `/7` session SHALL be able to close an open question its current attempt asked, giving the reason: answered by the change, invalid, or redundant. The decision notice SHALL list the session's open questions on the lot. An open question SHALL keep blocking approval, if it does, until it is answered or closed, and Review SHALL mark one asked under an earlier identity revision. Flags SHALL stay.

#### Scenario: A blocking question about the old MPN

- **GIVEN** a Research session's open question about lot A, asked under identity revision 3 and marked as blocking approval, and another about its quantity
- **WHEN** the operator corrects A's MPN and Match settles revision 4
- **THEN** both questions stay open, the blocking one still blocks approval, Review marks both as asked before the lot's identity changed, and the decision notice lists both

#### Scenario: The session closes the answered question

- **GIVEN** that decision notice
- **WHEN** the session closes the blocking question as answered by the change
- **THEN** it no longer blocks approval, Review shows it closed with the reason, and the quantity question stays open

#### Scenario: The operator answers first

- **GIVEN** the same open quantity question after the identity change
- **WHEN** the operator answers it with a count, and the session then tries to close it
- **THEN** the count is written to the lot, the session's answer item names revision 3 as the one asked under and 4 as the lot's now, and the close is refused naming the question as answered

#### Scenario: The session closes first

- **GIVEN** the same open quantity question
- **WHEN** the session closes it as redundant, and the operator then submits an answer to it
- **THEN** the answer is refused as a stale question, and nothing is written to the lot

#### Scenario: Another session's question

- **WHEN** a session closes a question that another session asked
- **THEN** it is refused, and the question stays open

### Requirement: Sessions work under an identity revision

A `/7` Research or Images session SHALL work under the identity revision it was sealed with until it acknowledges a `match` item carrying a later one, and also under a revision that its own merged amendment made. It SHALL NOT publish or keep an output for a lot, ask about it or flag it unless the lot's identity is current at a revision it works under.

#### Scenario: Changed between a read and a publish

- **GIVEN** a Research session that read lot A at identity revision 3
- **WHEN** the operator corrects A's identity, and the session then publishes for A
- **THEN** the output is refused as stale, and nothing is stored

#### Scenario: A question while the lot is held

- **GIVEN** a Research session working under lot A's revision 3, after Match settled A at revision 4 and before the session reads its `match` item
- **WHEN** the session asks the operator about lot A
- **THEN** it is refused, telling the session to wait for A's new identity and acknowledge it first, and no question is stored; after `read_inbox` the same question is accepted under revision 4

#### Scenario: Acknowledged, then published

- **GIVEN** the same session, after Match settled A at revision 4 and its `match` item is pending
- **WHEN** the session reads its inbox, acknowledging the item, and publishes for A citing A's current identity
- **THEN** the output is accepted and pinned to revision 4

### Requirement: Lots leave a group only for these causes

A `/7` lot SHALL leave its Research or Images group only when Match skips its stage, its Capture binding cannot continue, it is cancelled, retired or regrouped, its session fails, or Start fresh (the operator starting the stage again for that lot) moves it. An identity change SHALL NOT release it. A failed session's incomplete lots SHALL be requeued one by one, each once in a row, and Start fresh on a lot SHALL move it to a new session.

#### Scenario: Amendment holds one Images lot

- **GIVEN** a running Images session serving lots A and B
- **WHEN** lot A's Research session amends A's identity and the new search finds a candidate
- **THEN** A stays in the Images group and waits with the session told, B keeps running, and A resumes in the same session once Match allows it.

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

## MODIFIED Requirements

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
- **THEN** Match queues its stages under the new identity as for any finished lot that no session still holds, once, and the session that starts reads every notice waiting for the lot.

### Requirement: A session can ask a question that blocks approval

A `/7` session SHALL be able to mark a question about a live lot it works on as blocking approval: a lot session its own lots, the Examine lead any live lot of its batch. While such a question is open, the lot SHALL NOT be approved. It SHALL stop blocking once answered, or once it closes unanswered because it was replaced, the asking session closed it, or the session's work on the lot ended.

#### Scenario: A blocking question

- **GIVEN** Research told that lot A's packaging changed to a reel
- **WHEN** it asks whether the reel's SKU should replace the cut-tape one, marked as blocking approval
- **THEN** Review shows the question with lot A's approval blocked until the operator answers

#### Scenario: The lead blocks a lot

- **GIVEN** the lead told that the operator set lot A's quantity to 480
- **WHEN** it asks whether lot B, split from the same reel, should change too, marked as blocking approval of lot B
- **THEN** lot B's approval is blocked until the operator answers

#### Scenario: A question without the mark

- **GIVEN** the same session
- **WHEN** it asks a question without marking it
- **THEN** the question does not block approval, as before

#### Scenario: The session closes its blocking question

- **GIVEN** Research's blocking question about lot A's SKU
- **WHEN** lot A's identity changes and Research closes the question as invalid
- **THEN** lot A's approval is no longer blocked by it

## REMOVED Requirements

### Requirement: Lots leave a group individually

**Reason**: It released a lot whose identity changed after the claim. An identity change now keeps the lot in its group and tells the session.

**Migration**: "Lots leave a group only for these causes" replaces it, keeping its failure and Start fresh scenarios unchanged; "A lot stays in its sessions when its identity changes" and "The session is told what went stale and why" give the identity case.
