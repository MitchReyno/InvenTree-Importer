## ADDED Requirements

### Requirement: An override keeps the agent's facts current

An override SHALL leave the agent's quantity, packaging, date code and condition current. An operator's MPN or manufacturer edit SHALL stale Examine's identity as before, and a Match decision SHALL leave it current.

#### Scenario: A quantity override and an MPN edit

- **GIVEN** a lot with the lead's current facts and identity
- **WHEN** the operator sets a different quantity, and later a different MPN
- **THEN** the facts stay current after the quantity edit, and the identity goes stale after the MPN edit, with an `override` notice for each

### Requirement: Overrides are judged when values are written

Overrides SHALL be judged by each write that changes a value the field model reads, and by preparation, both before and after that write's own stale rows. Staleness alone SHALL NOT send an override. An override exposed by staleness outside a write SHALL be told at the lot's next such write or at preparation, whichever comes first.

#### Scenario: An exposed manufacturer

- **GIVEN** a lot whose operator manufacturer came from a Match decision, Research's catalogue manufacturer selected and told, and the lead's different manufacturer behind it
- **WHEN** evidence removal makes Research's output stale and the operator then prepares the lot
- **THEN** no override is sent when the output goes stale, and the lead gets one `override` notice at preparation, before the plan is derived

#### Scenario: A write exposes a manufacturer

- **GIVEN** the same lot, with Research's output relying on its quantity
- **WHEN** the operator edits the quantity, which makes Research's output stale
- **THEN** the lead gets one `override` notice for its manufacturer in that write

### Requirement: The session that gave a value is told when the operator replaces it

When the operator's value for a lot's MPN, manufacturer, quantity, packaging, date code or condition differs from the agent's value, or the agent could not determine the field, the session whose output gave the agent's value SHALL get an `override` notice naming both values and whether the operator edited, answered or decided through Match. The operator's value SHALL stand.

#### Scenario: A quantity edit in Review

- **GIVEN** the lead gave lot A a quantity of 500 at Low
- **WHEN** the operator sets lot A's quantity to 480 in Review
- **THEN** the lead gets one `override` notice for lot A's quantity, from 500 to 480, edited by the operator, and lot A's facts stay current

#### Scenario: An answer for a field the agent could not determine

- **GIVEN** the lead could not determine lot A's date code, and its question is shown
- **WHEN** the operator answers 2318
- **THEN** the lead gets one `override` notice for lot A's date code, from not determined to 2318, answered by the operator

#### Scenario: A confirmation tells nothing

- **GIVEN** the lead gave lot A a quantity of 500 at Low
- **WHEN** the operator keeps 500 in the question, or confirms it in Review
- **THEN** no `override` notice is sent

#### Scenario: An MPN from Research

- **GIVEN** lot A's selected MPN came from a Research amendment, and the lead's identity gave another
- **WHEN** the operator confirms a different MPN in Review
- **THEN** the Research session serving lot A gets the `override` notice for the MPN, and the lead does not

#### Scenario: The session has ended

- **GIVEN** the lead that gave lot A's quantity was cancelled
- **WHEN** the operator sets lot A's quantity to 480
- **THEN** the edit is applied and no notice is sent

### Requirement: An override names only what was published and what was sent

An `override` notice SHALL name a value only as the told session's own output gave it for that lot, and the operator's value only as they gave it. Another lot's value and a detail a merge left undecided SHALL NOT be told. Where the lot's InvenTree Part lists several manufacturer Parts, a value one of them has SHALL NOT be told as replaced, nor one of their several values as the operator's. A part number or manufacturer that Match compares as the same SHALL NOT be an override.

#### Scenario: Two lots on one Part

- **GIVEN** the lead named an MPN for lot A and none for lot B
- **WHEN** the operator starts one Part for both lots with another MPN
- **THEN** the lead's `override` notice names lot A alone

#### Scenario: Merged lots that disagree

- **GIVEN** lots A and B with different packaging set by the operator
- **WHEN** the operator merges them and the lead publishes the merged lot's packaging
- **THEN** no `override` notice is sent for its packaging

#### Scenario: A Part that lists several manufacturer Parts

