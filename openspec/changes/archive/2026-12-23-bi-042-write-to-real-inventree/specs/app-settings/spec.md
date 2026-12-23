## MODIFIED Requirements

### Requirement: InvenTree and appearance sections

**Settings › InvenTree** SHALL:

- show the existing server label, connection state, last check time and an Open InvenTree link, without showing credentials;
- show the API token's status from a fresh check (Accepted or Refused, otherwise Unavailable) and its check time, with a working Check now;
- show whether reads use the environment token or a token saved here, and offer Replace token: a write-only field whose value is checked against InvenTree before it is saved, plus "Use the environment token" when a saved token exists. Approvals keep the runner's own credential, and the row says so;
- once the connection is read, show where approvals write (the owned test inventory, the local development InvenTree, the designated server, or nowhere) and, for a designated target, the writer user's name from designation, never its token, with no control to change either;
- show the import reference format read-only, with an example, and no edit control.

**Settings › Batch defaults** SHALL edit, with one explicit Save and a revision check:

- **Default location:** an existing InvenTree location;
- **Default supplier:** an existing InvenTree company, or none.

Each batch created after a save SHALL start with them.

**Settings › Appearance** SHALL hold the System, Light and Dark theme choice that the retired masthead menu held, with the same stored preference. It SHALL also hold a Masthead choice of In the bar, Behind the whole window and Fading down, remembered on the device, defaulting to In the bar and applied immediately. The masthead and theme choices SHALL be independent: either can be changed without changing the other.

#### Scenario: Theme moves without loss

- **GIVEN** the operator had chosen Dark in the old masthead menu
- **WHEN** they open Settings › Appearance after this change
- **THEN** Dark is selected, and changing it updates the theme immediately

#### Scenario: Masthead choice is remembered

- **GIVEN** Settings › Appearance with In the bar selected
- **WHEN** the operator chooses Fading down and reloads the app
- **THEN** the masthead changes as soon as they choose, and after the reload Fading down is still selected and shown

#### Scenario: Masthead and theme stay independent

- **GIVEN** the theme choice Light and the masthead choice In the bar
- **WHEN** the operator chooses Behind the whole window and then the theme Dark
- **THEN** the app shows the whole-window masthead in the dark theme, and both choices are still selected after a reload

#### Scenario: Storage unavailable

- **GIVEN** browser storage that is missing or throws
- **WHEN** the app starts and the operator changes the masthead choice
- **THEN** the app starts with In the bar, the new choice applies for the session, and no error is shown

#### Scenario: Check now with a refused token

- **GIVEN** the server's InvenTree token is no longer accepted by the target
- **WHEN** the operator presses Check now
- **THEN** the row reads Refused with the check time and offers Replace token, and no credential is shown

#### Scenario: Replace the token

- **GIVEN** a working read token from the server's environment
- **WHEN** the operator pastes a new token into Replace token and chooses Check and save
- **THEN** the server checks it against InvenTree, saves it only when it is accepted, and switches reads to it; the field clears, the row reads "Using the token saved here" with the date, and the token is never shown or returned

#### Scenario: Replacement refused

- **GIVEN** a pasted token that InvenTree refuses, or InvenTree unreachable during the check
- **WHEN** Check and save runs
- **THEN** nothing is saved, the current token stays in use, and the row says why

#### Scenario: Go back to the environment token

- **GIVEN** a saved replacement token
- **WHEN** the operator chooses "Use the environment token" and confirms
- **THEN** the saved token is deleted, reads use the environment token again, and the row says so

#### Scenario: Check now while a check is running

- **GIVEN** a check is in flight
- **WHEN** Check now is pressed again
- **THEN** no second check starts, and the row shows the one result when it arrives

#### Scenario: Default location no longer exists

- **GIVEN** a saved default location that was deleted in InvenTree
- **WHEN** Settings › Batch defaults opens, or a batch is created
- **THEN** the row says the location wasn't found, and the new batch starts with no default location rather than a broken one

#### Scenario: Stale batch defaults

- **GIVEN** batch defaults were changed in another tab
- **WHEN** this tab saves
- **THEN** the save is refused as a conflict, the edit stays, and Reload is offered

#### Scenario: Where approvals write

- **GIVEN** a target designated as writable with writer user `intake-writer`
- **WHEN** Settings › InvenTree opens
- **THEN** the row says approvals write to this server as `intake-writer`, and no token or edit control is shown
