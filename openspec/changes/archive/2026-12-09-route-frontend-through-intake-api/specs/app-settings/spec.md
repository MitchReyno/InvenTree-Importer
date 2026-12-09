# app-settings delta

## MODIFIED Requirements

### Requirement: Agent settings section

Settings › Agents SHALL hold every setting that shapes agent behaviour, in subsections. Switches, choices, selects, pickers and the stepper SHALL save as they change; text fields SHALL keep an explicit Save; every save SHALL use the existing revision check. Running turns SHALL finish with the settings they started with. Values saved here SHALL apply only to sessions queued, or batches created, after the save.

**Providers.** SHALL show one card for Claude and one for Codex, each set up on its own. Each card holds:

- an On switch;
- authentication (subscription or API key; keys are never shown), as a segmented control;
- a default model, chosen with the searchable model picker;
- its sign-in status, read automatically, and a button that opens its sign-in dialog.

Below the cards, "Default provider" SHALL choose one provider that is on, as a segmented control. At least one provider SHALL stay on; turning off the last one is refused at its switch.

The cards SHALL keep the existing personal Claude credential (save, replace, remove) and ChatGPT sign-in, in their dialogs.

**Sessions.** SHALL hold sessions at once, as a stepper from 1 to 8 with the current slot use, shared by both providers. It SHALL offer Pause all agents through the existing pause command used by the Agents page, and read slot use from the existing agent sessions read.

