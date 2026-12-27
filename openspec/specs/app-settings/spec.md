# app-settings Specification

## Purpose

Give the operator one Settings page, opened from the masthead, for agent, InvenTree, batch-default, description and appearance settings. It shows what the app stores today as working controls and what it doesn't yet support as honest disabled controls.

## Requirements

### Requirement: Settings page and navigation

The masthead SHALL end with an icon-only Settings button (`aria-label` "Settings") that opens Settings. In sign-in mode the Account button follows it.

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

Settings › Agents SHALL hold every setting that shapes agent behaviour, in subsections, edited as one draft and saved with the page Save. Every save SHALL use the existing revision check. Running turns SHALL finish with the settings and credentials they started with. Values saved here SHALL apply only to sessions queued, or batches created, after the save. Credentials differ: each new dispatch SHALL use the credential version in use then, while a started turn keeps its own.

**Providers.** SHALL show one card for Claude and one for Codex, each set up on its own. Each card holds:

- an On switch;
- authentication (subscription or API key; keys are never shown), as a segmented control;
- a default model, chosen with the searchable model picker;
- its sign-in status, read automatically, and a button that opens the dialog for its sign-in method, whether the provider is on or off.

Below the cards, "Default provider" SHALL choose one provider, as a segmented control that greys out providers that are off without changing its value.

The cards SHALL offer the personal Claude credential (add, replace, remove), a Claude API key, the ChatGPT sign-in (sign in, sign out) and an OpenAI API key, in their dialogs, with every change held until the page saves.

**Sessions.** SHALL hold sessions at once, as a stepper from 1 to 8 with the current slot use, shared by both providers. It SHALL offer Pause all agents through the existing pause command used by the Agents page, and read slot use from the existing agent sessions read.

