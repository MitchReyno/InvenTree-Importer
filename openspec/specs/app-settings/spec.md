# app-settings Specification

## Purpose
Give the operator one Settings page, opened from the masthead, for agent, InvenTree, batch-default, description and appearance settings. It shows what the app stores today as working controls and what it doesn't yet support as honest disabled controls.

## Requirements

### Requirement: Settings page and navigation

The masthead SHALL end with an icon-only Settings button (`aria-label` "Settings") that opens Settings.

**Section nav.** Settings SHALL show a section nav: Agents, InvenTree, Batch defaults, Appearance, Developer. Under the Agents link it SHALL list sub-nav links to the Agents subsections:

- Providers
- Sessions
- Provider and model per step
- Instructions
- Descriptions and naming
- Tag suggestions
- Web research

Each subsection link SHALL have its own route, `#settings/agents/<subsection>`. It SHALL open Settings › Agents scrolled to that subsection, with the link marked current. The nav SHALL start with a back link that names the screen Settings was opened from and returns to it, falling back to "Back to Batches" when there is no earlier screen.

**Routes.**

- The existing `#settings` route SHALL open Settings › Agents.
- `#settings/descriptions` SHALL open the Descriptions and naming subsection.
- The Agents page's "Agent settings" action SHALL open Settings › Agents.

#### Scenario: Open and leave Settings

- **GIVEN** the operator is on Review › Records in a batch
- **WHEN** they open Settings from the masthead and then use the back link
- **THEN** the back link read "Back to <batch> › Review" and returns to Review › Records with any unsaved drafts still protected by the existing navigation guard

#### Scenario: Direct link

- **GIVEN** a bookmarked `#settings` link
- **WHEN** it is opened in a new tab
- **THEN** Settings › Agents opens and the back link reads "Back to Batches"

#### Scenario: Agents sub-nav

- **GIVEN** Settings › Agents is open
- **WHEN** the operator activates "Descriptions and naming" under the Agents link
- **THEN** the route becomes `#settings/agents/descriptions`, the page scrolls to that subsection, focus moves to its heading and the sub-nav link is marked current

#### Scenario: Old descriptions link

- **GIVEN** a bookmarked `#settings/descriptions` link
- **WHEN** it is opened
- **THEN** Settings › Agents opens at the Descriptions and naming subsection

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

- **GIVEN** personal management is on and no check has run this visit
- **WHEN** Settings › Agents opens
- **THEN** each provider card shows its status read from the agent VM, with no key asked for and no "Not checked" state

#### Scenario: Collapsing clears the card

- **GIVEN** the Codex sign-in dialog is open and signing in
- **WHEN** the operator closes it
- **THEN** its polling stops and the card shows a fresh status read from the VM ("Signed in", "Signing in", "Not signed in", or unknown with its reason) rather than the dialog's last result

#### Scenario: Editing the key while signing in

- **GIVEN** the Codex dialog is signing in
- **WHEN** the operator edits the management key in it
- **THEN** the old sign-in's polling stops, a late poll result for it is ignored, and the card's status still comes from the VM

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

### Requirement: Deferred settings are disabled and explained

These controls SHALL render disabled, each with a one-line `DisabledFeature` explanation of what happens instead, and SHALL save nothing:

