## MODIFIED Requirements

### Requirement: Developer details hidden when debug mode is off

With debug mode off, the app SHALL NOT render internal identifiers, hashes, revisions, raw state codes or the page-footer local setup diagnostics. Operator-facing content SHALL stay: summaries, categories, recovery actions, and InvenTree record numbers and links. The one exception is a failed agent attempt's raw output, which SHALL be shown only when the operator opens it through its Raw output button, including an earlier failed attempt of a session that has since run again. The design assessment lists the affected screens.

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

### Requirement: Developer details marked when debug mode is on

With debug mode on, each detail hidden while it is off SHALL render where it belongs, as a block visibly marked "Debug" and set apart from operator content, with today's sanitization. Raw agent output is the exception: it SHALL be shown only in its own dialog marked as raw output, opened through the Raw output button.

#### Scenario: Round details with debug mode on

- **GIVEN** debug mode on
- **WHEN** an Added round is shown
- **THEN** its run and approval IDs, state, effect certainty and revision appear in a block marked "Debug" below the round's operator summary

#### Scenario: Raw output of a finished session with debug mode on

- **GIVEN** debug mode on and a finished session whose output contains an internal ID found nowhere else on the page
- **WHEN** the operator opens Raw output on its session page
- **THEN** that ID appears only in the dialog marked as raw output, and the page's normal content and existing Debug block are unchanged