- **GIVEN** a lot named LM358 from ST, and an InvenTree Part named LM358 that lists LM358AP from Texas Instruments and LM358DT from ST
- **WHEN** the operator adds the lot's stock to that Part
- **THEN** no `override` notice is sent, nor when the lead later publishes it as LM358AP from Texas Instruments

#### Scenario: A manufacturer whose name starts another's

- **GIVEN** the lead named Vishay as the manufacturer, and the batch holds the company Vishay Dale
- **WHEN** the operator confirms Lite-On
- **THEN** the lead is told Lite-On replaced Vishay

### Requirement: An override is told once for each pair of values

An `override` notice SHALL be sent once for each session, lot, field and pair of agent and operator values, however many writes, retries or republishes reach it, and one write SHALL give each session at most one override item and one value item for each time it works out notices, apart from the parts of a long item. A session that publishes the same value again after its notice SHALL NOT be told again, and a new value on either side SHALL be told once.

#### Scenario: The lead publishes the same value again

- **GIVEN** the lead was told that the operator's 480 replaced its 500 for lot A
- **WHEN** the lead publishes lot A's facts again with 500, and later with 470
- **THEN** the first publish sends nothing, and the second sends one `override` notice from 470 to 480

#### Scenario: A batch default overrides many lots

- **GIVEN** the lead gave 20 lots a packaging of "bag"
- **WHEN** the operator sets the batch's default packaging to a reel, which those lots inherit
- **THEN** the lead gets one item naming the 20 overrides

#### Scenario: The operator changes the value back

- **GIVEN** the same notice
- **WHEN** the operator sets lot A's quantity back to 500
- **THEN** no `override` notice is sent, since the operator's value is the agent's

### Requirement: Override and value notices wait for a quiet period before waking a session

An idle session SHALL be woken by `override` and `value` notices, which include every part of them and the stale outputs they name, only once the newest of them on any lot it holds was written a minute ago, or the oldest five minutes ago. A turn ending with only such notices pending SHALL NOT queue the session sooner. Any other pending item SHALL wake it as before and deliver them with it. A running session SHALL receive them during its turn, and its tool results SHALL count them as pending.

#### Scenario: Several edits in Review

- **GIVEN** a finished lead
- **WHEN** the operator overrides three lots' quantities over 40 seconds
- **THEN** the lead is resumed once, a minute after the third edit, and receives the three notices in that turn

#### Scenario: Edits to several lots of one session

- **GIVEN** a finished session holding lots A and B, with a notice on lot A a minute old
- **WHEN** a notice on lot B is 20 seconds old
- **THEN** the session is not resumed until lot B's is a minute old, or lot A's five

#### Scenario: Edits without a pause

- **GIVEN** a finished lead
- **WHEN** the operator overrides a lot's quantity every 30 seconds
- **THEN** the lead is resumed five minutes after the first notice, with every notice pending then

#### Scenario: A chat wakes at once

- **GIVEN** a finished lead with an `override` notice pending for 10 seconds
- **WHEN** the operator sends it a chat message
- **THEN** the lead is resumed at once and receives both

#### Scenario: A value notice naming stale outputs

- **GIVEN** a finished Research session with an output naming lot A's packaging
- **WHEN** the operator changes lot A's packaging
- **THEN** the session's `value` notice, which names the stale output, does not wake it until a minute later

#### Scenario: Processing shows a session waiting for notices to settle

- **GIVEN** a finished lead whose only pending item is an `override` notice 20 seconds old
- **WHEN** the operator opens Processing
- **THEN** the lead shows as waiting for notices to settle, not as owing nothing

#### Scenario: A running session

- **GIVEN** a lead in the middle of a turn
- **WHEN** the operator overrides a lot's quantity
- **THEN** the lead receives the `override` notice during that turn

#### Scenario: A notice after the turn's last tool call

- **GIVEN** a lead whose turn has made its last tool call
- **WHEN** the operator overrides a lot's quantity, and the turn then ends
- **THEN** the lead is not queued at once, and is resumed a minute after the notice

### Requirement: A steered item is acknowledged only once the agent could see it

An inbox item steered into a running turn SHALL count as acknowledged only once the agent could see it: the provider showed it to the model in that turn, or a later tool call or `read_inbox` in that turn followed it. An item the provider accepted but never showed SHALL stay pending and be given again.

