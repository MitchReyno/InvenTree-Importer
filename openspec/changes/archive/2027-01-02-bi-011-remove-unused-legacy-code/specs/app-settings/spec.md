## MODIFIED Requirements

### Requirement: Agent settings section

Settings › Agents SHALL hold every setting that shapes agent behaviour, in subsections, edited as one draft and saved with the page Save. Every save SHALL use the existing revision check. Running turns SHALL finish with the settings and credentials they started with. Values saved here SHALL apply only to sessions queued, or batches created, after the save. Credentials differ: each new dispatch SHALL use the credential version in use then, while a started turn keeps its own.

**Providers.** SHALL show one card for Claude and one for Codex, each set up on its own. Each card holds:

- an On switch;
- authentication (subscription or API key; keys are never shown), as a segmented control;
- a default model, chosen with the searchable model picker;
- its sign-in status, read automatically, and a button that opens the dialog for its sign-in method, whether the provider is on or off.

Below the cards, "Default provider" SHALL choose one provider, as a segmented control that greys out providers that are off without changing its value.

The cards SHALL offer the personal Claude credential (add, replace, remove), a Claude API key, the ChatGPT sign-in (sign in, sign out) and an OpenAI API key, in their dialogs, with every change held until the page saves.

**Sessions.** SHALL hold sessions at once, as a stepper from 1 to 8 with the current slot use, shared by both providers. It SHALL offer Pause all agents through the existing pause command used by the Agents page, and read slot use from the existing agent sessions read.

