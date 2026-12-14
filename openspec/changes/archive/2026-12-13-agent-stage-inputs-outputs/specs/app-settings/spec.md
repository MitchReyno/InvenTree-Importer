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

**Web research.** SHALL hold "Allow public web pages" and "Prefer manufacturer datasheets", both on until the operator changes them. "Allow public web pages" SHALL say that it applies to sessions in the VM, that it controls reading pages, and that provider web search stays on either way, sending queries to the session's provider. Both SHALL be available under `shared-vm-agent/3` and `shared-vm-agent/4`. Both SHALL be disabled with a one-line explanation when the processing profile gives sessions no web access.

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

- **GIVEN** a profile other than `shared-vm-agent/3` or `shared-vm-agent/4`
- **WHEN** Settings › Agents opens
- **THEN** both Web research switches are disabled with an explanation that this profile's sessions have no web access, and their saved values are unchanged
