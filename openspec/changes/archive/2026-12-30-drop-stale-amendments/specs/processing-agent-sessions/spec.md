# Capability delta

## ADDED Requirements

### Requirement: Sessions that may propose the next identity are told of a dropped amendment

When a stale amendment no longer counts towards a lot's identity, the lot's Research session and the batch's Examine lead SHALL each be told once, naming the amendment, the fields it gave and why it went stale. The item SHALL NOT wake the lead by itself; the lead gets it in its next turn. When the identity the amendment was merged into is itself replaced before Match has dropped it, by a new one from Examine or a correction by the operator, no drop is told.

#### Scenario: The operator answers a question an amendment relied on

- **GIVEN** a lot whose Research amendment gave the MPN 1N4148W-7-F, and an idle Examine lead
- **WHEN** the operator answers a question that the amendment relied on and Examine's work didn't, which makes the amendment stale
- **THEN** Research is woken and told that the MPN was dropped and why, and its brief gives 1N4148W-7-F as context only
- **AND** the lead stays idle, and is told the same in its next turn.

### Requirement: Briefs list dropped amendments as context only

The briefs of the lot's Research and of the Examine lead SHALL list a dropped amendment with what it said, marked as context only, including for a Research session that starts after the drop, and after the identity it was merged into is replaced. A proposal citing it SHALL be refused.

#### Scenario: Citing a dropped amendment

- **GIVEN** a Research session whose brief lists a dropped amendment
- **WHEN** it publishes a new amendment that cites the dropped one
- **THEN** the new one is refused as stale.

#### Scenario: The lot has no Research session at the drop

- **GIVEN** a lot whose Research finished and whose session is over, and whose amendment gave the MPN 1N4148W-7-F
- **WHEN** the amendment is dropped, and Match later starts the lot's Research again, for the same identity or a new one
- **THEN** no session is started for the drop alone
- **AND** the new session's brief lists the amendment with 1N4148W-7-F and why it went stale, and its inbox still has the unread notice, before it can publish.

### Requirement: What a dropped amendment said is given only while its evidence is there

When evidence that a dropped amendment, or an output it relies on, rests on has been deleted, before or after the drop, the brief SHALL name its fields and why it went stale without what it said. The same SHALL apply when the server can't fully check whether such evidence was deleted. Either way the brief SHALL say that what it said was left out, and which of the two is the reason.

#### Scenario: Evidence deleted

- **GIVEN** a lot whose Research amendment gave the MPN 1N4148W-7-F and its manufacturer from a photo
- **WHEN** the operator deletes the photo
- **THEN** both are told that the MPN and manufacturer were dropped because their evidence was deleted, and neither the item nor the brief's dropped amendment gives 1N4148W-7-F.

## MODIFIED Requirements

### Requirement: Override and value notices wait for a quiet period before waking a session

An idle session SHALL be woken by `override` and `value` notices, which include every part of them and the stale outputs they name, only once the newest of them on any lot it holds was written a minute ago, or the oldest five minutes ago. A turn ending with only such notices pending SHALL NOT queue the session sooner. Any other pending item SHALL wake it as before and deliver them with it, except an item the lead gets as context only, such as a dropped amendment, which SHALL wait for its next turn. A running session SHALL receive them during its turn, and its tool results SHALL count them as pending.

#### Scenario: Several edits in Review

- **GIVEN** a finished lead
- **WHEN** the operator overrides three lots' quantities over 40 seconds
- **THEN** the lead is resumed once, a minute after the third edit, and receives the three notices in that turn

#### Scenario: Edits to several lots of one session

- **GIVEN** a finished session holding lots A and B, with a notice on lot A a minute old
- **WHEN** a notice on lot B is 20 seconds old
- **THEN** the session is not resumed until lot B's is a minute old, or lot A's five

#### Scenario: Edits without a pause

- **GIVEN** a finished lead
- **WHEN** the operator overrides a lot's quantity every 30 seconds
- **THEN** the lead is resumed five minutes after the first notice, with every notice pending then

#### Scenario: A chat wakes at once

- **GIVEN** a finished lead with an `override` notice pending for 10 seconds
- **WHEN** the operator sends it a chat message
- **THEN** the lead is resumed at once and receives both

#### Scenario: A value notice naming stale outputs

- **GIVEN** a finished Research session with an output naming lot A's packaging
- **WHEN** the operator changes lot A's packaging
- **THEN** the session's `value` notice, which names the stale output, does not wake it until a minute later

#### Scenario: Processing shows a session waiting for notices to settle

- **GIVEN** a finished lead whose only pending item is an `override` notice 20 seconds old
- **WHEN** the operator opens Processing
- **THEN** the lead shows as waiting for notices to settle, not as owing nothing

#### Scenario: A running session

- **GIVEN** a lead in the middle of a turn
- **WHEN** the operator overrides a lot's quantity
- **THEN** the lead receives the `override` notice during that turn

#### Scenario: A notice after the turn's last tool call

- **GIVEN** a lead whose turn has made its last tool call
- **WHEN** the operator overrides a lot's quantity, and the turn then ends
- **THEN** the lead is not queued at once, and is resumed a minute after the notice
