# Capability delta

## MODIFIED Requirements

### Requirement: Sessions that may propose the next identity are told of a dropped amendment

When a stale amendment no longer counts towards a lot's identity, or no longer asks the lot's question, the lot's Research session and the batch's Examine lead SHALL each be told once, naming the amendment, the fields it gave and why it went stale. The item SHALL NOT wake the lead by itself; the lead gets it in its next turn. When the identity the amendment was merged into is itself replaced before Match has dropped it, by a new one from Examine or a correction by the operator, no drop is told.

#### Scenario: The operator answers a question an amendment relied on

- **GIVEN** a lot whose Research amendment gave the MPN 1N4148W-7-F, and an idle Examine lead
- **WHEN** the operator answers a question that the amendment relied on and Examine's work didn't, which makes the amendment stale
- **THEN** Research is woken and told that the MPN was dropped and why, and its brief gives 1N4148W-7-F as context only
- **AND** the lead stays idle, and is told the same in its next turn.

#### Scenario: The amendment had only opened a question

- **GIVEN** an open question because Research's amendment contradicts the lot's identity
- **WHEN** that amendment goes stale and Match replaces the question
- **THEN** Research and the lead are told as for one that was merged, and their briefs give what it said.
