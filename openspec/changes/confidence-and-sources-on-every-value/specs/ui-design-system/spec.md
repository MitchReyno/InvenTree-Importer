## MODIFIED Requirements

### Requirement: Short source chips with details on demand

An agent's value SHALL show one chip in two halves: its confidence (High, Medium or Low, each with a level mark that differs in shape) and its sources (a sources icon and their number, `!` No sources, or `×` and the number of values in conflict, as in "2 values conflict"), then an info indicator. A warning SHALL mark only the sources half. Where space is tight the sources half SHALL shorten to an icon and the number, with the warning glyph in the icon's place; for a conflict the number SHALL be the count of different values in conflict, the shown one included, and a value two steps both gave SHALL count once. Any other value's chip SHALL stay as it is: the source and an info indicator, plus a leading glyph when the certainty needs attention (`?` for an Estimate, `×` for Sources conflict, `✎` for the operator's edit). A chip SHALL be a button whose accessible name and tooltip give, for an agent's value, the confidence level and the state of the sources, including how many values conflict when they do, and for any other value its source and certainty. Activating it SHALL open a popover with the field and value, the confidence level (the certainty, for any other value), one sentence on why, each source with its kind and its crop where it has one, where else the value appears, and Open evidence and Edit value actions.

#### Scenario: Read why a value is trusted

- **GIVEN** a Resistance value read from a packet label and the packing slip, given with High confidence
- **WHEN** the operator activates its chip, which reads "High" and "2 sources"
- **THEN** the popover says High confidence with the reason, lists both sources by kind, shows the label crop, and offers Open evidence

#### Scenario: Attention survives without colour

- **GIVEN** an agent's value whose sources conflict
- **WHEN** it renders in either theme
- **THEN** the sources half of its full chip shows `×` and how many values conflict, such as "2 values conflict", so the warning doesn't rely on colour

#### Scenario: No sources

- **GIVEN** an agent's value with no sources
- **WHEN** it renders in either theme
- **THEN** the sources half of its full chip shows `!` and "No sources", and its accessible name says the value has no sources

#### Scenario: A compact chip in a table

- **GIVEN** the parameter table, with a High value that has two sources, a Medium value with none, and a Medium value that two steps give differently
- **WHEN** the table renders
- **THEN** the first chip reads "High" with the sources icon and 2, the second reads "Medium" with `!` and 0, the third reads "Medium" with `×` and 2, and each tooltip gives the words in full

### Requirement: Provenance on demand

Screens SHALL use bench language and InvenTree nouns. These internal values SHALL appear only when debug mode is on, in a marked debug block or the screen's Debug panel, and never inline in normal content: IDs, digests, revisions, versions, actor identities and raw state codes. The one exception is an agent session's raw output, opened on purpose through its Raw output button, for a failed attempt, including an earlier one of a session that has run again, or for any session's current attempt while debug mode is on, and shown in a dialog marked as raw output; it is never shown inline. InvenTree record numbers and links are operator-facing and are not internal values. Uncertainty SHALL be described in words ("Medium confidence", "2 values conflict", "No sources"), never as a percentage.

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