**Provider and model per step.** For each of Examine, Research, Images and Inventory, a step SHALL offer "Default" (the default provider's default model) or a model of a provider that is on, chosen with the searchable model picker. Turning a provider off SHALL show its steps as "Default", with a note that their choice was reset.

**Instructions.** SHALL hold "Instructions for every new batch", up to the batch instruction length limit, copied into each batch created after saving.

**Descriptions and naming.** SHALL hold the Part description style, plain text up to 500 characters, which agents follow when proposing Part descriptions. It SHALL also show the per-record "Fill descriptions for" switches and the supplier part description source as deferred.

**Tag suggestions.** SHALL hold "Suggest tags for new batches", the initial Auto tags value of each batch created after saving.

**Web research.** SHALL hold "Allow public web pages" and "Prefer manufacturer datasheets", both on until the operator changes them. "Allow public web pages" SHALL say that it applies to sessions in the VM, that it controls reading pages, and that provider web search stays on either way, sending queries to the session's provider. Both SHALL be disabled with a one-line explanation when the processing profile gives sessions no web access.

#### Scenario: Change sessions at once

- **GIVEN** sessions at once is 3 with 3 slots in use and 1 queued
- **WHEN** the operator lowers it to 2
- **THEN** the setting saves on its own with its revision, running turns continue, and the queued session waits until fewer than 2 slots are in use

#### Scenario: Stale settings revision

- **GIVEN** settings were changed in another tab
- **WHEN** this tab saves a change
- **THEN** the save is refused as a conflict, the operator's value stays in the control or field, and a Reload action is offered

#### Scenario: Removing the credential updates the card

- **GIVEN** the Claude card shows a saved token
- **WHEN** the operator removes the personal Claude credential in its dialog and the server confirms
- **THEN** the card shows no token

#### Scenario: Sign-in status before a check

- **GIVEN** no check has run this visit
- **WHEN** Settings › Agents opens
- **THEN** each provider card shows its status read from the agent VM, with no key asked for and no "Not checked" state

#### Scenario: Collapsing clears the card

- **GIVEN** the Codex sign-in dialog is open and signing in
- **WHEN** the operator closes it
- **THEN** its polling stops and the card shows a fresh status read from the VM ("Signed in", "Signing in", "Not signed in", or unknown with its reason) rather than the dialog's last result

#### Scenario: Editing the key while signing in

- **GIVEN** the Codex dialog is signing in
- **WHEN** the operator looks for a management key to edit
- **THEN** the dialog has no key field, that sign-in keeps polling until the dialog is closed, and the card's status still comes from the VM

#### Scenario: Sign-in completes

- **GIVEN** the Codex card reads "Signing in"
- **WHEN** the VM confirms the ChatGPT account
- **THEN** the card reads "Signed in"

#### Scenario: Check fails

- **GIVEN** a status read that fails (the VM stopped, unpaired or not answering)
- **WHEN** the card reads its status, or the operator chooses Check again
- **THEN** the pill shows the unknown state with its reason, such as "Can't reach the agent VM", and no provider is shown as signed out

#### Scenario: Mixing providers across steps

- **GIVEN** both providers are on, the default provider is Claude with Opus 5.5, Research is set to Codex GPT 6 and Images to Claude Sonnet 5.5
- **WHEN** those choices have saved and a batch is processed
- **THEN** new Research sessions run on Codex with GPT 6 and Codex's sign-in method, Images on Claude Sonnet, Examine and Inventory on Claude Opus, and sessions already queued keep what they were sealed with

#### Scenario: Turning a provider off

- **GIVEN** Research is set to a Codex model and Claude is also on
- **WHEN** the operator turns Codex off
- **THEN** Research shows "Default" with a note that its choice was reset, Codex can't be the default provider, and both changes save together

#### Scenario: No provider on

- **GIVEN** Codex is off
- **WHEN** the operator tries to turn Claude off too
- **THEN** the switch is refused with "At least one provider stays on", and nothing is sent

#### Scenario: Other settings before any provider

- **GIVEN** a fresh setup with no saved settings and no provider on
- **WHEN** the operator writes new-batch instructions and saves Instructions
- **THEN** the instructions save, both providers stay off, and Processing still can't start sessions until a provider is on

#### Scenario: Instructions copied once

- **GIVEN** saved new-batch instructions
- **WHEN** a batch is created, and the instructions are later changed in Settings
- **THEN** the batch's Custom instructions hold the text saved at creation, and the later change affects only batches created after it

#### Scenario: Description style too long

- **GIVEN** a Part description style over 500 characters
- **WHEN** the operator tries to save
- **THEN** the field shows the limit, Save sends nothing, and the text stays in the field

#### Scenario: Turning public web pages off

- **GIVEN** VM tool sessions and "Allow public web pages" on
- **WHEN** the operator turns it off and it saves
- **THEN** sessions queued after the save run without public web access, and sessions already queued or running keep the value they were sealed with

#### Scenario: Profile without web access

- **GIVEN** a profile other than `shared-vm-agent/3`
- **WHEN** Settings › Agents opens
- **THEN** both Web research switches are disabled with an explanation that this profile's sessions have no web access, and their saved values are unchanged

### Requirement: Subscription sign-in in a dialog

Each provider card SHALL open its subscription sign-in in a dialog that does not ask for a management key. The dialog SHALL change credentials only through the intake API. It SHALL enable Save and Remove only after a fresh credential read through that API, and that read SHALL return Claude's current revision and no token. Claude's dialog SHALL take the token, and Save SHALL close it only after a shape check passes and the agent VM confirms the token is stored; otherwise it stays open with the reason. Codex's dialog SHALL run the ChatGPT device sign-in and close once the VM confirms the account.

#### Scenario: An API key pasted as a token

- **GIVEN** the Claude dialog
- **WHEN** the operator pastes an API key and chooses Save
- **THEN** the dialog stays open with "That looks like an API key, not a subscription token", and nothing is sent

#### Scenario: Wrong management key

- **GIVEN** the Claude dialog
- **WHEN** the operator opens it and saves a token
- **THEN** the dialog has no management-key field, the save does not depend on one, and a refused save leaves the stored token unchanged

#### Scenario: The agent VM cannot take the change

- **GIVEN** the Claude dialog, and the agent VM stopped, unpaired or still on an image without credential commands
- **WHEN** the operator enters a token and chooses Save
- **THEN** the dialog stays open with the reason, Save does not report success, and the saved token is kept

#### Scenario: Token replaced elsewhere

- **GIVEN** the Claude dialog open, and the token replaced from another tab since its credential read
- **WHEN** the operator chooses Save
- **THEN** the VM refuses the stale revision, the dialog stays open saying the token changed, and reads the credential again

#### Scenario: Codex sign-in

- **GIVEN** the Codex dialog with a code shown
- **WHEN** the operator approves the code at OpenAI
- **THEN** the dialog closes by itself once the VM confirms the account, and the card's pill says "Signed in"

#### Scenario: Revision read

- **GIVEN** the Claude dialog
- **WHEN** it reads the current revision
- **THEN** that read is a GET through the intake API, returns no token, and is not sent by live reconciliation

#### Scenario: Device code from status

- **GIVEN** a Codex sign-in the server has already remembered as started
- **WHEN** the dialog shows the device code
- **THEN** the code comes from the following status read, and the remembered start response contains no user code

#### Scenario: Device code stays out of the cache

- **GIVEN** the Codex dialog polling a sign-in
- **WHEN** a status result that includes the device code is stored for the poll
- **THEN** the cached seed and the cached poll result have no user code, including before the next poll resolves, and the code on screen is held only by the dialog

### Requirement: Closing a sign-in dialog drops its work

Closing a sign-in dialog SHALL stop its polling, cancel queued requests that have not been sent and ignore any late response. Closing the Codex dialog SHALL first make one final poll through the intake API and cancel a login still pending, as shared-vm-execution requires.

#### Scenario: Closing during a request

- **GIVEN** the Codex dialog polling a sign-in
- **WHEN** the operator closes it and opens it again
- **THEN** one final poll runs and a login still pending is cancelled, later answers from the old dialog are ignored, and the new dialog shows only its own sign-in

### Requirement: Model list states

Before a provider's first read lands, its picker SHALL show "Reading <provider>'s models…" and keep the saved choice by its ID. A failed read SHALL keep the last list with its time, an amber note in the list and "Try again". After a sign-in change, until a list read under it lands, the earlier list SHALL be marked as from an earlier sign-in and raise no warnings. With no read stored, the built-in list SHALL show, marked "Built-in list, may be out of date", with Effort offering no new level.

#### Scenario: First read

- **GIVEN** Codex signed in just now and no list stored
- **WHEN** a Codex picker opens
- **THEN** it says "Reading Codex's models…", shows the saved model by its ID, Effort keeps its saved value and waits for the list, and a typed exact ID is still accepted.

#### Scenario: Read failed

- **GIVEN** Claude's list read yesterday at 16:40 and today's read failed
- **WHEN** a Claude picker opens
- **THEN** it lists yesterday's models with "Couldn't read Claude's models just now. Showing the list from yesterday 16:40." and Try again, and no page banner shows.

#### Scenario: After a sign-in change

- **GIVEN** Claude's list read under one token, and a new token saved in the app's dialog
- **WHEN** a Claude picker or a Processing step page is open, or opens, before a read under the new token lands, or after that read failed
- **THEN** it marks the earlier list as from an earlier sign-in with its time, shows no "Not offered" or "Not accepted" warning, once the dialog has confirmed the save, that view never shows a list read under the old token as current (unless the server refused to mark the list, when the dialog says the list may be out of date for up to a minute and the server's own sign-in check marks it within a minute of that sign-in method being in use), other visible views stop doing so at their next refresh, within about 60 seconds, a hidden view when it is shown again, and all of them update without a reload once the new list lands.

#### Scenario: The list couldn't be marked

- **GIVEN** a new Claude token saved in the app's dialog
- **WHEN** the server refuses the request to mark Claude's list as from an earlier sign-in
- **THEN** the dialog stays open saying "Token saved. Claude's model list may be out of date for up to a minute.", the request is not sent again, and the list is marked by the server's own sign-in check within 60 seconds of Claude's subscription being the sign-in method in use, and updates without a reload once the new list lands. A ChatGPT sign-in or a disconnect the VM confirmed says the same of Codex's list.

#### Scenario: Sign-in changed outside the app

- **GIVEN** the Codex sign-in changed in the agent VM without the app's dialog
- **WHEN** 60 seconds pass
- **THEN** Codex's list is marked as from an earlier sign-in, and a new read is requested.

#### Scenario: Check again

- **GIVEN** Claude's list read this morning
- **WHEN** the operator chooses Check again on the Claude card
- **THEN** Claude's list is read again and the card's read time updates when it lands.

#### Scenario: Never read

- **GIVEN** no list ever stored for Claude and the read failing
- **WHEN** a Claude picker opens
- **THEN** it lists the built-in models marked "Built-in list, may be out of date", and Effort offers only Default and a saved level.