**Provider and model per step.** For each of Examine, Research and Images, a step SHALL offer "Default" (the default provider's default model) or a model of a provider, chosen with the searchable model picker. Providers that are off SHALL be listed greyed. A step set to a provider that is turned off SHALL keep its choice, marked as using a provider that is off.

**Instructions.** SHALL hold "Instructions for every new batch", up to the batch instruction length limit, copied into each batch created after saving.

**Descriptions and naming.** SHALL hold the Part description style, plain text up to 500 characters, which agents follow when proposing Part descriptions. It SHALL also show the per-record "Fill descriptions for" switches and the supplier part description source as deferred.

**Tag suggestions.** SHALL hold "Suggest tags for new batches", the initial Auto tags value of each batch created after saving.

**Web research.** SHALL hold "Allow public web pages" and "Prefer manufacturer datasheets", both on until the operator changes them. "Allow public web pages" SHALL say that it applies to sessions in the VM, that it controls reading pages, and that provider web search stays on either way, sending queries to the session's provider. Both SHALL be available under `shared-vm-agent/4`. Both SHALL be disabled with a one-line explanation when the processing profile gives sessions no web access.

#### Scenario: Change sessions at once

- **GIVEN** sessions at once is 3 with 3 slots in use and 1 queued
- **WHEN** the operator lowers it to 2 and saves the page
- **THEN** the setting saves with the page's revision, running turns continue, and the queued session waits until fewer than 2 slots are in use

#### Scenario: Stale settings revision

- **GIVEN** settings were changed in another tab
- **WHEN** this tab saves its draft
- **THEN** the save is refused as a conflict, the operator's values stay in their controls and fields, Save is disabled, and the page offers Reload to continue from the newer settings

#### Scenario: Removing the credential updates the card

- **GIVEN** the Claude card shows a saved token
- **WHEN** the operator removes the personal Claude credential in its dialog, turns Claude off and saves the page, and the server confirms
- **THEN** the card shows no token

#### Scenario: Sign-in status before a check

- **GIVEN** no check has run this visit
- **WHEN** Settings › Agents opens
- **THEN** each provider card shows its status read from the agent VM, with no key asked for and no "Not checked" state

#### Scenario: Collapsing clears the card

- **GIVEN** the Codex sign-in dialog is open and signing in
- **WHEN** the operator closes it
- **THEN** its polling stops, that login is cancelled, nothing is added to the draft, and the card's status still comes from the VM ("Signed in", "Not signed in", or unknown with its reason), never from the dialog

#### Scenario: Editing the key while signing in

- **GIVEN** the Codex dialog is signing in
- **WHEN** the operator looks for a management key to edit
- **THEN** the dialog has no key field, that sign-in keeps polling until the dialog is closed, and the card's status still comes from the VM

#### Scenario: Sign-in completes

- **GIVEN** the Codex dialog signing in
- **WHEN** the VM confirms the ChatGPT account and the operator chooses Use this sign-in, then saves the page
- **THEN** before the save the card still describes the current sign-in and marks the new one as unsaved; after the save the card reads "Signed in"

#### Scenario: Check fails

- **GIVEN** a status read that fails (the VM stopped, unpaired or not answering)
- **WHEN** the card reads its status, or the operator chooses Check again
- **THEN** the pill shows the unknown state with its reason, such as "Can't reach the agent VM", no provider is shown as signed out, and no provider is turned off

#### Scenario: Mixing providers across steps

- **GIVEN** both providers are on, the default provider is Claude with Opus 5.5, Research is set to Codex GPT 6 and Images to Claude Sonnet 5.5
- **WHEN** those choices have saved and a batch is processed
- **THEN** new Research sessions run on Codex with GPT 6 and Codex's sign-in method, Images on Claude Sonnet, Examine on Claude Opus, and sessions already queued keep what they were sealed with

#### Scenario: Turning a provider off

- **GIVEN** Research is set to a Codex model and Claude is also on
- **WHEN** the operator turns Codex off
- **THEN** Research keeps its Codex choice, marked "Codex is off", the default provider keeps its value, and Save refuses until Research uses a provider that is on or Codex is turned back on

#### Scenario: No provider on

- **GIVEN** Codex is off
- **WHEN** the operator turns Claude off too and chooses Save changes
- **THEN** Save is refused with "Turn on at least one provider", and nothing is sent

#### Scenario: Other settings before any provider

- **GIVEN** a fresh setup with no saved settings and no provider on
- **WHEN** the operator writes new-batch instructions and chooses Save changes
- **THEN** Save is refused because no provider is on, the instructions stay in the field, and they save once a provider is turned on with a credential in the same draft

#### Scenario: Instructions copied once

- **GIVEN** saved new-batch instructions
- **WHEN** a batch is created, and the instructions are later changed in Settings
- **THEN** the batch's Custom instructions hold the text saved at creation, and the later change affects only batches created after it

#### Scenario: Description style too long

- **GIVEN** a Part description style over 500 characters
- **WHEN** the operator chooses Save changes
- **THEN** the field shows the limit, Save is refused with nothing sent, and the text stays in the field

#### Scenario: Turning public web pages off

- **GIVEN** VM tool sessions and "Allow public web pages" on
- **WHEN** the operator turns it off and saves the page
- **THEN** sessions queued after the save run without public web access, and sessions already queued or running keep the value they were sealed with

#### Scenario: Profile without web access

- **GIVEN** a profile other than `shared-vm-agent/4`
- **WHEN** Settings › Agents opens
- **THEN** both Web research switches are disabled with an explanation that this profile's sessions have no web access, and their saved values are unchanged

### Requirement: Model list read again by hand

The operator SHALL be able to start a read of a provider's model list from the info popover on its card's model row and from an open model list, whether or not the last read failed. The action SHALL read "Try again" after a failed read, and over a built-in list that no read has replaced, and "Read again" otherwise. It SHALL be disabled while that provider's read runs, and SHALL NOT change a chosen model, add an unsaved change or change the card's rows.

#### Scenario: A checked credential's list before Save

- **GIVEN** a Claude card showing the list a new key's check read, before the page is saved
- **WHEN** the operator opens the model row's popover or the list
- **THEN** neither offers Read again or Try again, since a read would read a held credential, and both say the list was read when the key was checked

#### Scenario: Refreshing a current list

- **GIVEN** Claude's list read today, and unsaved changes on the page
- **WHEN** the operator opens the model row's info popover and chooses Read again
- **THEN** the list is read again, the popover shows the new time, the chosen model is unchanged and the Save bar counts the same changes

#### Scenario: The built-in list

- **GIVEN** Codex's list was never read and its read failed, so the built-in list shows
- **WHEN** the operator chooses Try again in the popover or in the open list's note
- **THEN** the read is started again, and a second press while it runs starts no second read

#### Scenario: A first read that takes long

- **GIVEN** a provider's first read has run longer than usual
- **WHEN** the operator opens the model row's info popover
- **THEN** it says the read is taking longer than usual and the action may start it over, after which it is disabled again for as long

#### Scenario: A list from an earlier sign-in

- **GIVEN** Claude's credential was replaced and saved, and the list under the new sign-in is still being read
- **WHEN** the operator opens the model row's info popover or the open list
- **THEN** the catalogue says a read runs apart from the state of the list shown, the action says Reading… and starts no read, and once that read fails it says Try again

#### Scenario: A tab left open across the update

- **GIVEN** a tab loaded before the catalogue said whether a read runs
- **WHEN** it reads the catalogue from the updated server
- **THEN** the answer says so as it does for every tab, and the tab can't read it until it is reloaded

#### Scenario: Enter pressed twice

- **GIVEN** a step's open model list with a model chosen, and the keyboard's place on Read again
- **WHEN** the operator presses Enter twice
- **THEN** one read starts, the place stays on the action, and the chosen model and the Save bar are unchanged

#### Scenario: The action's row would leave the list

- **GIVEN** the keyboard's place on Try again in a built-in list, or in a search of a list whose read failed
- **WHEN** the operator presses Enter, the read starts, and Enter is pressed again
- **THEN** the action's row is still in the list saying Reading…, the place is on it, and nothing is chosen

#### Scenario: A list lands under the older-models toggle

- **GIVEN** the keyboard's place on the older-models toggle the operator has just opened
- **WHEN** a list with fewer older models, or none, lands and Enter is pressed again
- **THEN** the place is still on the toggle, it folds the group, and nothing is chosen
- **AND** with none left the folded toggle says there are no older models and does nothing

#### Scenario: The operator types after using an action

- **GIVEN** the keyboard's place on an action's row the operator has just used
- **WHEN** the operator types a search
- **THEN** the keyboard's place is where any search of that list puts it, not held on the action

#### Scenario: An action clicked after the arrow keys moved on

- **GIVEN** the pointer at rest on an action's row and the keyboard's place moved to another row
- **WHEN** the operator clicks the action and then presses Enter
- **THEN** the place is on the action, and nothing is chosen

#### Scenario: The list is opened again

- **GIVEN** an action's row kept in a search after it was used
- **WHEN** the operator picks a model or closes the list, then opens it and searches again
- **THEN** the list is as any search shows it, without the kept row