**Provider and model per step.** For each of Examine, Research, Images and Inventory, a step SHALL offer "Default" (the default provider's default model) or a model of a provider, chosen with the searchable model picker. Providers that are off SHALL be listed greyed. A step set to a provider that is turned off SHALL keep its choice, marked as using a provider that is off.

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
- **THEN** new Research sessions run on Codex with GPT 6 and Codex's sign-in method, Images on Claude Sonnet, Examine and Inventory on Claude Opus, and sessions already queued keep what they were sealed with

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

### Requirement: Provider sign-in status is read automatically

Each provider card SHALL show the status of its selected sign-in method as a state pill read from the agent VM when the section opens, after a save that changes a credential, and on "Check again", with no key needed. The pill SHALL say only what the VM can report:

- Claude subscription: "Token saved" or "No token".
- Codex subscription: "Signed in" or "Not signed in". A sign-in in progress shows in its dialog, not here.
- An API key: "Key saved", "No key", or "Key rejected" when the VM's last check of the key was refused by the provider; "No key chosen" where no key was ever chosen for the method, so there is no version to ask the VM about.
- Any method: "Checking…", or an unknown state naming its reason, such as "Can't reach the agent VM", "Agent VM needs an update", "Agent VM busy" or "Status timed out".

A status read SHALL NOT turn a provider off or change the draft.

The card SHALL offer "Check again" only while the pill reports a check that failed. A known answer, a refused key included, offers none. On a profile with no agent VM the status cannot say whether the host has a key, so an API key's pill SHALL say "Host key not checked" and claim neither a key nor its absence.

#### Scenario: Opening Settings

- **GIVEN** a saved Claude token and Codex signed out
- **WHEN** Settings › Agents opens
- **THEN** Claude's pill says "Token saved", Codex's says "Not signed in", no key is asked for, and no "Not checked" state shows.

#### Scenario: VM unreachable

- **GIVEN** the agent VM is stopped
- **WHEN** the card renders
- **THEN** the pill says "Can't reach the agent VM", not "No token" or "Not signed in".

#### Scenario: Check again while the VM checks Codex

- **GIVEN** Codex's pill says "Can't reach the agent VM"
- **WHEN** the operator chooses Check again
- **THEN** the card asks the VM again and reads until the check lands, a read fails or about 15 seconds pass. Check again goes once the pill stops reporting a failed check, which includes "Checking…" before a known answer.

#### Scenario: Check again is refused

- **GIVEN** a card offering Check again
- **WHEN** the check is refused or gets no answer
- **THEN** the card says "Couldn’t check", and announces it with the reason its sign-in help gives, until the next Check again for that sign-in method, a save that changes the provider's credential, or the section closes. A status read never ends it, whatever it says.

#### Scenario: The VM checks Codex while it is signed in

- **GIVEN** Codex signed in, and the VM running its own check
- **WHEN** the card reads its status
- **THEN** the pill keeps "Signed in" with a quiet "Checking…" beside it and no Check again; once the check finishes the sign-in help says "Checked just now".

#### Scenario: A host profile's API key

- **GIVEN** the host profile and Codex set to API key
- **WHEN** the card renders
- **THEN** the pill says "Host key not checked" whether or not the worker has a key, and Save still refuses a missing one.

#### Scenario: A refused API key

- **GIVEN** Claude on with a saved API key that Anthropic now refuses
- **WHEN** the card reads its status
- **THEN** the pill says "Key rejected" with the check's time, no Check again shows, the switch stays on, and the readiness strip follows the rules for a provider that can't run

### Requirement: Each provider's status stands alone

Each provider card's status SHALL come from that provider's own answer, so one provider can be unknown while the other is known.

#### Scenario: One provider unknown

- **GIVEN** a guest whose Codex service is busy and whose Claude service answers
- **WHEN** the cards render
- **THEN** Claude's pill shows its status, and Codex's says "Agent VM busy".

### Requirement: Sign-in failures shown apart from the status

When a provider's most recently queued session, in either sign-in mode, used its subscription and its retained provider error shows the provider refused sign-in (Claude `authentication_failed`, Codex `unauthorized`, or HTTP 401), its card's credential row SHALL show a warning mark whose help button says "Last session couldn't sign in" with its time, without changing the status pill or adding a line. Missing credentials or an unreachable guest SHALL NOT show it, and a newer session that didn't fail sign-in hides it.

#### Scenario: A session that couldn't sign in

- **GIVEN** a saved Claude token, and the latest Claude subscription session failed with a sign-in failure
- **WHEN** the card renders
- **THEN** the pill still says "Token saved", the card keeps its four rows, and the credential row's warning help says "Last session couldn't sign in" with its time.

#### Scenario: Missing token or unreachable guest

- **GIVEN** the latest Claude session failed because no token was stored, or the guest couldn't be reached
- **WHEN** the card renders
- **THEN** no "Last session couldn't sign in" warning shows.

#### Scenario: A newer API-key session

- **GIVEN** a Claude subscription session refused sign-in, followed by a Claude API-key session that succeeded
- **WHEN** the card renders
- **THEN** no "Last session couldn't sign in" warning shows.

#### Scenario: Two sessions queued together

- **GIVEN** a Claude subscription session that was refused sign-in and a Claude API-key session queued at the same time
- **WHEN** the card renders
- **THEN** no "Last session couldn't sign in" warning shows.

### Requirement: Agent settings controls match the design

On Settings › Agents, every on/off setting SHALL be a switch, and the default provider SHALL be a segmented control like the sign-in choice, not radio buttons.

#### Scenario: Controls

- **GIVEN** Settings › Agents
- **WHEN** it renders
- **THEN** provider On, Tag suggestions, Web research and the deferred description settings are switches, and Default provider is a two-option segmented control.

### Requirement: Subscription sign-in in a dialog

Each provider card SHALL open the dialog for its selected sign-in method, and no dialog SHALL ask for a management key. The dialog SHALL reach credentials only through the intake API, and a fresh credential read through that API SHALL return no token or key.

- **Claude subscription token dialog:** takes the token. A shape check runs first; "Use this token" then appears only after the agent VM has checked and held it. Otherwise the dialog stays open with the reason.
- **API key dialogs:** take the key, with the same shape check, check and hold.
- **Codex dialog:** runs the ChatGPT device sign-in. "Use this sign-in" appears once the VM confirms the account and holds the sign-in.

Each dialog SHALL give the S1 step-by-step instructions for getting its credential.

#### Scenario: An API key pasted as a token

- **GIVEN** the Claude subscription token dialog
- **WHEN** the operator pastes an API key and asks for it to be checked
- **THEN** the dialog stays open with "That looks like an API key, not a subscription token", and nothing is sent

#### Scenario: Wrong management key

- **GIVEN** the Claude dialog
- **WHEN** the operator opens it and checks a token
- **THEN** the dialog has no management-key field, the check does not depend on one, and a refused check leaves the draft and the stored token unchanged

#### Scenario: The agent VM cannot take the change

- **GIVEN** the Claude dialog, and the agent VM stopped, unpaired or still on an image without held credentials
- **WHEN** the operator enters a token and asks for it to be checked
- **THEN** the dialog stays open with the reason, nothing is held or added to the draft, and the saved token is kept

#### Scenario: Token replaced elsewhere

- **GIVEN** a draft holding a checked token, and the token replaced by a save from another tab since the page loaded
- **WHEN** the operator chooses Save changes
- **THEN** the save is refused as a conflict and the page asks for a reload. Reload releases the held token and shows the other tab's token as the one in use

#### Scenario: Codex sign-in

- **GIVEN** the Codex dialog with a code shown
- **WHEN** the operator approves the code at OpenAI
- **THEN** the dialog says the sign-in succeeded, with Use this sign-in, and the card's pill keeps describing the current sign-in until the page saves

#### Scenario: Revision read

- **GIVEN** the Claude dialog
- **WHEN** it opens
- **THEN** it reads no revision and sends nothing until the operator asks for a check, and no reply to a check carries the token

#### Scenario: Device code from status

- **GIVEN** a Codex sign-in the server has already remembered as started
- **WHEN** the dialog shows the device code
- **THEN** the code comes from the following status read, and the remembered start response contains no user code

#### Scenario: Device code stays out of the cache

- **GIVEN** the Codex dialog polling a sign-in
- **WHEN** a status result that includes the device code is stored for the poll
- **THEN** the cached seed and the cached poll result have no user code, including before the next poll resolves, and the code on screen is held only by the dialog

#### Scenario: A newer token typed while a check runs

- **GIVEN** the Claude dialog checking one token
- **WHEN** the operator replaces the text with another token before the check answers
- **THEN** Use this token is not offered for the first token, and the dialog asks for the new text to be checked

### Requirement: Closing a sign-in dialog drops its work

Closing a sign-in dialog SHALL stop its polling, cancel queued requests that have not been sent, and release any credential it checked but did not add to the draft. A response that arrives after the close SHALL change no dialog, including one opened since, and SHALL NOT change the draft. Closing the Codex dialog SHALL ask the intake API once to cancel a login still pending, and SHALL resend nothing after it closes: a login the cancel missed is replaced by the next sign-in, as shared-vm-execution requires. When such a late response carries a hold, the browser SHALL release that hold once, on receiving it, whether or not a dialog is open; a hold whose response never arrives is left to its one-hour expiry. A credential already added to the draft SHALL stay held until the page saves or discards.

#### Scenario: Closing during a request

- **GIVEN** the Codex dialog polling a sign-in
- **WHEN** the operator closes it and opens it again
- **THEN** one cancel is sent for the old login, and the new dialog starts and shows only its own sign-in, whether or not the cancel arrived. A later answer to the old dialog's requests changes neither the new dialog nor the draft, and a hold it carries is released once

#### Scenario: A poll completes the sign-in as the dialog closes

- **GIVEN** the Codex dialog with a poll in flight, and the operator has just approved the code
- **WHEN** the operator closes the dialog and the poll then answers with a held sign-in, with or without the dialog opened again in between
- **THEN** that hold is released once, the draft is unchanged and no open dialog shows it; had the answer been lost, nothing more is sent and the hold expires after an hour

#### Scenario: Closing after a check, before Use

- **GIVEN** the Claude API key dialog with a key checked and held
- **WHEN** the operator closes it without choosing Use this key
- **THEN** the held key is released and the draft is unchanged

#### Scenario: Closing a second check keeps the first

- **GIVEN** a draft holding Claude key A from an earlier Use
- **WHEN** the operator opens the dialog again, checks key B and closes without choosing Use
- **THEN** only B's hold is released, the draft still holds A, and Save commits A

### Requirement: One searchable model picker

Each step's provider and model SHALL be chosen with one searchable dropdown, the same component as Capture's batch settings pickers, listing Default and every model of both providers grouped by provider and searchable by name or ID. Picking a model picks its provider. Each provider card's Default model SHALL use the same picker, listing only that provider's models.

#### Scenario: Search and pick

- **GIVEN** Claude and Codex both on
- **WHEN** the operator opens Research's picker and types "son"
- **THEN** Claude's Sonnet is offered under Claude, and picking it sets Research to Claude with that model in the draft, saved by the page Save.

#### Scenario: A provider's default model

- **GIVEN** the Codex card
- **WHEN** the operator opens its Default model
- **THEN** the same searchable picker as Capture's batch settings opens, listing only Codex's models plus an exact-ID option, and picking one changes the draft, saved by the page Save.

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

### Requirement: Instructions for each step

Each agent step in "Provider and model per step" (Examine, Research and Images) SHALL have optional instructions of at most 1,000 characters, counted as typed characters, edited in the page draft and saved by the page Save, with Discard. The count SHALL turn amber from 900. Typing SHALL stop at 1,000, and a paste SHALL be cut there with a message. Saving the page with an empty box SHALL remove them. "Instructions for every new batch" SHALL stay as it is.

#### Scenario: Empty step

- **GIVEN** Examine has no instructions
- **WHEN** the step rows render
- **THEN** Examine shows one quiet "Instructions for Examine" button, which opens an empty box with focus in it.

#### Scenario: Save instructions for one step

- **GIVEN** the operator types "Open the manufacturer's own datasheet before any distributor page." into Research's box
- **WHEN** they choose the page's Save changes
- **THEN** the text is saved with the settings revision check, and the box shows it with "Read by new Research sessions, after the app's own rules." and a count of 66 / 1,000.

#### Scenario: Paste past the limit

- **GIVEN** Images' box holding 950 characters
- **WHEN** the operator pastes 200 more
- **THEN** the box holds the first 1,000, the count reads 1,000 / 1,000 in amber, and "1,000 characters is the most a step can hold. The pasted text was cut at 1,000." is announced.

#### Scenario: Too long from another client

- **GIVEN** a settings save carrying 1,001 characters for Research
- **WHEN** it reaches the server
- **THEN** it is refused as invalid agent settings, and nothing is saved.

#### Scenario: Clear the instructions

- **GIVEN** Research has saved instructions
- **WHEN** the operator empties the box and saves the page
- **THEN** Research has no instructions, and its row shows the "Instructions for Research" button again.

### Requirement: Models listed from each provider

Each model picker SHALL list the models the provider offers for its current sign-in (for Codex with an API key, Codex's built-in catalogue marked by the key), read with the read's time and a CLI read's version, each shown by name with its exact ID and found by either. Aliases SHALL be folded into the model they stand for, and hidden models left out. Claude models of major version 4 or lower, or below Claude's newest listed major version, SHALL sit in a collapsed "Older models" group.

#### Scenario: Claude's models by name

- **GIVEN** Claude signed in with a subscription in the agent VM and a catalogue read at 09:12
- **WHEN** the operator opens Research's picker and types "son"
- **THEN** Claude lists "Sonnet 5.5" with `claude-sonnet-5-5` and "Sonnet 5" with `claude-sonnet-5`, the collapsed Older models group holds "Sonnet 4.6", and the card says "13 models · read from Anthropic’s models API in the agent VM today 09:12".

#### Scenario: Only older models listed

- **GIVEN** a Claude list holding only 4.x models
- **WHEN** a Claude picker opens
- **THEN** they all sit in the collapsed Older models group.

#### Scenario: Codex with an API key

- **GIVEN** Codex signed in with an API key whose models list includes only some of the catalogue built into the Codex version
- **WHEN** a Codex picker opens
- **THEN** it lists the built-in catalogue, and each model the key can't use says so and can still be chosen.

#### Scenario: An exact ID still works

- **GIVEN** a model the list doesn't include
- **WHEN** the operator types its exact ID
- **THEN** the picker still offers "Use “…” with Claude" after the model ID check, as before.

### Requirement: Model list states

Before a provider's first read lands, its picker SHALL show "Reading <provider>'s models…" and keep the saved choice by its ID. A failed read SHALL keep the last list with its time, an amber note in the list and "Try again". After a sign-in change, until a list read under it lands, the earlier list SHALL be marked as from an earlier sign-in and raise no warnings. With no read stored, the built-in list SHALL show, marked "Built-in list, may be out of date", with Effort offering no new level. On the agent VM, while the draft chooses a checked credential whose check listed models, the provider's pickers SHALL show that list, marked as read when the credential was checked, and a page save that adopts it SHALL make that list the new credential's current list from the save's commit, so the page's next catalogue answer shows it without waiting for a read. When the draft changes a provider's credential or method without such a list, the list shown SHALL be marked as from an earlier sign-in, raise no warnings and say the list is read after the save.

#### Scenario: First read

- **GIVEN** Codex signed in just now and no list stored
- **WHEN** a Codex picker opens
- **THEN** it says "Reading Codex's models…", shows the saved model by its ID, Effort keeps its saved value and waits for the list, and a typed exact ID is still accepted.

#### Scenario: Read failed

- **GIVEN** Claude's list read yesterday at 16:40 and today's read failed
- **WHEN** a Claude picker opens
- **THEN** it lists yesterday's models with "Couldn't read Claude's models just now. Showing the list from yesterday 16:40." and Try again, and no page banner shows.

#### Scenario: After a sign-in change

- **GIVEN** Claude's list read under one token, and a new token saved by the page Save whose check listed no models
- **WHEN** a Claude picker or a Processing step page is open, or opens, before a read under the new token lands, or after that read failed
- **THEN** it marks the earlier list as from an earlier sign-in with its time, shows no "Not offered" or "Not accepted" warning, once the bar has confirmed the save, that view never shows a list read under the old token as current, other visible views stop doing so at their next refresh, within about 60 seconds, a hidden view when it is shown again, and all of them update without a reload once the new list lands.

#### Scenario: A checked key's list before Save

- **GIVEN** a new Claude API key checked in its dialog, whose check listed 14 models, added to the draft and not yet saved
- **WHEN** a Claude picker or the card's model popover opens
- **THEN** it lists those 14 models with "Read when the key was checked" and the check time, keeps the saved and drafted model, marks a drafted model the list lacks as that requirement says, and offers no Read again

#### Scenario: Saved with its checked list

- **GIVEN** a new Claude token checked with a listed model list and in the draft
- **WHEN** the page save adopts it
- **THEN** from the save's commit the token's version has that list as current, the page's next catalogue answer, requested at once, shows it, not as from an earlier sign-in, and the read the save requests later replaces it

#### Scenario: A sign-in with no list before Save

- **GIVEN** a new ChatGPT sign-in or Codex API key checked in its dialog and in the draft, or a replacement Claude token held by shape only
- **WHEN** a picker for that provider opens before the page is saved
- **THEN** it shows the saved credential's list marked as from an earlier sign-in, with no "Not offered" or "Not accepted" warning and "The list for <method> is read after you save."

#### Scenario: The list couldn't be marked

- **GIVEN** a new Claude token in a page save, whose check listed no models
- **WHEN** the save's settings transaction commits
- **THEN** Claude's list shows as from an earlier sign-in from that commit on, because it was read with a token that is no longer in use, so no separate request can fail to mark it. It stays so until a list read with the new token lands. A save that changes no credential marks nothing, and a ChatGPT sign-in or sign-out in a save marks Codex's list the same way.

#### Scenario: Sign-in changed outside the app

- **GIVEN** the Codex sign-in changed in the agent VM by one of today's commands, before PR-D removes them, while no page save has chosen a sign-in
- **WHEN** a Codex picker opens before a list is read with the new sign-in
- **THEN** it shows the earlier sign-in's list marked as from an earlier sign-in, because no list exists for the new version yet, and the worker reads one on its next schedule.

#### Scenario: Check again

- **GIVEN** Claude's list read this morning, a credential in use for the sign-in method the card shows, and a status check that failed
- **WHEN** the operator chooses Check again on the Claude card and the server accepts the check
- **THEN** Claude's list is read again and the card's read time updates when it lands.

#### Scenario: Read again is refused

- **GIVEN** a list with Read again, on a card or in an open picker
- **WHEN** the operator chooses it and the read doesn't start
- **THEN** "Couldn’t start the read" is announced with its reason and shown on the card and beside the action, and the list shown stays, until the next try, a save that changes the provider's sign-in, or the section closes. A list read again never ends it, whatever it says.

#### Scenario: Never read

- **GIVEN** no list ever stored for Claude and the read failing
- **WHEN** a Claude picker opens
- **THEN** it lists the built-in models marked "Built-in list, may be out of date", and Effort offers only Default and a saved level.

### Requirement: A provider that lists no models for its sign-in

When the provider lists no models for its sign-in, as the pinned Claude CLI doesn't for a setup token when Anthropic's models endpoint refuses subscription tokens, the built-in list SHALL show with that reason and a pointer to typing an exact ID, with Effort offering no level beyond Default and a saved one, and SHALL be read again only on the normal schedule or on request.

#### Scenario: Claude signed in with a setup token

- **GIVEN** Claude's subscription signed in in the agent VM with a setup token, Anthropic's models endpoint refusing subscription tokens, and the last read falling back to the CLI, which answered only its aliases
- **WHEN** a Claude picker opens or the Claude card shows
- **THEN** the picker lists the built-in models with "Claude doesn’t list models for a setup token. Type an exact ID to use another model.", the card says "Built-in list · Claude doesn’t list models for a setup token", Effort offers Default and keeps a saved level without offering others, a typed exact ID is accepted, and no read is retried before the 12-hour schedule unless Check again or a sign-in change asks for one.

#### Scenario: A full list after a setup-token read

- **GIVEN** Claude's last read recorded as listing no models for a setup token
- **WHEN** a later read returns models by their exact IDs
- **THEN** that list is stored and shown as current.

#### Scenario: A setup token listed by Anthropic

- **GIVEN** Claude's subscription signed in in the agent VM with a setup token, and Anthropic's models endpoint answering it
- **WHEN** a Claude picker opens or the Claude card shows
- **THEN** the picker lists Claude's models by exact ID with the effort levels each accepts, the card says how many and that they were read from Anthropic’s models API in the agent VM, and no setup-token notice shows.

### Requirement: A saved model no longer offered

A saved model the provider's current list doesn't offer SHALL stay selected and never be changed by the app. It SHALL be listed first in a "Saved, not offered" group, with a warning under its row that new sessions will try it and fail if the provider refuses it. A saved effort the chosen model doesn't accept SHALL stay saved, with its own warning.

#### Scenario: Model dropped by the provider

- **GIVEN** Images saved with `claude-opus-4-6` and a new read that no longer lists it
- **WHEN** Settings › Agents opens
- **THEN** Images still shows Opus 4.6 with "Not offered: Claude no longer lists claude-opus-4-6. New Images sessions will try it and fail if Claude refuses it. Pick another model.", and the setting is unchanged.

#### Scenario: Effort no longer accepted

- **GIVEN** Images saved with Opus 4.6 at Extra high, which the new list says Opus 4.6 doesn't accept
- **WHEN** the row renders
- **THEN** Effort still shows Extra high, with "Not accepted: Opus 4.6 takes no “Extra high”."

### Requirement: Effort beside every model picker

Every model picker in Settings › Agents SHALL have an Effort select beside it, listing Default and the levels the chosen model accepts in the provider's order. Default SHALL send no effort; where the provider names its default level, Default SHALL name it ("Default · Low"). A model with no levels and no saved effort SHALL show a disabled "No effort levels". Picking a model that the current sign-in's list says lacks the chosen level SHALL set Effort to Default and say so under the row.

#### Scenario: Pick a level

- **GIVEN** Research on Codex GPT-6.2-Sol, whose levels are Low, Medium, High, Extra high, Max and Ultra and whose default is Low
- **WHEN** the operator opens Research's Effort
- **THEN** it lists "Default · Low" and those six levels, and choosing High changes the draft, saved with the other edits by the page Save.

#### Scenario: Claude's default

- **GIVEN** a Claude model with levels
- **WHEN** its Effort opens
- **THEN** its first entry reads "Default", since Claude doesn't name its default level.

#### Scenario: New model lacks the level

- **GIVEN** Images at Max on a model that accepts Max
- **WHEN** the operator picks a model whose levels, in a list read under the current sign-in, stop at High
- **THEN** Effort becomes Default, "Effort set to Default: <model> has no Max." shows under the row, and both are saved together by the page Save.

#### Scenario: Effort support unknown

- **GIVEN** Images at Max
- **WHEN** the operator types an exact ID, or picks a model from the built-in list or from a list read under an earlier sign-in
- **THEN** Effort stays at Max and is saved with the new model, since nothing current says the model lacks it.

#### Scenario: Model without levels

- **GIVEN** a model that a list read under the current sign-in says has no effort levels
- **WHEN** it is chosen
- **THEN** Effort is disabled, reads "No effort levels" and is saved as Default.

#### Scenario: A provider's default model and effort

- **GIVEN** the Claude provider card
- **WHEN** the operator picks Opus 5.5 and High under "Default model and effort"
- **THEN** both are saved, and steps on Default run Claude's default model at High.

### Requirement: Agent settings save with one page Save

Settings › Agents SHALL edit one draft of every agent setting and send nothing until Save. While the draft differs from the saved settings, a bar pinned to the window's bottom SHALL count and name the changes and offer Discard and "Save changes", and each changed field SHALL be marked. Save SHALL send the whole page and its held credential changes as one save under the loaded revision. Discard SHALL restore the saved settings and release held credentials.

#### Scenario: Several changes, one save

- **GIVEN** the saved settings, with sessions at once 3 and Research on Default
- **WHEN** the operator raises sessions at once to 5, sets Research to Codex GPT-6.2-Sol, edits the new-batch instructions and chooses Save changes
- **THEN** nothing is sent before Save. One save carries all three changes under the loaded revision, the bar shows Saving… and then disappears, and the page shows the newly saved settings.

#### Scenario: Discard

- **GIVEN** a draft with a changed step model and a checked new Claude key held on the agent VM
- **WHEN** the operator chooses Discard
- **THEN** every field shows the saved value, the held key is released, the bar disappears, and nothing is saved

#### Scenario: Pause all stays immediate

- **GIVEN** a draft with unsaved changes
- **WHEN** the operator chooses Pause all agents
- **THEN** the pause is sent at once through the existing command, and the draft and its bar are unchanged

#### Scenario: Other Settings pages

- **GIVEN** Settings › InvenTree
- **WHEN** the operator changes a setting there
- **THEN** it saves on its own as before, with no page Save bar

#### Scenario: Save with nothing changed

- **GIVEN** a draft equal to the saved settings
- **WHEN** Settings › Agents renders
- **THEN** no Save bar shows and no field is marked changed

#### Scenario: A change back to the saved value

- **GIVEN** a draft where only Research was changed
- **WHEN** the operator sets Research back to its saved choice
- **THEN** the field loses its mark and, with no other change, the bar disappears

### Requirement: Save refuses an invalid agent settings page

Save SHALL check the page as it would be after the save, counting held credentials as in place, and refuse it, sending nothing, when no provider is on, an on provider lacks a credential for its sign-in method or a valid default model, the default provider is off, a step names an off provider, or a field breaks its limit. Each problem SHALL be marked where it is. The intake server SHALL refuse the same saves. Facts found after a save SHALL NOT block saving.

#### Scenario: Three problems

- **GIVEN** a draft with Claude switched to API key with no key added, and Codex, still the default provider and Research's provider, turned off
- **WHEN** the operator chooses Save changes
- **THEN** nothing is sent. The bar says "Can't save: 3 problems". Claude's credential row says it's on but has no key, the default provider says Codex is off, and Research says Codex is off. Show first problem scrolls to Claude's card, and all edits stay.

#### Scenario: No provider on

- **GIVEN** Codex off
- **WHEN** the operator turns Claude off and chooses Save changes
- **THEN** Save is refused with "Turn on at least one provider", and nothing is sent

#### Scenario: A removal leaves a provider without a credential

- **GIVEN** Claude on with Subscription and a saved token
- **WHEN** the operator removes the token, adds no other, and chooses Save changes
- **THEN** Save is refused on Claude's credential row, and the token stays in place

#### Scenario: Server refuses an invalid save

- **GIVEN** a client that sends a save with every provider off
- **WHEN** it reaches the intake server
- **THEN** the server refuses it as invalid agent settings, and neither the settings nor any credential changes

#### Scenario: A refused key found later

- **GIVEN** Claude on with an API key that a later status check refused
- **WHEN** the operator changes sessions at once and saves
- **THEN** the save succeeds, and Claude's card keeps its "Key rejected" warning

#### Scenario: Fresh setup

- **GIVEN** no saved agent settings and no credentials
- **WHEN** the operator writes new-batch instructions and chooses Save changes
- **THEN** Save is refused because no provider is on. Once they turn Claude on, sign in and save again, the instructions, the provider and the sign-in all save together.

#### Scenario: Host profile key from the worker environment

- **GIVEN** the host profile, Claude on with an API key set in the worker environment, and no hold
- **WHEN** the operator changes new-batch instructions and chooses Save changes
- **THEN** the save succeeds, because the key's presence counts without the key leaving the worker. With no key set there, Save is refused for Claude's missing key.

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

### Requirement: Agent settings saves report their outcome

A save SHALL change the settings and every credential in it, or none of them. A conflict SHALL be reported as settings changed elsewhere and SHALL NOT be merged. The Save bar SHALL report a failure with nothing changed by offering Try again; and an undecided outcome by offering Try again, which settles that same save and never sends a second one, or Reload once the outcome can no longer be proven.

#### Scenario: Changed in another tab

- **GIVEN** this tab's draft changes Research and sessions at once, and another tab has since saved a different sessions at once
- **WHEN** this tab chooses Save changes
- **THEN** nothing is saved. The page says the settings were changed in another tab or window, keeps this tab's two edits on screen with Save disabled, and offers Reload.

#### Scenario: Saved while the agent VM is offline

- **GIVEN** a draft with a checked new Claude key, and the agent VM stopped since the check
- **WHEN** the operator saves
- **THEN** the save succeeds without reaching the agent VM, and sessions use the new key once the VM is back

#### Scenario: Outcome no longer provable

- **GIVEN** a save whose commit answer was lost, and whose receipt has since been pruned
- **WHEN** the operator chooses Try again
- **THEN** the bar says the outcome can no longer be confirmed and offers Reload, which shows the saved settings; no save is sent again

#### Scenario: Outcome unknown

- **GIVEN** a save whose settings commit answer was lost
- **WHEN** the save's time runs out
- **THEN** the bar says the save couldn't be confirmed and offers Try again. Try again sends the same save ID: a save that committed is answered as saved, one that didn't runs once, and the page then shows the outcome.

### Requirement: Settings changed elsewhere ask for a reload

When the agent settings are saved elsewhere, a page with nothing unsaved SHALL show them without a message. A page with unsaved changes SHALL say so, disable Save, keep the operator's values and offer Reload, which discards the draft and releases its holds. The page SHALL learn of the change from the live connection, and a Save sent before then SHALL be refused. The page's own save SHALL account only for the revision its answer or receipt names, and SHALL NOT be reported as a change elsewhere.

#### Scenario: Another tab saves while this one has nothing unsaved

- **GIVEN** two tabs on Settings › Agents, this one with no unsaved changes
- **WHEN** the other tab saves a different sessions at once
- **THEN** this tab shows the new value without a message and without the operator acting

#### Scenario: Another tab saves while this one has unsaved changes

- **GIVEN** this tab's draft changes Research and holds a checked new Claude key
- **WHEN** the other tab saves
- **THEN** this tab says "These settings were changed in another tab or window. Reload to continue.", Save is disabled with that reason, and both edits stay on screen
- **WHEN** the operator chooses Reload
- **THEN** the held key is released and the page shows the other tab's settings with nothing unsaved

#### Scenario: The notice does not arrive

- **GIVEN** this tab's live connection is down, and another tab has saved
- **WHEN** the operator chooses Save changes
- **THEN** the save is refused as a conflict, nothing is saved, and the page reaches the same message with Reload

#### Scenario: The page's own save

- **GIVEN** a save from this tab whose answer was lost, and no save from anywhere else since
- **WHEN** Try again settles it as saved
- **THEN** the page shows the saved settings with nothing unsaved, and says nothing about a change elsewhere

#### Scenario: A newer read while the page's own save is unsettled

- **GIVEN** a save from this tab whose answer was lost, and a later save from another tab
- **WHEN** the settings read shows the later revision before Try again is chosen
- **THEN** the page still shows its save as unsettled and says nothing about a change elsewhere until that save is settled

#### Scenario: Another save follows the page's own unsettled save

- **GIVEN** a save from this tab whose answer was lost, an edit made in this tab since, and a later save from another tab
- **WHEN** Try again settles this tab's save at its own revision and the settings read shows the later one
- **THEN** the edit stays on screen, Save is disabled, and the page says the settings were changed elsewhere and offers Reload

### Requirement: Each credential is shown one way across the page

For each provider and sign-in method, the pill, the credential button, the unsaved note, the dialogs, the Save bar and the leave prompt SHALL agree on whether a credential is in place, whether the draft changes it, and whether its status is still being read. After a save changes a credential, its button SHALL wait for a status read newer than the save. A change only in the draft SHALL be removable without discarding other edits.

#### Scenario: After a saved sign-out

- **GIVEN** a save that signed Codex out has been confirmed, and the status read after it has not landed
- **WHEN** the operator looks at the Codex card
- **THEN** the pill says it is checking, the button offers nothing and says why, and once the read lands it offers Sign in

#### Scenario: A first sign-in only drafted

- **GIVEN** no ChatGPT sign-in in place, a draft holding a new one, and one other unsaved edit
- **WHEN** the operator removes the unsaved sign-in in its dialog
- **THEN** its hold is released, no sign-out is drafted, and the other edit is still unsaved

### Requirement: Leaving Settings › Agents with unsaved changes

While the page holds unsaved changes, leaving it within the app SHALL ask "Discard N unsaved changes?", naming held credentials that will be thrown away, with Keep editing and Discard and leave. Reloading or closing the tab SHALL show the browser's leave prompt.

#### Scenario: Leaving with a held key

- **GIVEN** three unsaved changes, one of them a checked new Claude key
- **WHEN** the operator follows a link to a batch
- **THEN** the prompt says Claude's checked new key will be thrown away too. Keep editing stays with every edit kept, and Discard and leave releases the held key and navigates.

### Requirement: Off providers stay chosen until the operator changes them

Turning a provider off SHALL change nothing else. Steps set to its models SHALL keep their choice, marked as using a provider that is off. The step picker SHALL still list that provider's models, greyed. The default provider control SHALL grey out providers that are off without changing its value. While the default provider is off, a prominent warning SHALL say so beside the control. Only the operator SHALL turn a provider off; a status check, a refused credential or a failed session SHALL NOT.

#### Scenario: Turning the default provider off

- **GIVEN** Codex is the default provider and Research uses a Codex model
- **WHEN** the operator turns Codex off
- **THEN** the default provider still reads Codex, with a warning that Codex is off. Research keeps its Codex choice with "Codex is off. Choose another model or turn Codex on.", and Save refuses until both are fixed.

#### Scenario: A failed check doesn't turn a provider off

- **GIVEN** Claude on, and its status check finds its key refused
- **WHEN** the card renders
- **THEN** the switch stays on, the card warns that the key was refused, and nothing is saved

### Requirement: Provider cards keep a fixed height

Both provider cards SHALL have the same height. Each card SHALL show four fixed rows in every state, whether on, off, changed, refused, failed or unknown:

- a header holding the name, the state pill and the On switch, with the same height in every state;
- the sign-in method;
- the credential, with its action;
- the default model and effort.

Explanations, failure details and the model-list source SHALL sit behind help buttons in their rows, not in extra lines.

#### Scenario: Off and failing

- **GIVEN** Claude on with a check that failed and Codex off with a held sign-out
- **WHEN** the cards render side by side
- **THEN** both cards and both headers have the same height, and the failure and the sign-out note sit in the credential rows

#### Scenario: A narrow card

- **GIVEN** a card too narrow for its status pill or for its credential row's notes
- **WHEN** the card renders
- **THEN** each row keeps its height by cutting short what does not fit, a save's refusal is the first note and shows whole, and the sign-in help repeats the status and the other notes in full

### Requirement: Agent readiness strip on every page

Every page SHALL show a strip under the masthead when no provider can run agents, or when the default provider is on but can't run, so Default steps will fail. A provider can't run when it is off, its credential is missing, signed out or refused by a check, or a turn using that same credential couldn't sign in. An unreadable status SHALL NOT count. The strip SHALL name the provider, link to Settings › Agents › Providers and clear with its reason.

#### Scenario: The only provider's key is refused

- **GIVEN** Claude is the only provider on, and its key was refused at the last check
- **WHEN** the operator opens any batch
- **THEN** the strip says no provider can run agents, names Claude's refused key, and links to the Providers settings

#### Scenario: The default provider can't run

- **GIVEN** Claude is the default provider, its last session couldn't sign in, and Codex is on and signed in
- **WHEN** any page renders
- **THEN** the strip says Claude, the default provider, can't run agents and steps set to Default will fail. Steps set to Codex still run.

#### Scenario: Status unreadable

- **GIVEN** the agent VM is unreachable
- **WHEN** any page renders
- **THEN** no readiness strip shows for that reason alone

#### Scenario: A saved replacement clears the strip

- **GIVEN** the strip showing that Claude, the only provider on, couldn't sign in at its last session
- **WHEN** the operator saves a checked replacement token
- **THEN** the strip clears after the save, before another Claude session runs, and the card may still show the earlier session's sign-in failure

#### Scenario: A refusal on another credential

- **GIVEN** Claude's subscription refused at its last turn, and the operator switching Claude to an API key that was saved before that turn
- **WHEN** the page saves
- **THEN** the strip doesn't blame the key for the subscription's refusal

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
- **THEN** the answer leaves that out, as the tab's read level asks, and the tab reads it as before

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

### Requirement: Settings decide doubtful values

Settings › Agents SHALL offer what an Examine value at Low confidence does, provisional (the default) or holding, and which of quantity, packaging, date code and condition are important (quantity by default). MPN and manufacturer SHALL be shown as always important, and quantity SHALL be described as holding approval only. Both settings SHALL save with the rest of the page, and a saved change SHALL change every value's outcome when it is next read.

#### Scenario: Low values hold

- **GIVEN** a lot whose condition is Low, asked, while condition is important
- **WHEN** the operator sets Low values to holding and saves
- **THEN** the condition holds the lot's approval until the question is answered

#### Scenario: Identity cannot be made unimportant

- **GIVEN** Settings › Agents
- **WHEN** the operator looks at the important fields
- **THEN** MPN and manufacturer are shown as always important, with no control to change them