#### Scenario: An override steered mid-turn

- **GIVEN** a lead in a turn, about to call a tool
- **WHEN** the operator overrides a lot's quantity
- **THEN** the notice is steered into the turn, the lead sees it after its next tool result, and it is acknowledged when the turn finishes

#### Scenario: An item accepted as the turn ends

- **GIVEN** a lead whose turn has made its last tool call
- **WHEN** an override is accepted by the provider and the turn ends without showing it to the model
- **THEN** the item stays pending and reaches the lead on its next turn

### Requirement: Notices invite a response

An `override` or `value` notice SHALL tell the session that it may ask a question that blocks approval, suggest other changes, or flag a problem the change causes elsewhere in the lot, and how.

#### Scenario: The notice's wording

- **GIVEN** the operator overrides a lot's packaging
- **WHEN** the lead reads the `override` notice
- **THEN** its reason names the `ask` tool's approval flag and the `flag` tool's suggestion and problem

### Requirement: A session can ask a question that blocks approval

A `/7` session SHALL be able to mark a question about a live lot it works on as blocking approval: a lot session its own lots, the Examine lead any live lot of its batch. While such a question is open, the lot SHALL NOT be approved. It SHALL stop blocking once answered, or once it closes unanswered because it was replaced or the session's work on the lot ended.

#### Scenario: A blocking question

- **GIVEN** Research told that lot A's packaging changed to a reel
- **WHEN** it asks whether the reel's SKU should replace the cut-tape one, marked as blocking approval
- **THEN** Review shows the question with lot A's approval blocked until the operator answers

#### Scenario: The lead blocks a lot

- **GIVEN** the lead told that the operator set lot A's quantity to 480
- **WHEN** it asks whether lot B, split from the same reel, should change too, marked as blocking approval of lot B
- **THEN** lot B's approval is blocked until the operator answers

#### Scenario: A question without the mark

- **GIVEN** the same session
- **WHEN** it asks a question without marking it
- **THEN** the question does not block approval, as before

### Requirement: A session can flag a suggestion or a problem on its lot

A `/7` session SHALL be able to flag a suggestion or a problem on a lot it works on (a lot session its own lots, the Examine lead any live lot of its batch), naming fields and up to 500 characters of text, and to withdraw a problem its lineage raised. An open problem SHALL block approval until the operator resolves it with a reason or its lineage withdraws it. A lot SHALL hold at most 8 open suggestions and 8 open problems, and a repeated flag SHALL return the existing one.

#### Scenario: A problem elsewhere in the lot

- **GIVEN** Research told that lot A's quantity changed from 500 to 480
- **WHEN** it flags a problem: the chosen supplier SKU sells only in reels of 500
- **THEN** lot A's approval is blocked, and Review shows the problem with a Resolve action

#### Scenario: The problem is withdrawn

- **GIVEN** that problem
- **WHEN** Research publishes a new SKU and withdraws the problem
- **THEN** lot A's approval is no longer blocked by it

#### Scenario: A suggestion

- **GIVEN** the lead told that the operator set lot A's condition to used
- **WHEN** it flags a suggestion on lot B, photographed beside A, to check it for the same wear
- **THEN** Review shows the suggestion on lot B with a Dismiss action, and approval is not blocked

#### Scenario: A repeated flag

- **GIVEN** an open problem on lot A from Research
- **WHEN** the same session flags the same problem again
- **THEN** the existing flag is returned and no second flag is added

#### Scenario: Suggestions do not crowd out a problem

- **GIVEN** lot A with 8 open suggestions
- **WHEN** Research flags a problem on lot A
- **THEN** the problem is added and blocks approval, and a ninth suggestion is refused

#### Scenario: A lot the session does not read

- **GIVEN** a Research session serving lot A only
- **WHEN** it flags a problem on lot B
- **THEN** the flag is refused as correctable

### Requirement: Research's brief gives each lot's values with their references

A `/7` Research brief SHALL give, for each of its lots, the quantity, packaging, date code and condition in force, who gave each (the operator, or a stage and its output), its outcome and its reference. The sealed brief SHALL keep what it sealed, and the current view SHALL give them as they are now.

