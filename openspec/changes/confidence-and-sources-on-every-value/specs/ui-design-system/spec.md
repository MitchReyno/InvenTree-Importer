## MODIFIED Requirements

### Requirement: Short source chips with details on demand

A source chip SHALL show the source and an info indicator, plus a leading glyph when the value needs attention: `?` for Medium or Low confidence or an Estimate, `×` for Sources disagree, `!` for No sources, `✎` for the operator's edit. For an agent's value it SHALL also show the confidence level and the number of sources. It SHALL be a button whose accessible name gives the source, the confidence level and the state of the sources. Activating it SHALL open a popover with the field and value, the confidence level, one sentence on why, each source with its kind and its crop where it has one, where else the value appears, and Open evidence and Edit value actions. The full "source · confidence · sources" text SHALL be available as its tooltip.

#### Scenario: Read why a value is trusted

- **GIVEN** a Resistance value read from a packet label and the packing slip
- **WHEN** the operator activates its "Packet label" chip
- **THEN** the popover says "Label and slip agree", explains both sources, shows the label crop, and offers Open evidence

#### Scenario: Attention survives without colour

- **GIVEN** a value whose sources disagree
- **WHEN** it renders in either theme
- **THEN** its chip shows `×` before the source, so the warning doesn't rely on colour

#### Scenario: No sources

- **GIVEN** an agent's value with no sources
- **WHEN** it renders in either theme
- **THEN** its chip shows `!` before the source, and its accessible name says the value has no sources

### Requirement: Provenance on demand

Screens SHALL use bench language and InvenTree nouns. These internal values SHALL appear only when debug mode is on, in a marked debug block or the screen's Debug panel, and never inline in normal content: IDs, digests, revisions, versions, actor identities and raw state codes. The one exception is an agent session's raw output, opened on purpose through its Raw output button, for a failed attempt, including an earlier one of a session that has run again, or for any session's current attempt while debug mode is on, and shown in a dialog marked as raw output; it is never shown inline. InvenTree record numbers and links are operator-facing and are not internal values. Uncertainty SHALL be described in words ("Medium confidence", "Sources disagree", "No sources"), never as a percentage.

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
