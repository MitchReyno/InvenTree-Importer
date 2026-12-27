## ADDED Requirements

### Requirement: Supported InvenTree versions

A capability that writes to a designated server SHALL name the InvenTree versions it supports: an API version, a release series and the oldest patch of that series. A server is supported only when its API root reports that API version and a release of that series at that patch or later. A missing, malformed, development or pre-release version MUST count as unsupported.

#### Scenario: Later patch of the tested series

- **GIVEN** a capability that supports API 570 and InvenTree 1.7.8 or later in 1.7
- **WHEN** the server reports API 570 and 1.7.12
- **THEN** it is supported.

#### Scenario: Same API version, older patch

- **GIVEN** the same capability
- **WHEN** the server reports API 570 and 1.7.3
- **THEN** it is unsupported, although the API version is the same.

#### Scenario: Development build

- **GIVEN** the same capability
- **WHEN** the server reports `1.8.0 dev`, or no version text
- **THEN** it is unsupported.

### Requirement: Stock item notes are created and read back only

The transport SHALL accept one read of a note by its ID, bounded like the other record reads, and one send that creates a note on one stock item. The send SHALL need a capability that admits it: `owned-fake-effects/5` or `inventree-effects/2`. No other note request SHALL be accepted, including one that changes or deletes a note.

#### Scenario: Note create under the fourth version

- **GIVEN** a designated profile with `inventree-effects/1`
- **WHEN** a note create is attempted
- **THEN** it is refused before transport.

#### Scenario: Note change

- **GIVEN** any profile
- **WHEN** a change to an existing note is attempted
- **THEN** it is refused before transport.

## MODIFIED Requirements

### Requirement: Designating a writable InvenTree

An operator command SHALL designate an InvenTree server as writable for one target, making only the server identity reads. It SHALL refuse unless:

- the server reports a supported version, as "Supported InvenTree versions" defines;
- the writer token authenticates as a user other than the read token's;
- that user's roles grant add and change on parts, stock, stock locations and purchase orders, and view on Part categories. In InvenTree the part role covers parameters and the purchase order role covers companies.

An external origin SHALL also require the operator to retype it. A designation refused by any of these checks MUST create nothing. If it stops after recording the deployment, that deployment can't write until its activation is in place, and repeating the same designation finishes one that has none.

#### Scenario: Token missing a permission

- **GIVEN** a writer token whose roles lack add on stock
- **WHEN** designation runs
- **THEN** it refuses with `designation_permission_missing` naming the missing role, and no deployment, gate or activation exists afterwards.

#### Scenario: Activation can't be published

- **GIVEN** a designation that passed every check, and a gate directory that can't be written when the activation is published
- **WHEN** designation runs
- **THEN** it refuses with `designation_gate_refused`, the recorded deployment has no activation and so can't write, and repeating the same designation once the directory is writable completes it.

#### Scenario: Unsupported server version

- **GIVEN** a server whose API root reports InvenTree 1.5.0, or a 1.7 patch older than the oldest supported one
- **WHEN** designation runs
- **THEN** it refuses with `designation_version_unsupported` and sends no other request.

#### Scenario: External origin not confirmed

- **GIVEN** an external HTTPS origin
- **WHEN** the operator's retyped origin differs from it in any character
- **THEN** designation refuses with `designation_not_confirmed` before any request.

#### Scenario: Same token as reads

- **GIVEN** a writer token that authenticates as the same user as the web API's read token
- **WHEN** designation runs
- **THEN** it refuses with `designation_writer_not_separate`.

### Requirement: Runner write credential

A designated server's writer token SHALL be used only by the designation command and by the apply runner, through its private configuration, and SHALL never be saved in the app database, retained state, logs, readiness, connection status or Settings. Before it claims a dispatch, the runner SHALL send nothing but its server version and identity checks while the server's version isn't supported, or its token's user differs from the designated writer, or either can't be read. It SHALL start the dispatch by itself once both pass.

#### Scenario: Writer token replaced by another user's

- **GIVEN** a designated deployment bound to user `intake-writer`, and a runner configured with a token for `admin`
- **WHEN** a run starts
- **THEN** the runner sends nothing but its version and identity checks, the run stays queued and shows that the runner's token didn't identify as `intake-writer`, and once the runner restarts holding `intake-writer`'s token again the run starts by itself and is applied once.

#### Scenario: Writer identity unconfirmed

- **GIVEN** a designated deployment whose server does not answer the runner's `GET /api/user/me/`, refuses its token with 401, or answers with a reply that names no user
- **WHEN** a run starts
- **THEN** the runner sends nothing but its version and identity checks, and the run stays queued, showing that the runner couldn't confirm whose token it holds, with the server not answering, a refused token or an unreadable reply as possible causes
- **AND** once the check confirms the designated writer (after a runner restart, if the token was replaced) the run starts by itself and is applied once.

#### Scenario: Cancelled while waiting for the writer

- **GIVEN** a started run that is waiting because the writer check fails
- **WHEN** the operator cancels it
- **THEN** the round shows it is stopping, not waiting for the writer, and the runner settles it with none of the run's requests sent and its source released, even while another run's dispatch is waiting
- **AND** a later passing check does not start it.

#### Scenario: Check cancelled while waiting for the writer

- **GIVEN** a run that needs checking, whose chosen check is queued and waiting because the writer check fails, which the round shows as a request queued and waiting for the writer check
- **WHEN** the operator cancels it, which the round offers only while the request is queued
- **THEN** the round shows it is stopping and still warns that its results are unknown, and the runner settles the check with none of the run's requests sent
- **AND** the run then needs checking again and offers the check again, which runs once chosen.

#### Scenario: A request under way on a run that needs checking

- **GIVEN** a run that needs checking whose dispatch the runner is running: a check, a barcode resend or settle, or an ordinary apply whose create reply is outstanding
- **WHEN** the round is shown
- **THEN** it says the runner is working on the round, and the strip says it is working in InvenTree, without calling it a check
- **AND** it offers no cancellation.

#### Scenario: Token never exposed

- **GIVEN** a designated deployment
- **WHEN** readiness, connection status and Settings › InvenTree are read
- **THEN** none contains the writer token, and Settings shows only the writer user's name.

#### Scenario: Server upgraded to an unsupported version

- **GIVEN** a designated deployment, and a server that has since been upgraded to a version Bench Intake doesn't support
- **WHEN** a run starts
- **THEN** the runner sends nothing but its checks, and the run stays queued and shows that the server's version isn't supported, naming the versions that are
- **AND** once the server reports a supported version, the run starts by itself and is applied once.

#### Scenario: Server version unreadable

- **GIVEN** a designated deployment whose server answers the version read with no version, or doesn't answer it
- **WHEN** a run starts
- **THEN** the run stays queued and shows that the runner couldn't confirm the server's version.