#### Scenario: The operator's packaging in the current view

- **GIVEN** a Research session sealed when lot A's packaging was Examine's "cut tape"
- **WHEN** the operator sets lot A's packaging to a sealed reel, and the session reads lot A's current view
- **THEN** the current view gives "reel, sealed" from the operator with a new reference, and the sealed brief still gives "cut tape" from Examine

#### Scenario: A quantity left "Not selected"

- **GIVEN** a lot the operator added by hand, its quantity "Not selected", and Examine's facts giving 4 for it or saying it could not tell
- **WHEN** Research's session is claimed and reads the lot
- **THEN** the entry gives Examine's answer as blank, which the app doesn't use, with its reference

#### Scenario: The evidence behind the values is removed

- **GIVEN** Examine's facts citing lot A's observation set, which held an observation on photo P
- **WHEN** the operator removes P
- **THEN** the brief gives none of the values, facts and identity read from that set until Examine publishes them again

## MODIFIED Requirements

### Requirement: Resume idle sessions for pending input

When a waiting, paused or finished session has a pending inbox item, the system SHALL schedule a resume of that session's provider conversation with the queued items, within the concurrency limit, except as "Override and value notices wait for a quiet period before waking a session" says.

For `/7` work, an item for a lot that Match holds SHALL NOT wake the session on its own. A current `match` item that ends the wait SHALL wake it and make the lot's earlier contiguous items deliverable in order ahead of it; the lot's stage work stays held until that `match` item is acknowledged.

#### Scenario: Chat with a finished session

- **GIVEN** a finished session that can run on the actor's current profile, with no Match hold applying to it
- **WHEN** the operator sends a chat message
- **THEN** the message is queued, the session's provider conversation is resumed with it, and the agent's reply appears in that session's chat.

#### Scenario: Resume fails

- **GIVEN** a queued inbox item for a finished session whose provider conversation cannot be resumed (for example, a missing transcript or a sign-in failure)
- **WHEN** the resume is attempted
- **THEN** the item stays pending, the session shows a typed waiting-for-login or resume-unavailable state, and the operator can start a fresh session that receives the pending items, except a message that names the old session and was already given to it.

#### Scenario: Chat for a held lot

- **GIVEN** a parked `/7` Research session whose only lot waits on its match question
- **WHEN** the operator sends it a chat message, and later answers the match question
- **THEN** the chat alone doesn't resume the session, and the decision's `match` item resumes it with the chat delivered first.

#### Scenario: Session drawer chat while every group member is held

- **GIVEN** a parked group whose lots all wait on Match
- **WHEN** the operator sends a message from the session drawer
- **THEN** the message stays queued without taking a slot. When a Match decision lets a member run, the session resumes and receives the message.

#### Scenario: The last runnable lot is held during a turn

- **GIVEN** a running group with unread drawer chat when Match holds its last runnable lot
- **WHEN** the turn receives a later hold or departure notice through live steering or `read_inbox`
- **THEN** accepting the notice acknowledges the control independently. The drawer chat stays queued until a member can run. A lost read response redelivers the notice, and a control alone leaves a parked group asleep.

#### Scenario: Chat during the cutover drain

- **GIVEN** a finished lead session on the actor's current profile, on a server that has just started
- **WHEN** the operator sends it a chat message, or new evidence arrives
- **THEN** the session is resumed with the item as in "Chat with a finished session". No start setting holds the item pending, because no drain fence exists.

#### Scenario: Chat after the switch to `/4`

- **GIVEN** an actor that serves `shared-vm-agent/4`, with a finished `/4` lead
- **WHEN** a chat message or new evidence arrives for it
- **THEN** the lead resumes under `/4`. The actor holds no `shared-vm-agent/3` session, and none can be queued.

### Requirement: Session tool boundary

An agent session SHALL reach the application only through an app-owned tool server scoped to that session. Its common intake tools SHALL be exactly these:

- status
- read_batch, record_observation, propose_lot and regroup (the Examine lead session only)
- propose
- ask
- reply
- fetch_evidence
- read_inbox

