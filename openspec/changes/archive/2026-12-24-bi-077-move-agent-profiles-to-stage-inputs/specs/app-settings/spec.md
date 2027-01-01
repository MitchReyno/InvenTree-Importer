## MODIFIED Requirements

### Requirement: Credential changes held until the page saves

Each provider card SHALL offer the dialog for its selected sign-in method, on or off. A dialog SHALL have the agent VM check a new credential and hold it unsaved, and Use SHALL add it to the draft, releasing any hold it replaces there. Removal and sign-out SHALL be draft changes, after which the card offers Add or Sign in again. The pill SHALL describe what is in place until Save. The browser SHALL keep only a hold reference. A hold SHALL expire an hour after its check.

#### Scenario: A checked key waits for Save

- **GIVEN** Claude using a saved API key
- **WHEN** the operator enters a new key, the agent VM checks it, and they choose Use this key
- **THEN** the card keeps "Key saved" for the current key, says a new key checked at that time replaces it on save, and marks the change. Sessions keep using the current key until Save.

#### Scenario: A refused key

- **GIVEN** the Claude API key dialog
- **WHEN** the operator enters a key that Anthropic refuses
- **THEN** the dialog stays open saying Anthropic refused the key, Use this key isn't offered, and the draft is unchanged

#### Scenario: Sign out, then sign in as another account

- **GIVEN** Codex signed in with ChatGPT
- **WHEN** the operator chooses Sign out, then Sign in to ChatGPT, and completes the device sign-in as a different account
- **THEN** the draft holds the new sign-in, the card marks it as a new sign-in that takes effect on save, and the current sign-in keeps working until Save

#### Scenario: Remove without a replacement on an off provider

- **GIVEN** Codex off and signed in
- **WHEN** the operator signs out and saves
- **THEN** the save succeeds and Codex is signed out, because an off provider needs no credential

#### Scenario: Held credential expired

- **GIVEN** a Claude key checked and held more than an hour ago, plus other edits
- **WHEN** the operator chooses Save changes
- **THEN** nothing is saved. The bar says Claude's new key wasn't saved in time. If the page without that key is still valid, the bar offers Save the rest, which saves the other edits without the key.

#### Scenario: Held credential expired on a fresh setup

- **GIVEN** no saved credentials, Claude turned on with a key checked more than an hour ago, and new-batch instructions written
- **WHEN** the operator chooses Save changes
- **THEN** nothing is saved, Save the rest isn't offered because Claude would have no credential, every edit is kept, and Claude's credential row asks for the key to be checked again.

#### Scenario: The agent VM can't check

- **GIVEN** the agent VM stopped
- **WHEN** the operator enters a token and asks for it to be checked
- **THEN** the dialog says it can't reach the agent VM, nothing is held, and the draft is unchanged

#### Scenario: Host profile API key

- **GIVEN** the host profile `native-agent/3`
- **WHEN** the operator opens Claude's API key dialog
- **THEN** it explains that this profile reads the key from the worker environment, offers no key field, and stores nothing
