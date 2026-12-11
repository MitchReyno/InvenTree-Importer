## MODIFIED Requirements

### Requirement: Provenance on demand

Screens SHALL use bench language and InvenTree nouns. These internal values SHALL appear only when debug mode is on, in a marked debug block or the screen's Debug panel, and never inline in normal content: IDs, digests, revisions, versions, actor identities and raw state codes. The one exception is an agent session's raw output, opened on purpose through its Raw output button, for a failed attempt, including an earlier one of a session that has run again, or for any session's current attempt while debug mode is on, and shown in a dialog marked as raw output; it is never shown inline. InvenTree record numbers and links are operator-facing and are not internal values. Uncertainty SHALL be described in words ("Likely — check", "Sources disagree"), never as a percentage.

#### Scenario: No internal identifiers inline

- **GIVEN** a Capture evidence tile and a Review lot with debug mode off
- **WHEN** they render normally, and when the evidence viewer is opened
- **THEN** no evidence ID, original digest, revision number or actor UUID is shown

#### Scenario: Identifiers in debug mode

- **GIVEN** the same tile and lot with debug mode on
- **WHEN** they render
- **THEN** the evidence ID, digest, revision and actor appear in marked debug blocks, set apart from the operator content

#### Scenario: Raw output opened from a failed session

- **GIVEN** a failed agent session and debug mode off
- **WHEN** the operator activates its Raw output button
- **THEN** the output opens in a dialog titled and marked as raw output, and the rest of the screen still shows no internal identifiers