A session run on the host (`native-agent/3`) SHALL have no shell, filesystem, web, arbitrary code execution, collaboration, image generation, arbitrary MCP, inventory-write or approval tools. User skill catalogues and deferred callable tools outside this boundary MUST NOT be available.

A session whose input is `bench-intake-input/7` (`native-agent/3`, `shared-vm-agent/4` or `synthetic-session/1`) SHALL be offered, on its intake tool server, the common tools above, with the Examine lead keeping read_batch, record_observation, propose_lot and regroup, plus its stage's tools from "Stage tool sets", and no other intake tools. The prohibition above governs host sessions; a VM or synthetic `/7` session's built-in and web tools are those of its profile, as "Stage tool sets" states.

**Codex's own tools.** Codex offers the model tools of its own: list_mcp_resources, list_mcp_resource_templates and read_mcp_resource, which no configuration removes, and request_user_input. In every Codex session, on the host or in the VM, a list_mcp_resources or list_mcp_resource_templates call that names no server, or whose only argument names the intake server exactly, SHALL be allowed, because it can list nothing: admission SHALL refuse a session unless the intake server is the only MCP server and reports no resources capability, no resources and no resource templates. The intake server answers a listing that names it with an error, and that error SHALL NOT end the turn. Any other tool call that Codex reports and that isn't the session's own SHALL end the turn as a refused tool, including any other listing that names a server and a read_mcp_resource call. So SHALL any request Codex sends the app. A call Codex refuses by itself, without reporting it, doesn't reach the app and MAY leave the turn running.

#### Scenario: Session starts with only app tools

- **GIVEN** a queued `native-agent/3` attempt for Claude or Codex
- **WHEN** the adapter starts the provider session
- **THEN** the adapter admits only a provider version covered by offline full-surface qualification, verifies the required effective configuration and scoped MCP tools before each fresh or resumed turn, and refuses unknown versions or configuration drift. Runtime checks reject forbidden tool events. Offline qualification does not attest the exact tool list of each subscription request.

#### Scenario: Codex lists MCP resources

- **GIVEN** a running Codex session, on the host or in the VM, whose model calls list_mcp_resources and list_mcp_resource_templates, naming no server or only the intake server
- **WHEN** Codex reports each call starting, then completing or failing
- **THEN** the turn continues, and what the session goes on to propose is published

#### Scenario: Codex uses another tool of its own

- **GIVEN** a running Codex session
- **WHEN** Codex reports a read_mcp_resource call, a resource listing that names a server other than the intake server or adds another argument to its name, or another server's tool of the same name, or sends the app a request
- **THEN** the turn ends as a refused tool

#### Scenario: Intake server with a resource

- **GIVEN** a Codex session whose MCP server status reports a resources capability, a resource or a resource template, or lacks either list
- **WHEN** the session is admitted
- **THEN** it is refused before any input is sent

#### Scenario: Wrapped or deferred tools

- **GIVEN** a provider exposes exec-wrapped intake tools or a deferred advisor tool
- **WHEN** a fresh or resumed turn is admitted
- **THEN** that configuration fails offline qualification or is refused by admission/runtime checks; a runtime refusal does not undo an already executed action. An incomplete init list alone is not qualification evidence.

#### Scenario: Host Images session's tool list

- **GIVEN** a `native-agent/3` Images session
- **WHEN** admission compares its intake tool list
- **THEN** the list holds the common tools plus flag, read_lot, read_guide, inspect_region, preview_images and propose_images, and the provider reports no built-in, shell or web tool

### Requirement: Stage tool sets

For sessions whose input is `/7`, the intake tool server SHALL add these tools to the common set, which is the list in "Session tool boundary":

- Every stage: flag.
- Examine: read_batch with full readings, inspect_region, match_logo and read_guide.
- Research: read_lot, read_vocabulary, match_logo and read_guide.
- Images: read_lot, inspect_region, preview_images, propose_images and read_guide.

This requirement does not change the guest built-in and web tools a shared VM profile adds outside the intake tool server.

#### Scenario: Images has no vocabulary

- **GIVEN** an Images session of `shared-vm-agent/4`
- **WHEN** admission compares its intake tool list
- **THEN** the list holds the common tools plus flag, read_lot, read_guide, inspect_region, preview_images and propose_images, and nothing else.
