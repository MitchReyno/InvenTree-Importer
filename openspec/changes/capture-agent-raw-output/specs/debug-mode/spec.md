## MODIFIED Requirements

### Requirement: Developer details hidden when debug mode is off

With debug mode off, the app SHALL NOT render internal identifiers, hashes, revisions, raw state codes or the page-footer local setup diagnostics. Operator-facing content SHALL stay: summaries, categories, recovery actions, and InvenTree record numbers and links. The one exception is a failed agent session's raw output, which SHALL be shown only when the operator opens it through its Raw output button. The design assessment lists the affected screens.

#### Scenario: Changes and Capture details with debug mode off

- **GIVEN** debug mode off
- **WHEN** Ready to add, an Added round, a Part's attachments, an evidence note and a failed batch save are shown
- **THEN** no approval hash, run or approval ID, attachment version ID, byte count, record ID, actor ID or revision JSON appears, and InvenTree stock and Part numbers with their links still do

#### Scenario: Failed session with debug mode off

- **GIVEN** a failed Research session and debug mode off
- **WHEN** Processing shows it
- **THEN** the category, summary, recovery action and a Raw output button are visible, and no error code, correlation ID, attempt ID or provider session appears or can be revealed except inside the raw output the operator opens

#### Scenario: Same session with debug mode on

- **GIVEN** the same session and debug mode on
- **WHEN** Processing shows it and the operator activates Show details
- **THEN** a block marked "Debug" lists the code, correlation ID, attempt and turn, model and CLI version and provider session, with the same sanitization as today; before Show details, no details request is sent

#### Scenario: Footer diagnostics

- **GIVEN** debug mode off
- **WHEN** any page renders
- **THEN** no "Local setup and diagnostics" disclosure appears under the content
