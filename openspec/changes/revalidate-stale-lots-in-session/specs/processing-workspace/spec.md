## ADDED Requirements

### Requirement: A kept output names its source

Session history and the Review record of a lot SHALL show a kept output as kept, naming the earlier output it was kept from, the identity revision it was kept under, and the fields its patch changed.

#### Scenario: A kept description in session history

- **GIVEN** a Research session that kept its output P as output K after lot A's reading was corrected
- **WHEN** the operator opens the session's history
- **THEN** K is shown as kept from P under lot A's current identity revision, and P as no longer current

#### Scenario: A patched output

- **GIVEN** a Research session that kept output P as K with a patch setting the Part name
- **WHEN** the operator opens the lot's Review record
- **THEN** K's source line names P and the name as the field changed

### Requirement: Questions asked before an identity change are marked

Review SHALL mark an open session question asked under an earlier identity revision than its lot's as asked before the lot's identity changed, and SHALL show a question a session closed with the reason it gave.

#### Scenario: An open question after the MPN changed

- **GIVEN** an open blocking question about lot A asked under identity revision 3
- **WHEN** A's identity moves to revision 4
- **THEN** Review shows the question as asked before the lot's identity changed, still blocking approval and still answerable

#### Scenario: A closed question

- **WHEN** the session closes that question as invalid with a note
- **THEN** Review shows it closed by the session as invalid, with the note, and no longer blocking