- the "Fill descriptions for" switches for records other than Parts (the Parts switch shows on and can't be changed);
- the supplier part description source;
- "Tag every Part with its batch name".

#### Scenario: Disabled control is honest

- **GIVEN** Settings › Agents
- **WHEN** the operator focuses "Tag every Part with its batch name"
- **THEN** it is not operable, the explanation is announced, and no request is sent

### Requirement: InvenTree and appearance sections

**Settings › InvenTree** SHALL:

- show the existing server label, connection state, last check time and an Open InvenTree link, without showing credentials;
- show the API token's last known status (Accepted, Refused or Unavailable) and its check time, with a working Check now;
- show whether reads use the environment token or a token saved here, and offer Replace token: a write-only field whose value is checked against InvenTree before it is saved, plus "Use the environment token" when a saved token exists. Approvals keep the runner's own credential, and the row says so;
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

### Requirement: Electronics animation switch

Settings › Appearance SHALL offer an "Animate the electronics" switch under the Masthead choice, on by default and stored on the device like the theme and masthead choice. Turned off, the electronics current SHALL show a still frame in whichever masthead style is chosen (In the bar, Behind the whole window or Fading down), with no movement and no pointer reaction. The masthead style itself SHALL be unchanged. Reduced motion SHALL keep the current still whatever the switch says.

#### Scenario: Turn the animation off

- **GIVEN** the masthead set to Behind the whole window, with the animation on
- **WHEN** the operator turns "Animate the electronics" off
- **THEN** the parts stop where they are, behind the whole window, the page keeps its window styling, and the choice survives a reload on that device.

#### Scenario: Each masthead style

- **GIVEN** the switch off
- **WHEN** the masthead choice is changed to In the bar, then Fading down
- **THEN** each style shows its usual ground and parts, still.

#### Scenario: Reduced motion

- **GIVEN** an operating system set to reduce motion and the switch on
- **WHEN** the masthead renders
- **THEN** the current is still, as today.

### Requirement: Agent settings save as they change

On Settings › Agents, switches, choices, selects and the sessions stepper SHALL save on their own about 600 ms after the last change, with no Save button, coalescing rapid changes into one save under the loaded revision. A quiet status beside the subsection SHALL show Saving…, Saved, or a failure with Try again, and a revision conflict with Reload. A change that can't be saved as made SHALL be refused at the control with its reason and not sent.

#### Scenario: Stepper clicks

- **GIVEN** sessions at once is 3
- **WHEN** the operator clicks + twice within half a second
- **THEN** one save of 5 is sent about 600 ms after the second click, and the status shows Saving… then Saved.

#### Scenario: Leaving before the save

- **GIVEN** a switch changed 200 ms ago with its save not yet sent
- **WHEN** the operator follows a link elsewhere in the app
- **THEN** the save is sent at once and the navigation continues once it is confirmed; if it fails, the page stays with the failure shown and Try again.

#### Scenario: Reload with a save pending

- **GIVEN** a save that hasn't been confirmed
- **WHEN** the operator reloads or closes the tab
- **THEN** the browser's leave prompt shows, as for any unsaved change.

#### Scenario: A change that can't be confirmed

- **GIVEN** a switch's save whose response was lost and whose receipt has been pruned
- **WHEN** it is resent and the server can't tell whether it applied
- **THEN** the status says "Couldn't confirm this change" with Reload only, nothing is resent, and Reload shows the saved settings, discards that change and the subsection's later queued changes, and keeps text drafts.

#### Scenario: Conflict

- **GIVEN** settings changed in another tab
- **WHEN** a switch's autosave is refused as a revision conflict
- **THEN** the switch keeps the operator's value, the status says "Not saved: changed in another tab" with Reload and Try again, and nothing else is overwritten.

#### Scenario: The last provider

- **GIVEN** Claude is the only provider turned on
- **WHEN** the operator tries to turn it off
- **THEN** the switch is refused with "At least one provider stays on", and no save is sent.

### Requirement: Agent settings text keeps an explicit Save

On Settings › Agents, text fields (Instructions and the Part description style) SHALL keep an explicit Save and Discard that appear only while the field holds an edit.

#### Scenario: Text keeps its Save

- **GIVEN** the Instructions field
- **WHEN** the operator types a change
- **THEN** Save and Discard appear beside it, nothing saves until Save, and the switches elsewhere on the page keep saving on their own.

### Requirement: Provider sign-in status is read automatically

Each provider card SHALL show its sign-in status as a state pill read from the agent VM when the section opens, after a sign-in change and on "Check again", with no key needed. The pill SHALL say only what the VM can report: for Claude "Token saved" or "No token"; for Codex "Signed in", "Signing in" or "Not signed in"; for either "Checking…", or an unknown state naming its reason: "Can't reach the agent VM", "Agent VM needs an update", "Agent VM busy" or "Status timed out".

#### Scenario: Opening Settings

- **GIVEN** a saved Claude token and Codex signed out
- **WHEN** Settings › Agents opens
- **THEN** Claude's pill says "Token saved", Codex's says "Not signed in", no key is asked for, and no "Not checked" state shows.

#### Scenario: VM unreachable

- **GIVEN** the agent VM is stopped
- **WHEN** the card renders
- **THEN** the pill says "Can't reach the agent VM", not "No token" or "Not signed in".

#### Scenario: Check again while the VM checks Codex

- **GIVEN** Codex signed in, last checked some minutes ago
- **WHEN** the operator chooses Check again
- **THEN** the pill keeps "Signed in" with a quiet "Checking…" beside it, and the card reads the VM again until that check lands, a read fails or about 15 seconds pass; once the check finishes it says "Checked just now".

### Requirement: Each provider's status stands alone

Each provider card's status SHALL come from that provider's own answer, so one provider can be unknown while the other is known.

#### Scenario: One provider unknown

- **GIVEN** a guest whose Codex service is busy and whose Claude service answers
- **WHEN** the cards render
- **THEN** Claude's pill shows its status, and Codex's says "Agent VM busy".

### Requirement: Sign-in failures shown apart from the status

When a provider's most recently queued session, in either sign-in mode, used its subscription and its retained provider error shows the provider refused sign-in (Claude `authentication_failed`, Codex `unauthorized`, or HTTP 401), its card SHALL say so on a separate line, "Last session couldn't sign in" with its time, without changing the status pill. Missing credentials or an unreachable guest SHALL NOT show it, and a newer session that didn't fail sign-in hides it.

#### Scenario: A session that couldn't sign in

- **GIVEN** a saved Claude token, and the latest Claude subscription session failed with a sign-in failure
- **WHEN** the card renders
- **THEN** the pill still says "Token saved", and a separate line says "Last session couldn't sign in" with its time.


#### Scenario: Missing token or unreachable guest

- **GIVEN** the latest Claude session failed because no token was stored, or the guest couldn't be reached
- **WHEN** the card renders
- **THEN** no "Last session couldn't sign in" line shows.

#### Scenario: A newer API-key session

- **GIVEN** a Claude subscription session refused sign-in, followed by a Claude API-key session that succeeded
- **WHEN** the card renders
- **THEN** no "Last session couldn't sign in" line shows.

#### Scenario: Two sessions queued together

- **GIVEN** a Claude subscription session that was refused sign-in and a Claude API-key session queued at the same time
- **WHEN** the card renders
- **THEN** no "Last session couldn't sign in" line shows.

### Requirement: Agent settings controls match the design

On Settings › Agents, every on/off setting SHALL be a switch, and the default provider SHALL be a segmented control like the sign-in choice, not radio buttons.

#### Scenario: Controls

- **GIVEN** Settings › Agents
- **WHEN** it renders
- **THEN** provider On, Tag suggestions, Web research and the deferred description settings are switches, and Default provider is a two-option segmented control.

### Requirement: Subscription sign-in in a dialog

Each provider card SHALL open its subscription sign-in in a dialog that asks for the management key, holds it only while open, and enables Save and Remove only after a fresh key-protected status read. Claude's dialog SHALL take the token, and Save SHALL close it only after a shape check passes and the agent VM confirms the token is stored; otherwise it stays open with the reason. Codex's dialog SHALL run the ChatGPT device sign-in and close once the VM confirms the account.

#### Scenario: An API key pasted as a token

- **GIVEN** the Claude dialog
- **WHEN** the operator pastes an API key and chooses Save
- **THEN** the dialog stays open with "That looks like an API key, not a subscription token", and nothing is sent.

#### Scenario: Wrong management key

- **GIVEN** the Claude dialog
- **WHEN** the operator enters a wrong management key
- **THEN** the protected status read is refused with the reason, Save and Remove stay disabled, and the saved token is kept.

#### Scenario: Token replaced elsewhere

- **GIVEN** the Claude dialog open, and the token replaced from another tab since its status read
- **WHEN** the operator chooses Save
- **THEN** the VM refuses the stale revision, the dialog stays open saying the token changed, and reads the status again.

#### Scenario: Codex sign-in

- **GIVEN** the Codex dialog with a code shown
- **WHEN** the operator approves the code at OpenAI
- **THEN** the dialog closes by itself once the VM confirms the account, and the card's pill says "Signed in".

### Requirement: Closing a sign-in dialog drops its work

Closing a sign-in dialog, or editing its key, SHALL drop the key, stop its polling, cancel queued requests that haven't been sent and ignore any late response. Closing the Codex dialog SHALL first make one final protected poll and cancel a login still pending, as shared-vm-execution requires.

#### Scenario: Closing during a request

- **GIVEN** the Codex dialog polling a sign-in
- **WHEN** the operator closes it and reopens it with a different key
- **THEN** one final poll runs and a login still pending is cancelled, later answers from the old dialog are ignored, and the new dialog holds only the new key.

### Requirement: One searchable model picker

Each step's provider and model SHALL be chosen with one searchable dropdown, the same component as Capture's batch settings pickers, listing Default and every model of both providers grouped by provider and searchable by name or ID. Picking a model picks its provider. Each provider card's Default model SHALL use the same picker, listing only that provider's models.

#### Scenario: Search and pick

- **GIVEN** Claude and Codex both on
- **WHEN** the operator opens Research's picker and types "son"
- **THEN** Claude's Sonnet is offered under Claude, and picking it sets Research to Claude with that model and saves it.

#### Scenario: A provider's default model

- **GIVEN** the Codex card
- **WHEN** the operator opens its Default model
- **THEN** the same searchable picker as Capture's batch settings opens, listing only Codex's models plus an exact-ID option, and picking one saves it.

### Requirement: Model picker limits and exact IDs

Models of a provider that is off SHALL show in the picker but not be selectable, with the reason. A typed model ID that isn't listed SHALL be offered at the end of the list once per provider that is on ("Use “…” with Claude"), and SHALL be validated as a model ID before it is saved.

#### Scenario: Provider off

- **GIVEN** Codex turned off
- **WHEN** a step's picker opens
- **THEN** Codex's models show greyed with "Turn Codex on to use its models", and can't be picked.

#### Scenario: Exact model ID

- **GIVEN** a new Claude model not in the list
- **WHEN** the operator types its exact ID and chooses "Use “…” with Claude"
- **THEN** the step uses that ID with Claude, after it passes the model ID check.

### Requirement: Agents sub-nav follows the scroll

While the Settings nav sits beside the content, scrolling Settings › Agents SHALL mark as current the subsection whose heading most recently passed a reading line a quarter of the way down the window, or the first before any has. At the end of the page the last subsection SHALL be current. The address SHALL follow without adding history entries, and focus SHALL stay where it is.

#### Scenario: Scrolling by hand

- **GIVEN** Settings › Agents open at Providers on a 1440 × 900 window
- **WHEN** the operator scrolls down until the "Provider and model per step" heading passes the reading line
- **THEN** that link is marked current with `aria-current="location"`, the address becomes `#settings/agents/models` by replacement, focus doesn't move and scrolling back up moves the mark back.

#### Scenario: End of the page

- **GIVEN** a window tall enough that the "Web research" heading never reaches the reading line
- **WHEN** the operator scrolls to the end of the page
- **THEN** "Web research" is current.

#### Scenario: A clicked link wins

- **GIVEN** the operator at Providers
- **WHEN** they activate "Tag suggestions"
- **THEN** "Tag suggestions" is current at once and stays current while the page scrolls there, without marking the subsections in between.

#### Scenario: Back leaves Settings

- **GIVEN** the operator opened Settings from Review and scrolled through several subsections
- **WHEN** they use the browser's Back
- **THEN** they return to Review in one step.

#### Scenario: Stacked nav

- **GIVEN** a 390 px window, where the nav sits above the content
- **WHEN** the operator scrolls the subsections
- **THEN** the current subsection stays the one the route named.
