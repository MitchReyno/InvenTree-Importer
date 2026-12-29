# Capability delta

## ADDED Requirements

### Requirement: Sessions that may propose the next identity are told of a dropped amendment

When a stale amendment no longer counts towards a lot's identity, the lot's Research session and the batch's Examine lead SHALL each be told once, naming the amendment, the fields it gave and why it went stale. The item SHALL NOT wake the lead by itself; the lead gets it in its next turn.

#### Scenario: The operator answers a question an amendment relied on

- **GIVEN** a lot whose Research amendment gave the MPN 1N4148W-7-F, and an idle Examine lead
- **WHEN** an answer from the operator makes the amendment stale
- **THEN** Research is woken and told that the MPN was dropped and why, and its brief gives 1N4148W-7-F as context only
- **AND** the lead stays idle, and is told the same in its next turn.

### Requirement: Briefs list dropped amendments as context only

While the lot keeps the identity the amendment was merged into, the briefs of its Research and of the Examine lead SHALL list the amendment with what it said, marked as context only, including for a Research session that starts after the drop. A proposal citing it SHALL be refused.

#### Scenario: Citing a dropped amendment

- **GIVEN** a Research session whose brief lists a dropped amendment
- **WHEN** it publishes a new amendment that cites the dropped one
- **THEN** the new one is refused as stale.

### Requirement: What a dropped amendment said is given only while its evidence is there

When evidence that a dropped amendment, or an output it relies on, rests on has been deleted, before or after the drop, the brief SHALL name its fields and why it went stale without what it said. The same SHALL apply when the server can't fully check whether such evidence was deleted. Either way the brief SHALL say that what it said was left out, and which of the two is the reason.

#### Scenario: Evidence deleted

- **GIVEN** a lot whose Research amendment gave the MPN 1N4148W-7-F and its manufacturer from a photo
- **WHEN** the operator deletes the photo
- **THEN** both are told that the MPN and manufacturer were dropped because their evidence was deleted, and neither the item nor the brief's dropped amendment gives 1N4148W-7-F.
