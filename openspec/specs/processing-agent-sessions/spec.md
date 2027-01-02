# processing-agent-sessions Specification

## Purpose

Native Claude and Codex agents work in long-lived, resumable sessions. These sessions stream status, proposals and questions to the operator as work proceeds, and accept queued answers, chat and new-evidence notices at any time. They stay inside a narrow, app-owned tool boundary.

## Requirements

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

### Requirement: Session-scoped tool capability

Every tool call SHALL be authenticated with a capability bound to one session, its attempt scope and its batch. Calls with an expired, wrong-scope or other-session capability MUST be refused and MUST NOT change retained state.

#### Scenario: Capability replay from another session

- **GIVEN** a tool call carrying the capability of a different or terminated session
- **WHEN** the tool server receives it
- **THEN** the call is refused with a typed error, and no outbox item, inbox read marker or capture change is recorded.

### Requirement: Lot-forming tools only for the lead session

The record_observation, propose_lot and regroup tools SHALL be refused for any session other than the batch's Examine lead session.

#### Scenario: Lot-forming tool from a lot session

- **GIVEN** a Research session for one lot
- **WHEN** it calls propose_lot
- **THEN** the call is refused with a typed error, and no capture change is recorded.

### Requirement: Streamed status and outbox delivery

A session SHALL be able to emit outbox items at any point while it runs: status lines, evidence observations, lot proposals, regroupings, field proposals, questions and chat replies. Each item SHALL be validated, persisted in order and published to the operator while the session continues. Status lines SHALL form an ordered step timeline for the session.

#### Scenario: Status lines while working

- **GIVEN** a running session
- **WHEN** it emits three status lines and then a proposal
- **THEN** the operator sees the status lines in order with timestamps, the latest one appears as the session's current activity, and the proposal appears without the session ending.

### Requirement: Bounded status lines and delivered citations

A status line SHALL be one line of at most 120 characters, and the server SHALL rate-limit status lines. Proposals and questions SHALL cite only evidence and notes delivered to that session, except that a proposal MAY cite an agent-reported web page, which is not delivered evidence.

#### Scenario: Invalid outbox item

- **GIVEN** a proposal citing an evidence version not delivered to the session, or a status line over 120 characters
- **WHEN** the session submits it
- **THEN** the tool call returns a validation error the agent can correct, and nothing is published.

### Requirement: Queued inbox in every session state

Operator answers, chat messages and new-evidence notices SHALL be accepted and persisted at once, whatever the session is doing, subject to the chat rules below. Submitting the same item twice with the same idempotency key SHALL return the original receipt. Operator chat SHALL also name the attempt it was written against, and that attempt SHALL be part of its receipt identity. After authorization, scope and request-identity checks, chat matching a committed receipt SHALL replay it. A new chat insert SHALL be refused unless, under the Processing locks, the attempt is still the job's current attempt, is neither cancelled nor superseded, its session is not cancelling, and the batch is not archived. A receipt-only request SHALL return a distinct not-committed result on a miss, before any insert path. Answers and server-inserted notices keep their existing contracts.

#### Scenario: Duplicate answer submission

- **GIVEN** an answer already accepted with idempotency key K
- **WHEN** the browser resubmits it with key K after a lost response
- **THEN** the original receipt is returned and only one inbox item exists.

#### Scenario: Unsent draft after a replacement

- **GIVEN** a chat draft typed against attempt A, and attempt B becoming current before it is sent
- **WHEN** the operator presses Send
- **THEN** the browser keeps the text but doesn't send it to B without an explicit retarget, so the server never receives A's text naming B without an explicit retarget.

#### Scenario: Message for a replaced attempt

- **GIVEN** a chat message written against attempt A, which has since been replaced by attempt B
- **WHEN** the browser sends it with a new idempotency key, naming A
- **THEN** it is refused as stale, and no inbox item is created.

#### Scenario: Cancellation committed before the worker settles

- **GIVEN** attempt A's cancellation has committed through the production cancel path while its session still reports `running`, settlement is withheld, and the hint has not reached the browser
- **WHEN** a new chat message naming A arrives
- **THEN** it is refused and nothing is inserted, while a retry of a message already committed for A still returns its receipt.

#### Scenario: Superseded queued attempt the job still points at

- **GIVEN** a queued attempt A, with a queued session, superseded by the production regroup path while the job's current-attempt pointer still names A
- **WHEN** a new chat message naming A arrives
- **THEN** it is refused and nothing is inserted, while a committed key for A still replays.

#### Scenario: Receipt-only recovery miss

- **GIVEN** a still-sendable attempt A and no committed message for key K
- **WHEN** a receipt-only request with key K names A
- **THEN** it returns not committed, and no inbox item or event is written.

#### Scenario: Same key naming another attempt

- **GIVEN** a chat message committed for attempt A with key K and text T
- **WHEN** a request with key K and text T names attempt B
- **THEN** it is refused as a conflicting reuse of the key, not answered with A's receipt.

#### Scenario: Records Ask after a relink

- **GIVEN** a Records Ask written about record R at Capture revision 7, whose lot has since been relinked so that R no longer leads to the named attempt
- **WHEN** it is sent with a new idempotency key, naming R, revision 7 and that attempt
- **THEN** it is refused and nothing is inserted, while a retry of an already committed key still returns its receipt.

#### Scenario: Replay after replacement

- **GIVEN** a chat message accepted for attempt A with key K, and A since replaced by B
- **WHEN** the browser retries with key K, naming A
- **THEN** the original receipt is returned.

#### Scenario: Chat with a finished current attempt

- **GIVEN** a finished, failed or interrupted session whose attempt is still the job's current attempt, not cancelled or superseded, in a batch that is not archived
- **WHEN** the operator sends a chat message naming that attempt
- **THEN** it is accepted, as before.

#### Scenario: Client that names no attempt

- **GIVEN** a browser loaded before this change, sending chat without an attempt
- **WHEN** its message matches an already committed key
- **THEN** the original receipt is returned; otherwise the send is refused with an update-required code and nothing is inserted.

### Requirement: Inbox delivery to running sessions

A running session SHALL be able to read pending items with read_inbox. Where the provider supports in-turn input, the adapter SHALL also deliver them that way. Delivery SHALL be at least once: each item has a stable ID and sequence, an item counts as delivered only once the session acknowledges its sequence, and unacknowledged items SHALL be redelivered after a lost response or crash. A redelivered item MUST NOT produce a second distinct answer or chat entry. A lot group's session SHALL acknowledge by the token its last read_inbox returned, since its items come from several inboxes, and its read_inbox description SHALL say so.

#### Scenario: Lot group acknowledges by token

- **GIVEN** a lot group's session whose `read_inbox` returned an item with a `read_token`
- **WHEN** it reads again with a later sequence and no token
- **THEN** the item is given again
- **WHEN** it reads passing the token
- **THEN** the item is acknowledged and not given again.

#### Scenario: Answer while the agent is running

- **GIVEN** a running Examine session that asked a quantity question and continued
- **WHEN** the operator answers it
- **THEN** the answer is recorded immediately, the session receives it on its next read_inbox call or in-turn delivery, and its later proposals cite that answer.

#### Scenario: Crash after delivery, before acknowledgement

- **GIVEN** read_inbox returned an answer, but the worker stopped before the session acknowledged it
- **WHEN** the session is resumed
- **THEN** the answer is delivered again with the same item ID, and the operator still sees exactly one answer.

### Requirement: A message stays with the session it names

An operator chat message that names a session SHALL be given only to that session, or to the replacement an operator's explicit Start fresh creates for it. In the transaction that replaces the session, Start fresh SHALL move the messages sent to it through that lot which it hasn't been given. For a lot that waits to be claimed again, the session that claims it is the replacement, also when the lot is queued again while it waits. A message SHALL move at most once per Start fresh, however often the request is repeated or replayed.

A message the session was given but never acknowledged SHALL NOT move, because the session may have acted on it. When a session stops reading a lot any other way, such as release, failure, regrouping or an automatic requeue, its unread messages SHALL stay in its history as not delivered. No later session is given them. A message that names no session SHALL wait on the lot for whichever session reads it next.

The histories of both sessions SHALL show where Start fresh moved a message. A history SHALL show a message as read only once the session it belongs to has acknowledged it.

#### Scenario: The lot leaves the session

- **GIVEN** an unread message sent to session A through a lot
- **WHEN** the lot is released from A and another session claims it
- **THEN** the new session isn't given the message, and A's history shows it as not delivered.

#### Scenario: Start fresh with an unread message

- **GIVEN** an unread message sent to session A through a lot, and never given to A
- **WHEN** the operator presses Start fresh on that lot
- **THEN** the replacement is given the message once, A's history shows that it moved, and the replacement's history shows where it came from.

#### Scenario: Start fresh after an uncertain delivery

- **GIVEN** a message given to session A, which stopped before acknowledging it
- **WHEN** the operator presses Start fresh
- **THEN** the replacement isn't given the message, and A's history shows that it was given but not confirmed.

#### Scenario: Start fresh on one lot of a group

- **GIVEN** a group session with an unread message sent through lot A and another through lot B
- **WHEN** the operator presses Start fresh on lot A
- **THEN** only lot A's message moves. Lot B's stays with the group session, which is given it while it holds lot B.

#### Scenario: The restarted lot ends before a session claims it

- **GIVEN** a message Start fresh moved, whose lot is cancelled or fails before any session claims it
- **WHEN** the operator opens the replaced session's history
- **THEN** the message shows as not delivered. Pressing Start fresh again on a lot that failed moves it to the next replacement.

#### Scenario: Retry after the session was replaced

- **GIVEN** a message accepted for session A with idempotency key K, and A since replaced by B
- **WHEN** the browser retries with key K
- **THEN** the original receipt is returned if the retry names A, and the key is refused as reused if it names B.

### Requirement: A group session reads the same through each of its lots

A history read for one session of several lots SHALL show the same opening, entries and undelivered messages whichever lot it is read through. The opening SHALL label each lot's own brief, and give a reason the session started only where it holds for every lot. An unconfirmed send SHALL stay reachable through every lot of its session, and Retry SHALL repeat it with its original lot, session, text and key.

#### Scenario: Lots with different inputs and histories

- **GIVEN** a group of a lot whose last session failed and a lot that has a different brief and no failed session
- **WHEN** the operator opens the group's session through either lot
- **THEN** both pages list both lots' briefs, and neither says the session started after a failure.

#### Scenario: Retry through another lot

- **GIVEN** a send through lot A of a group session that was not confirmed
- **WHEN** the operator opens the same session through lot B and presses Retry
- **THEN** the send is repeated through lot A with the same key, and is saved at most once.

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

### Requirement: Waiting does not hold capacity

The number of agent sessions actively running provider turns SHALL be limited by a configurable concurrency limit. The default is 3, and it is set in Agent settings. A session that is waiting for input, paused or finished SHALL NOT count against the limit. Queued or resuming sessions SHALL start in queue order as slots free, except that one that can't start yet SHALL NOT hold back those behind it.

#### Scenario: Fourth session queues

- **GIVEN** a concurrency limit of 3 and three running sessions
- **WHEN** a fourth session becomes ready
- **THEN** it shows as queued, and it starts when one of the three finishes or goes to waiting.

### Requirement: Cancellation and recovery

Cancelling a session SHALL abort its active turn and reap its process group before the session releases its slot. An unconfirmed reap SHALL keep the slot occupied and visible. After a worker restart, the system SHALL NOT silently continue a turn that was in flight. Such a session SHALL become interrupted, keep its outbox and pending inbox, and resume only through an explicit operator action, a new pending inbox item, or, for `/7` work, a committed Match continuation.

#### Scenario: Worker restarts mid-turn

- **GIVEN** a running session with no committed Match continuation when the worker stops abruptly
- **WHEN** the worker starts again
- **THEN** the session is shown as interrupted, its delivered status lines and proposals remain, and no provider call is started until a resume is requested or triggered by the inbox.

#### Scenario: Crash after a decision is acknowledged

- **GIVEN** a `/7` session that acknowledged a lot's `match` item through `read_inbox`, committing its mode and continuation
- **WHEN** the worker crashes before the turn settles, or after it settles and before the continuation dispatches
- **THEN** the supervisor first requires any occupied slot's reap to be confirmed, as today; once it is, the session resumes from the committed continuation under the new mode without another message, and while it isn't, the continuation waits with the slot shown occupied.

### Requirement: Correctable proposal validation

A rejected proposal SHALL return a bounded, sanitized field path and reason for contract errors while preserving the existing error code. Invalid proposals MUST NOT publish state. Diagnostics MUST NOT echo submitted values or secrets.

#### Scenario: Correct and retry a malformed proposal

- **GIVEN** a proposal missing a required nested field
- **WHEN** propose is called
- **THEN** the response names that field and the violated rule, permits a corrected retry, and publishes nothing until the corrected proposal passes all validation and authority checks.

### Requirement: Authoritative citations for fetched evidence

A successful fetch_evidence delivery SHALL include the complete source reference accepted by proposal validation, including exact evidence/version identity and authoritative SHA-256. Preview and crop bytes MUST NOT be mistaken for the cited original version's digest. Merely receiving a notice or knowing a digest SHALL NOT establish delivery authority.

For `/7` sessions, when citation validation reads, a photo citation SHALL have delivery authority exactly when a release for a view of that version is persisted on the current attempt. The citing lot's own evidence scope and the existing validity checks SHALL still apply. Nothing else about the fetch, connection, request order, commit acknowledgement or worker restart SHALL decide it. A recorded release SHALL survive a worker restart for that attempt; a version with no persisted release MAY be fetched again to obtain one. A question's figures SHALL show only pages delivered to the session, a separate page-level check.

The component that hands a fetched image to the session SHALL record its release only after the handover: for a host session, the intake tool server when the HTTP response carrying an `ok` reply with the image and a `view_seq` emits `finish`, for every such reply in that response; for a VM tool session, the coordinator once the guest acknowledges the reply; for a synthetic session, which runs only on the host, the driver once it has inspected a result carrying the image. A reply whose response does not finish, or that the guest does not acknowledge, SHALL record no release; a prepared view or a turn abort SHALL decide nothing by itself. Where the release is recorded after the reply, the server SHALL, when it checks the hold for a request, wait for the attempt's releases registered and unresolved at that check, for at most the same bound the VM route uses, before the request runs; when the client sent the request SHALL NOT matter.

#### Scenario: New evidence during a session

- **GIVEN** a same-batch evidence notice delivered to the citing lot after the initial manifest
- **WHEN** the session successfully fetches that version (for `/7`, with a release of that version persisted on the attempt when the citation is validated) and cites the returned source reference
- **THEN** source validation accepts the delivered reference subject to existing currentness checks.

#### Scenario: Failed or unauthorized fetch

- **GIVEN** a wrong-batch version, failed byte delivery, or an exhausted image budget on inline delivery (file delivery does not spend that budget)
- **WHEN** fetch_evidence is attempted and the session then cites that version, and no release of that version is persisted on the attempt when the citation is validated
- **THEN** that fetch grants no delivery authority and the citation is refused.

#### Scenario: Released view after a restart

- **GIVEN** a `/7` session with two photo versions in the citing lot's own evidence scope, and a release of the first persisted on the attempt before the worker restarts
- **WHEN** the worker restarts, the same attempt continues and cites both in otherwise valid citations, and no release of the second is persisted when they are validated
- **THEN** the first version's release is still persisted and its citation is accepted, and the second citation is refused.

#### Scenario: Host release follows the response

- **GIVEN** a `native-agent/3` session on a `/7` input and an `ok` `fetch_evidence` reply carrying an image content block and a `view_seq`
- **WHEN** the reply's HTTP response emits `finish`, or instead closes before `finish`
- **THEN** the tool server attempts the view's release in the first case and attempts none in the second, whatever the turn or client did meanwhile

### Requirement: Categorized failures with diagnostic disclosure

Processing and session history SHALL display a failure category, an actionable summary and its recovery guidance. The failure summary read SHALL carry the recovery guidance, so showing it needs no details read.

**Show details.** When debug mode is on, they SHALL also offer an accessible Show details button. It reads the details on demand and shows them as a debug-marked panel. With debug mode off, the button and the diagnostic panel SHALL NOT render, and no details read is made.

**Raw output.** A failed session's Raw output button is separate from Show details and follows the Raw output button requirement; what it opens is not part of the diagnostic.

**Retained details.** Details SHALL retain safe technical context across reloads, obey session read scope and exclude sensitive data before persistence, whatever the debug mode.

**Provider errors.** When a provider ends a turn with a structured error, the details SHALL include the provider's error kind from a fixed list, its result type and HTTP status when it gives them, and never the provider's message text.

**Refused tools.** When a Codex turn ends because it used a tool or sent a request the session doesn't allow, the details SHALL include whether it was an item or a request, and its type from a fixed list. For an MCP tool call they SHALL also include the server and tool, each from a fixed list. An unlisted type, server or tool SHALL be recorded as `unknown`, and the name itself, the call's arguments and its result SHALL NOT be stored in the diagnostic. A build that doesn't know the field SHALL get the details without it.

**Legacy and unknown failures.** These SHALL identify unavailable information without inventing a cause or retry guarantee.

#### Scenario: Operator inspects a failed session

- **GIVEN** a failed provider turn and debug mode on
- **WHEN** the operator opens its Processing view or session-history entry and activates Show details
- **THEN** a readable diagnostic panel opens with category, stage, stable error code, timestamp, session/attempt and correlation IDs, bounded safe causes, provider/model/version when known, and recovery guidance; closing it preserves the current selection and drafts, and disclosure never starts a retry.

#### Scenario: Failed session with debug mode off

- **GIVEN** a failed provider turn and debug mode off
- **WHEN** the operator opens its Processing view or session-history entry
- **THEN** the category, summary, recovery guidance and a Raw output button are shown, no Show details button, error code or ID is present outside the Raw output dialog, and no failure details request is sent

#### Scenario: Provider reports why a turn failed

- **GIVEN** debug mode on, and a Claude turn whose assistant message carries the error kind `invalid_request` and whose result type is `error_during_execution` with HTTP status 529, or a Codex turn that fails with `contextWindowExceeded` or with `httpConnectionFailed` and HTTP status 503
- **WHEN** the failure is retained and its details are opened
- **THEN** the panel shows `agent_turn_failed` with the provider error kind, and the result type or HTTP status where given. No provider message text is stored in the diagnostic or shown in its panel. A Codex error it is retrying does not end the turn, and an expired Claude subscription keeps the kind `authentication_failed` with its login failure; the turn ends at that message, so no result type or status follows it.

#### Scenario: Provider message text in raw output

- **GIVEN** a Claude VM subscription turn that fails with error kind `rate_limit` and the assistant message "quota canary-7f3a exceeded for token CANARY_SECRET", where `CANARY_SECRET` is an inert canary among the turn's known values, and debug mode on
- **WHEN** the operator opens Show details and then Raw output
- **THEN** the diagnostic panel shows `rate_limit` and never the message, and the Raw output dialog shows the error frame with "quota canary-7f3a exceeded for token" and the canary replaced by a placeholder.

#### Scenario: Unrecognized provider error kind

- **GIVEN** a provider error kind, result type or HTTP status outside its fixed list or range
- **WHEN** the failure is retained
- **THEN** each field is checked on its own: an unlisted kind is recorded as `unknown`, an unlisted result type or out-of-range status as null, and a listed value beside them is kept. The unrecognized value is not stored.

#### Scenario: Codex turn refused for a tool

- **GIVEN** debug mode on, and a Codex turn that ended for a read_mcp_resource call on the intake server, for a command on the host, or for a call to a server and tool the lists don't have
- **WHEN** the operator opens Show details
- **THEN** the panel shows `agent_tool_refused` with, in turn, the item type `mcpToolCall`, server `intake` and tool `read_mcp_resource`; the item type `commandExecution` alone; and `mcpToolCall` with server and tool `unknown`

#### Scenario: Legacy and unknown failures

- **GIVEN** an older failed session with no retained diagnostics, or an unclassified failure
- **WHEN** its details are opened
- **THEN** the UI shows unavailable legacy details or an Unknown category with the available correlation context, without claiming the failure is retryable.

#### Scenario: Sensitive or cross-session diagnostics

- **GIVEN** an exception containing a secret or a details request outside the caller's scope
- **WHEN** diagnostics are retained or read
- **THEN** credentials, capabilities, connection strings, private paths, raw prompts and evidence payloads are excluded before persistence; debug text and stacks are sanitized and bounded, raw exceptions are never exposed, and unauthorized reads reveal no diagnostic record.

### Requirement: Evidence-based native qualification

The profile SHALL remain native_unverified until the supported provider/model/authentication/CLI-version matrix passes tool confinement, corrected proposals, new-evidence citations, status, chat, resume and cancellation checks. A chat SHALL count as handled only when a causally subsequent reply, question or status addresses the read chat; unrelated activity SHALL NOT pass it. Synthetic tests SHALL NOT establish live qualification.

#### Scenario: Partial qualification

- **GIVEN** one supported configuration fails or has not been exercised
- **WHEN** qualification results are recorded
- **THEN** the profile remains native_unverified and the failed or untested boundary is reported explicitly.

### Requirement: Version-pinned admission assurance

Admission SHALL require a supported executable version with offline full-surface qualification and effective-configuration checks on every fresh or resumed turn. Unknown versions or configuration drift MUST fail closed. Runtime rejection SHALL remain defense in depth. The system MUST NOT claim per-request subscription tool attestation from offline API-key probes.

#### Scenario: Provider upgrade or configuration drift

- **GIVEN** an unqualified CLI version or changed effective confinement settings
- **WHEN** a fresh or resumed turn is requested
- **THEN** it is refused before inference, with configuration or policy failure details, and native_unverified remains until the required live qualification passes.

### Requirement: Legacy conversation compatibility

A provider conversation created before the current admission policy SHALL NOT resume under the new policy. The application SHALL preserve its history and pending input, explain that a fresh conversation is required, and offer an explicit operator action to start a replacement under the current policy. Existing source and input authority checks SHALL still apply.

#### Scenario: Resume a pre-policy conversation

- **GIVEN** a retained session without proof that its provider conversation began under the current admission policy
- **WHEN** a resume is requested or scheduled
- **THEN** no provider turn starts, history and pending inbox items remain available, and the operator can explicitly start a replacement conversation without losing pending input or duplicating accepted effects. A message that names the old session and was already given to it stays in that session's history.

### Requirement: Part description style delivered to sessions

Each attempt queued after a Part description style is saved SHALL seal the style text itself in its input, and the session SHALL receive it as operator guidance in its opening message. The style SHALL NOT change the profile's digest-verified instruction bytes or relax the existing description validation (one line, at most 250 characters). A later save SHALL NOT change what a queued or running attempt received.

#### Scenario: Style reaches a new session

- **GIVEN** a saved style "Type, key values, package, then variant"
- **WHEN** a Research session for a lot is queued and starts
- **THEN** its opening message contains the style, its sealed input holds the same text, and a proposed description over 250 characters is still rejected with the existing correctable error

#### Scenario: Style changed while queued

- **GIVEN** an attempt queued with style A and waiting for a slot
- **WHEN** the operator saves style B and the attempt then starts
- **THEN** the session receives style A, and only attempts queued after the save receive B

#### Scenario: No style saved

- **GIVEN** no saved style
- **WHEN** a session is queued
- **THEN** its instructions are as they are today

### Requirement: Web settings sealed per attempt

Each attempt queued for a profile that gives sessions web access SHALL seal "Allow public web pages" and "Prefer manufacturer datasheets" as read from the saved agent settings, with the settings revision it read. Later saves SHALL NOT change a queued or running attempt. Attempts for other profiles SHALL seal both as off, so every session attempt seals both fields.

#### Scenario: Save while queued

- **GIVEN** an attempt queued with public web pages on
- **WHEN** the operator turns the setting off before the attempt gets a slot
- **THEN** the attempt still runs with public web access, and only attempts queued after the save run without it

#### Scenario: Attempt from before the change

- **GIVEN** a sealed session input with no web fields
- **WHEN** it is read or validated
- **THEN** it is refused as an invalid input. No input is read as having both settings off by default.

### Requirement: Instructions describe the VM web tools

A VM tool session's fixed instructions SHALL say:

- use search to find sources;
- `WebFetch` returns a summary, so use it to find and skim pages;
- use `curl` for raw pages and documents such as PDF datasheets, where exact values come from;
- cite web facts by URL in the proposal's sources.

Sessions without web tools SHALL receive no web guidance. A host session's base instructions, stage packs and guides SHALL name no web tool, web site or guest workspace, and SHALL say that the session has no web access, so it works from its brief, the batch's evidence and documents and the catalogue vocabulary.

#### Scenario: Host session

- **GIVEN** a `native-agent/3` session
- **WHEN** it opens
- **THEN** its instructions, stage pack, guide sections and opening message mention no web tools, and its instructions say it has no web access

### Requirement: Opening message carries the session's web settings

A VM tool session's opening message SHALL say whether public web pages are allowed for it, and SHALL add the manufacturer datasheet preference when that setting is on. Neither SHALL change the profile's digest-verified instruction bytes.

#### Scenario: Web on with datasheet preference

- **GIVEN** an attempt sealed with both web settings on
- **WHEN** its session opens
- **THEN** the opening message says public web pages are allowed and to prefer manufacturer datasheets over distributor pages, and the instruction digest is the profile's

#### Scenario: Web off

- **GIVEN** an attempt sealed with public web pages off
- **WHEN** its session opens
- **THEN** the opening message says public web pages are not available and to rely on search results and staged evidence, and a `curl` to a public site is refused by the egress proxy

### Requirement: Bounded agent evidence images

A tool-capable VM coordinator SHALL accept `INTAKE_VM_EVIDENCE_IMAGE=preview|original`, defaulting to `preview` for an unset or empty value and rejecting unknown values at startup. In original mode a whole-page fetch of a ready JPEG or PNG SHALL deliver the exact bytes of the authorized version, including embedded metadata. Inline delivery SHALL deliver those bytes only while they fit the remaining 8 MiB run budget, and SHALL return page metadata with no image when they do not. File delivery SHALL deliver those same bytes without counting them against that budget and without withholding them because the budget is spent. Crops and PDF pages use the bounded preview in either mode.

Outside the whole-photo original mode, every image fetch_evidence returns to an agent SHALL be cut from the version's decoded page preview, be at most 2,576 px on its long edge and at most 1.25 MiB encoded. The result SHALL state the delivered width, height and scale relative to the page preview. Inline delivery SHALL count the delivered bytes in the per-run image budget. File delivery SHALL NOT count them and SHALL NOT withhold the image because the budget is spent.

An image tool and an ask preview follow the same budget rule as the fetch that produced their picture: inline delivery counts the bytes, and file delivery does not. One tool reply SHALL still fit the existing evidence frame.

#### Scenario: Large original in a lot session

- **GIVEN** preview mode and a lot session whose manifest delivers a 6144 × 8160 photo
- **WHEN** the agent fetches that evidence without a page or region
- **THEN** it receives a 1940 × 2576 image with its width, height and scale stated. The result's source reference names the original version and its SHA-256, and a proposal citing that reference is accepted.

#### Scenario: Large region of a page

- **GIVEN** an Examine session and a page preview of 6144 × 8160
- **WHEN** the agent requests a region 5000 px wide and 6000 px tall in page-preview pixels
- **THEN** it receives that region scaled to fit within 2,576 px, with the scale stated, and the cited source is the version, not the crop.

#### Scenario: Small region or small page

- **GIVEN** a region, or a lot session's page, no larger than 2,576 px on either side
- **WHEN** the agent fetches it
- **THEN** it receives it at its own size, never enlarged, with scale 1, and a later region request still uses page-preview pixels.

#### Scenario: Examine overview

- **GIVEN** preview mode, an Examine session and a page of any size
- **WHEN** the agent fetches it without a region
- **THEN** it receives an overview at most 768 px on its long edge, lossless where it fits the size cap, with its scale stated.

#### Scenario: Requested page has no preview

- **GIVEN** a version the session may fetch, whose requested page has no decoded preview
- **WHEN** the agent fetches it
- **THEN** the result refuses with `validation_failed`, grants no delivery authority, and sends no original bytes. Encrypted and undecoded versions never reach a session: a lot manifest refuses them as `media_not_ready` and Examine leaves them out.

#### Scenario: Too large at any quality, or removed meanwhile

- **GIVEN** a cut that exceeds 1.25 MiB even at the lowest JPEG quality, or evidence the operator removes while its preview is read
- **WHEN** the agent fetches it
- **THEN** the result carries metadata only, or refuses with `media_evidence_removed`; no image is sent, the budget is not charged, and no delivery authority is granted.

#### Scenario: Exact photo bytes

- **WHEN** original mode fetches a whole ready photo with inline delivery
- **THEN** its delivered digest matches the pinned version and its scale is 1. If its bytes exceed the remaining budget, only metadata is returned and no new citation is granted.

#### Scenario: File delivery ignores a spent run budget

- **GIVEN** file delivery and a run whose 8 MiB image budget is already spent
- **WHEN** the agent fetches a ready photo, or an image tool renders one
- **THEN** the image is delivered, the run's recorded image usage does not increase, and an inline delivery of that same image returns no image.

### Requirement: Structured session questions

The `ask` tool SHALL take one question: its subject, its reason, the fields it affects and 1–4 steps. Each step SHALL carry a prompt, an answer kind (choice, number or text) and the assumption the agent continues with. A choice step SHALL carry 2–6 options, each with a stable ID, a label of up to 80 characters and an optional detail of up to 160, and whether "Something else" is allowed. A number step SHALL be about one live lot and MAY suggest 1–5 different quantities, most likely first, each with an optional reason of up to 160 characters.

#### Scenario: Valid choice question

- **GIVEN** a Research session unsure between ATmega328P-AU and ATmega328PB-AU
- **WHEN** it calls ask with one choice step offering both, assuming ATmega328P-AU
- **THEN** the question is stored open, the tool returns its ID, and the session keeps working.

#### Scenario: Invalid structure

- **GIVEN** an ask with duplicate option IDs or suggested quantities, an option label over 80 characters, or a step without an assumption
- **WHEN** the tool server validates it
- **THEN** it returns a correctable validation result with issues naming the step and field, and nothing is stored.

### Requirement: Agents ask one thing at a time

The `ask` tool description and the session instructions SHALL tell the agent to ask about one thing per question, to split unrelated questions into separate asks, to use steps only for parts that belong together, and to offer options when the answer is one of a few.

#### Scenario: Instructions reach both providers

- **GIVEN** a Claude or Codex session starting on any processing step
- **WHEN** its tool list and opening instructions are built
- **THEN** both carry the one-question guidance and the `ask` schema with steps.

### Requirement: Stepped answer effects

An answer to a session question SHALL give exactly one value per step, matching that step's kind; a number step MAY carry text instead. One transaction SHALL record the answer and apply its capture effects: a number step sets the lot's quantity, keeping its basis in the answer, and the other steps are saved as one note on the question's subject, each line pairing a step's prompt with its label or text.

#### Scenario: Effects fail together

- **GIVEN** a stepped answer whose quantity edit succeeds but whose note edit is then refused
- **WHEN** the transaction runs
- **THEN** it rolls back as a whole, the lot's quantity is unchanged, the question stays open, and the refusal is reported.

#### Scenario: Note over the limit

- **GIVEN** a stepped answer whose combined note, including a number step answered in words, would exceed the capture note limit
- **WHEN** the server validates it
- **THEN** it is refused as an invalid answer naming the step, before any capture edit.

### Requirement: Stepped answers reach the session

The asking session SHALL receive one `answer` inbox item carrying each step's value, with the option ID for a picked choice, and sessions relying on the affected fields SHALL be told as for any answer. An answer SHALL name the question's current revision, attempt, input digest and expected capture revision, and a repeated submission with the same idempotency key and payload SHALL return the first answer, while a different payload under that key SHALL be refused.

#### Scenario: Choice answer delivered with its option

- **GIVEN** a running session that asked a one-step choice question, with fewer than 20 unread inbox items
- **WHEN** the operator sends the option "ATmega328PB-AU"
- **THEN** a note records the question and "ATmega328PB-AU", and the session's next read_inbox returns the answer with that option's ID.

#### Scenario: Step value of the wrong kind or a missing step

- **GIVEN** an answer that omits a step, names an unknown option ID, or gives a number for a choice step
- **WHEN** the server validates it
- **THEN** it is refused as an invalid answer, and no capture edit, answer or inbox item is recorded.

### Requirement: Photo views are recorded

Each image delivered by `fetch_evidence` SHALL be recorded in the session's history with the evidence, version, page, region, and the delivered size and digest, in the final transaction before the image is returned. A refused fetch, and an inline fetch that exceeds the run's image budget, SHALL NOT be recorded as a view. A file-delivery fetch SHALL be recorded when its image is delivered, including when the inline budget would have withheld it. An image whose view can't be confirmed as recorded SHALL NOT be returned. A view means the image was prepared for the tool response, not that the provider read it.

#### Scenario: Delivered and refused fetches

- **GIVEN** a session fetches one region successfully and then exceeds its image budget on inline delivery
- **WHEN** its history is read
- **THEN** it holds one photo view, for the delivered region, with the delivered dimensions.

#### Scenario: File delivery past the inline budget is a view

- **GIVEN** file delivery and a run whose image budget is already spent
- **WHEN** the agent fetches a photo
- **THEN** the history holds a photo view for that delivery.

#### Scenario: Commit outcome unknown

- **GIVEN** a fetch whose final transaction loses its commit acknowledgement
- **WHEN** the handler finishes
- **THEN** no image is returned and, for inline delivery, the budget stays reserved, and a view may exist for the withheld image.

### Requirement: Agent-reported web page sources

A proposal MAY cite a web page by URL in its top-level sources, with an optional title and the time the agent says it read it. The app SHALL show such a source as reported by the agent, with no saved copy, and SHALL NOT treat it as verified evidence. A cited URL SHALL be an absolute `https` or `http` URL of at most 2048 characters. A session run on the host (`native-agent/3`) has no web access, so a `/7` publication from it that carries a web address in any field SHALL be refused as `web_source_unavailable`, a correctable result: a `web_page` source anywhere (top-level sources, a value's or an alternative's sources, identity evidence) or a `datasheet.url`. Its `propose` description, and the issues a malformed publication is answered with, SHALL NOT offer web-page sources or a datasheet URL.

#### Scenario: Cited datasheet

- **GIVEN** a VM Research session sealed with public web pages on that read a datasheet with WebFetch
- **WHEN** it proposes an identity citing that URL
- **THEN** the proposal is accepted without the URL counting as delivered evidence, its source chip reads "Web page" marked agent-reported, and the session page lists the URL as a web read linked to that proposal.

#### Scenario: Invalid URL

- **GIVEN** a proposal citing `file:///etc/passwd` or a URL over 2048 characters
- **WHEN** the tool server validates it
- **THEN** it returns a correctable validation result naming the source, and nothing is stored.

#### Scenario: Host session cites a web page

- **GIVEN** a `native-agent/3` Research session
- **WHEN** it proposes `research/1` listing a web page in its top-level sources with a value citing that page, or with a `datasheet.url`
- **THEN** the tool server returns `web_source_unavailable`, nothing is stored, and a synthetic or VM session's identical proposal is still accepted, since the page it cites is listed among its own sources

#### Scenario: Host session's malformed source

- **GIVEN** a `native-agent/3` Research session
- **WHEN** it proposes `research/1` with a source whose `kind` is missing, unknown or `web_page` without its URL
- **THEN** the validation result names the kinds that session can cite and not `web_page`, while a VM session's missing or unknown kind is still answered with `web_page` among them.
- **WHEN** it proposes a datasheet URL that is not a web address
- **THEN** the validation result says to leave the URL out.

### Requirement: Lot-forming calls record what they did

Each `propose_lot` outbox item SHALL record its outcome (formed, extended, suggested or unchanged) and any supplied `separation_reason`. Each `regroup` item SHALL record each move's source lot, destination lot and outcome (applied, suggested or unchanged).

#### Scenario: Determining a proposal's outcome

- **WHEN** the server classifies a lot proposal
- **THEN** it considers the label, Part, estimate and memberships applied and suggestions written. Clearing the Re-examine flag alone counts as unchanged.
- **AND** if PostgreSQL cannot store the supplied reason, the call returns a correctable validation result before writing anything.

#### Scenario: Lot kept apart

- **GIVEN** the lead session forms "10 kΩ resistor — packet B" with the separation reason "same MPN as packet A, date code 2407 vs 2341"
- **WHEN** the operator expands its history entry
- **THEN** the entry reads "Formed 10 kΩ resistor — packet B" and shows that reason, while an entry for a call that gave no reason says the reason was not retained.

#### Scenario: Suggestion only

- **GIVEN** an agent lot and an observation the operator placed in another lot
- **WHEN** the lead session extends the agent lot with that observation, and then repeats the call
- **THEN** the first entry reads "Suggested changes to" the lot and the second "Proposed no change to" it, and Capture holds one suggestion.

### Requirement: Status lines stay readable

The session instructions SHALL tell the agent to write status lines in plain words about the item, without internal IDs such as proposal, observation or attempt identifiers.

#### Scenario: Status after proposing

- **GIVEN** a Research session that has just published a proposal
- **WHEN** it reports status
- **THEN** the instructions it received ask for a line such as "Proposed GE S2CN1 diodes as a 1N4148-class switching diode", not "Proposal f067afc5 published".

### Requirement: Configurable VM evidence delivery

Tool-capable VM sessions SHALL support `INTAKE_VM_EVIDENCE_DELIVERY` with values `inline` and `file`. Unset or empty SHALL select `file`; any other value SHALL be refused before launching a turn. The development launcher and standalone relay SHALL forward the selected mode to the tool worker. The development launcher SHALL also forward the selected mode to the session coordinator. When that coordinator's mode is `file`, the 8 MiB run image budget SHALL NOT count or withhold images the guest stages as files. When the mode is `inline`, that budget SHALL still apply. A coordinator without a VM bridge SHALL keep the budget. Routes without VM file tools SHALL retain their existing delivery.

#### Scenario: File delivery

- **GIVEN** a tool-capable Claude or Codex VM session configured for file delivery or with an unset or empty setting
- **WHEN** an authorized image fetch succeeds
- **THEN** the guest applies the digest rules in [Guest-staged evidence matches the delivered image](../shared-vm-execution/spec.md#requirement-guest-staged-evidence-matches-the-delivered-image) and saves the delivered bytes in an owner-only temporary file and returns its path, source and rendition metadata, and instructions to open it with the provider's image/file tool, with no inline image bytes.
- **AND** the file is removed when the turn ends, and the response instructs the agent to fetch again on later turns and cite source metadata rather than the temporary path.
- **AND** the image is delivered even when the run's 8 MiB image budget is already spent.

#### Scenario: Inline compatibility

- **GIVEN** a tool-capable VM session with the setting explicitly set to inline
- **WHEN** an image fetch succeeds
- **THEN** its existing inline image and staged-file metadata are returned.
- **AND** an image that would pass the remaining 8 MiB run budget is withheld.

#### Scenario: Refused or unavailable image

- **GIVEN** either delivery mode
- **WHEN** the fetch is refused or returns metadata only
- **THEN** no file is created and the result is unchanged.
- **AND** a digest mismatch or failed file write returns no successful file result.

#### Scenario: Oversized inline image becomes a bounded file result

- **GIVEN** a delivered image whose base64 representation exceeds the Codex frame limit
- **WHEN** file mode stages it
- **THEN** the returned metadata and path fit the existing transport limit without losing the delivered bytes or citation metadata, including across repeated fetches.

#### Scenario: Staging cannot establish a new citation after a failed delivery

- **GIVEN** a tool-capable VM worker fetching a version outside the manifest for the first time, in either delivery mode
- **WHEN** the file write, digest check, provider-facing response write or confirmation of that write fails
- **THEN** a subsequent proposal citing that version is refused even if the prepared photo appears in history.
- **AND** a later confirmed delivery can authorize that version under the existing citation rules; a failed repeat fetch does not revoke an earlier valid delivery.

#### Scenario: Staging a legacy-format preview

- **GIVEN** a pairing that negotiated evidence release confirmation
- **WHEN** a reply's envelope labels its image format `legacy`, or carries a preview without a delivered digest
- **THEN** the guest refuses it before exposing the image or confirming release, and stages nothing.

### Requirement: Answered questions report their answer and delivery

Within the budget of "Answer summaries fit the snapshot", the Processing read SHALL return, with each answered question, when it was answered, a bounded summary of each step's answer, the answer's capture effects and, for a session question, whether the session has acknowledged the answer in its inbox and when. A read time SHALL come from the acknowledgement that first reached the answer; one acknowledged before read times were kept SHALL be read with no time.

#### Scenario: Waiting, then read

- **GIVEN** an answered `/2` question whose answer is above the session's acknowledgement cursor, in a snapshot whose answers all fit in full
- **WHEN** Processing is read, and read again after the session's read_inbox acknowledges past the answer
- **THEN** the first read gives the answer waiting with no read time, and the second gives it read at that acknowledgement's time.

#### Scenario: Earlier runner question

- **GIVEN** any answered question of a batch, in a snapshot whose answers all fit in full
- **WHEN** Processing is read
- **THEN** it is a session question and carries its inbox delivery. No answered question is reported without one, because no profile asks questions outside a session.

### Requirement: Answer summaries fit the snapshot

When the answers would pass the Processing snapshot's size limit, the read SHALL budget them newest first: the full answer while it fits, then its time and delivery with the values marked omitted, then no `answer` member. Every answered question SHALL keep its session-history flag in every tier. A snapshot that is too large even without answer members SHALL fail as an oversized snapshot does today.

#### Scenario: Many answers near the size limit

- **GIVEN** a retained batch near the snapshot's size limit with many answered questions
- **WHEN** Processing is read
- **THEN** the read succeeds, the newest answers carry their summaries, older ones carry only their time and delivery with values omitted, any that still don't fit carry no answer member, and every answered question keeps its session-history flag.

### Requirement: A question can name the one it replaces

An `ask` MAY name an earlier question of the same session that it replaces, while that question is unanswered. The earlier question SHALL close and the Processing read SHALL return which question replaced it.

#### Scenario: Replacing a question

- **GIVEN** an open question asking for a lot's count, which new evidence makes wrong
- **WHEN** the session asks again naming the open question as replaced
- **THEN** the earlier question closes, the read gives the new question as its replacement, and an ask naming an answered question or another session's question is refused as correctable.

### Requirement: Questions carry pictures

An `ask` MAY carry up to 5 figures in the agent's order. Each SHALL name an evidence page delivered to the session, a view (a region of the page, quarter turns and straightening of at most 15°), up to 8 marks (circle, ellipse, box, arrow, highlight or a label of at most 40 characters), a caption of at most 80 characters and why it is shown in at most 200. The app SHALL render each view from the original without changing it, and SHALL NOT burn marks into it.

#### Scenario: Valid figure

- **GIVEN** a Research session that fetched IMG_3020
- **WHEN** it asks with one figure cropping the worn suffix, turned upright, with one box and the label "Worn: B or nothing?"
- **THEN** the question is stored with its figure, and the operator's picture is rendered from the original with the box drawn over it.

#### Scenario: Invalid figure

- **GIVEN** an ask whose figure names evidence never delivered to the session, a page of a delivered PDF that the session was never given, a region outside the page, six figures or nine marks
- **WHEN** the tool server validates it
- **THEN** it returns a correctable result naming the figure and field, and nothing is stored.

### Requirement: Agents preview their pictures

An `ask` with `preview: true` SHALL validate and render its figures with their marks drawn in, return them to the agent within its image budget, and SHALL NOT store or show a question; its renders are temporary. A preview not rendered within its bounded wait SHALL return no images and a result the agent can retry.

#### Scenario: Preview then ask

- **GIVEN** an Examine session preparing a question with two figures
- **WHEN** it calls ask with `preview: true` and then without it
- **THEN** the first call returns both rendered figures with marks, stores no question and tells the operator nothing, and the second stores one question whose pictures match the preview apart from the marks being an overlay.

### Requirement: Shutdown settles in-flight turns

When a session worker is asked to stop, it SHALL stop each in-flight turn and wait a bounded time for the turn to settle before closing its VM bridge, tool server or database connections. A turn whose child's reap is confirmed within that wait SHALL settle through the normal path: its slot released, its capability revoked and its session interrupted. A turn whose reap is not confirmed SHALL keep its slot.

#### Scenario: Reap confirmed during shutdown

- **GIVEN** a running VM tool turn whose guest confirms the worker's removal 12 seconds after the turn is stopped
- **WHEN** the session worker receives SIGTERM
- **THEN** the worker waits for that confirmation before exiting, the slot is free, the session is `interrupted` with an `agent_worker_interrupted` failure, and its capability is revoked

#### Scenario: Reap not confirmed during shutdown

- **GIVEN** a running VM tool turn whose guest never confirms the worker's removal
- **WHEN** the session worker receives SIGTERM
- **THEN** the worker exits after its bounded wait and the slot stays held by that attempt

### Requirement: Startup confirms held capacity before releasing it

After taking the per-actor supervisor lock, a starting agent worker SHALL check each held slot. It SHALL release a slot only once confirmed: its turn started nothing outside the worker, or the VM guest confirms removal for the turn's exact command. A released slot's session SHALL then become interrupted through the existing startup recovery. The worker SHALL NOT stop or kill a process to do this.

#### Scenario: VM turn confirmed gone

- **GIVEN** a held slot whose turn dispatched a VM tool command, and a guest whose removal receipt matches that command
- **WHEN** the session worker starts
- **THEN** the slot is released, the session becomes `interrupted`, and the worker serves queued work. The turn keeps its first diagnostic: `agent_reap_pending` when the stopped worker recorded its unconfirmed reap, otherwise `agent_worker_interrupted`

#### Scenario: Turn started nothing outside its worker

- **GIVEN** a held slot whose turn was claimed but started no host process and dispatched no VM command
- **WHEN** a worker starts
- **THEN** the slot is released and the session becomes `interrupted`

### Requirement: Unconfirmed held capacity keeps refusing

When a held slot cannot be confirmed, because its turn's child is unrecorded or a host process, the VM is unreachable or the guest gives no proof, the worker SHALL keep that capacity held and refuse to start with `agent_reap_confirmation_required`. It SHALL log each refused attempt with a fixed reason.

#### Scenario: VM turn not confirmed

- **GIVEN** a held slot whose turn dispatched a VM command, and a guest that is unreachable or has no matching removal receipt within the check's bound
- **WHEN** the session worker starts
- **THEN** the slot stays held, the session keeps its state, the worker exits with `agent_reap_confirmation_required`, and the log names the attempt and the reason

#### Scenario: Unverifiable holder

- **GIVEN** a held slot whose turn started a host process, or a held slot claimed before turns were recorded
- **WHEN** a worker starts
- **THEN** that capacity stays held and the worker refuses with `agent_reap_confirmation_required`, naming the attempt and why it couldn't be confirmed, while any other slot it did confirm is released

#### Scenario: Held by another target or context

- **GIVEN** a held slot whose attempt belongs to another target or context of the same actor
- **WHEN** a worker starts
- **THEN** it keeps that slot for a worker of that scope, which can interrupt its session

#### Scenario: Lock lost during the check

- **GIVEN** a starting worker checking held slots
- **WHEN** its supervisor lock's connection ends before a release
- **THEN** no slot is released and the worker stops

#### Scenario: Another worker holds the actor

- **GIVEN** a running worker holds the actor's supervisor lock
- **WHEN** a second worker starts
- **THEN** it refuses with `agent_supervisor_already_running` and checks or releases nothing

### Requirement: Held capacity writes need the supervisor lock

Before it writes, in the same transaction, a slot claim, a turn child record or the startup interruption of a running session SHALL check that its worker's own supervisor connection holds the actor's supervisor lock, and a turn's settlement SHALL check that no other worker holds it. A write that fails its check SHALL be refused with `agent_supervisor_lock_lost`, changing nothing. Claims SHALL stay serialized per actor.

#### Scenario: Claim after the lock is lost

- **GIVEN** a worker whose supervisor connection has ended, and a replacement worker that has taken the lock and checked held capacity
- **WHEN** the old worker tries to claim a slot for a queued session
- **THEN** the claim is refused with `agent_supervisor_lock_lost`, no slot is held, the session stays queued and no driver runs

#### Scenario: Turn child recorded during the replacement's check

- **GIVEN** a worker holding a slot whose turn recorded nothing outside the worker, and a replacement worker checking held capacity after the first worker lost its lock
- **WHEN** the old worker records a VM command for that turn while the check runs
- **THEN** the record is refused with `agent_supervisor_lock_lost`, the slot keeps its `none` record, and the replacement releases the slot, interrupts the session and starts

#### Scenario: Lane claim after the lock is lost

- **GIVEN** a session worker whose supervisor connection has ended, and a replacement that has taken the lock
- **WHEN** the old worker claims queued work
- **THEN** the only claim it can make is a slot claim, refused as in "Claim after the lock is lost". No worker claims the Processing lane for an attempt.

#### Scenario: Settlement after another worker took the lock

- **GIVEN** a worker whose supervisor connection has ended, and a replacement worker that holds the lock
- **WHEN** the old worker settles a turn
- **THEN** the settlement is refused and changes nothing, and is retried within a 20 s bound; while the replacement still holds the lock the slot keeps its record for a start to check

#### Scenario: Settlement after a replacement refused to start

- **GIVEN** a worker whose supervisor connection has ended, whose settlement was refused while a replacement held the lock
- **WHEN** the replacement refuses to start and releases the lock within the retry bound
- **THEN** the retried settlement commits and releases the slot

#### Scenario: Startup interruption after the lock is lost

- **GIVEN** a worker whose supervisor connection ends while it interrupts sessions left running, and a replacement that took the lock
- **WHEN** the old worker interrupts its next session
- **THEN** the interruption is refused with `agent_supervisor_lock_lost` and the session keeps the state the replacement gave it

#### Scenario: Settlement while no worker holds the lock

- **GIVEN** a worker whose supervisor connection has ended, and no worker holding the lock
- **WHEN** its turn ends with its child confirmed gone and it settles the turn
- **THEN** the settlement commits as before and releases the slot, and a worker that takes the lock afterwards sees it settled

#### Scenario: Writes of the lock holder

- **GIVEN** a worker that holds the actor's supervisor lock
- **WHEN** it claims slots, records turn children and settles turns
- **THEN** each write commits as before, and concurrent turns' writes do not wait for each other beyond the existing per-actor claim serialization

### Requirement: A new supervisor waits for fenced writes in flight

After taking the supervisor lock and before checking held capacity, a starting worker SHALL wait for fenced writes already past their lock check to finish, so none commits after its check. Past a 10 s bound it SHALL refuse to start with `agent_supervisor_writes_in_flight`. The startup check's decisions SHALL be unchanged.

#### Scenario: Claim in flight when the lock is lost

- **GIVEN** a worker's claim transaction that passed its lock check, then the worker's supervisor connection ends before the claim commits
- **WHEN** a replacement worker takes the lock
- **THEN** the replacement waits for the claim to finish before checking held capacity, and its check sees and decides the claimed slot

#### Scenario: Writes still in flight past the bound

- **GIVEN** a fenced transaction of a worker that lost its lock, still open
- **WHEN** a replacement worker takes the lock and the transaction stays open past the bound
- **THEN** the replacement refuses to start with `agent_supervisor_writes_in_flight`, releases its lock and changes nothing

### Requirement: A turn without a free VM connection goes back to the queue

A VM turn whose 45 s wait ends with no free connection for its route while one for that route is busy SHALL go back to the queue: slot and capability released, turn not counted, no diagnostic, turn child still `none`, at the back of the queue. A turn whose route had no connection during the wait SHALL fail with `agent_vm_unavailable`. A turn whose claimed connection closes before its command is sent SHALL fail with `agent_vm_unavailable`.

#### Scenario: All of a provider's connections are busy

- **GIVEN** a relay with turn capacity 1 running one Claude tool turn, and a session limit of 2
- **WHEN** a second Claude tool session claims a slot and its wait ends with no free connection
- **THEN** the second session is `queued` again with its turn count unchanged, holds no slot, has no new failure diagnostic, and later runs once a connection is free

#### Scenario: Another route's session is not held back

- **GIVEN** a session limit of 1, an older Claude session requeued because Claude's connections were busy, and a younger queued Codex session
- **WHEN** the slot is free
- **THEN** the Codex session claims it first

#### Scenario: No relay for the route

- **GIVEN** no Claude relay connected to the coordinator
- **WHEN** a Claude tool turn's wait ends
- **THEN** the session fails with `agent_vm_unavailable`, and its summary and recovery name the agent VM connection rather than the session configuration

#### Scenario: The connection closes before the command is sent

- **GIVEN** a turn that has claimed a guest connection and recorded its command
- **WHEN** the connection closes before the command is sent to the guest
- **THEN** the session fails with `agent_vm_unavailable`, not as an unclassified failure

#### Scenario: Cancelled while waiting

- **GIVEN** a turn waiting for a free connection
- **WHEN** its attempt is cancelled
- **THEN** it settles as cancellation does, sends nothing to any guest and releases its slot

#### Scenario: Supervisor lock lost while waiting

- **GIVEN** a turn waiting for a free connection whose worker has lost its supervisor lock to a replacement
- **WHEN** the wait ends
- **THEN** the requeue's settlement is refused by the fence and changes nothing

### Requirement: A startup timeout goes back to the queue a bounded number of times

A turn whose provider CLI's admission times out (Claude's pre-input admission, limit 45 s), directly or as the cause a VM guest reports, SHALL go back to the queue as a turn that ran: turn count kept, no diagnostic, slot and capability released. This SHALL happen at most twice in a row; the next such timeout SHALL fail the session with code `agent_admission_timeout` and a summary naming the CLI start. Any other settled turn SHALL reset the count.

#### Scenario: One startup timeout

- **GIVEN** a running session whose turn's admission times out for the first time
- **WHEN** the turn settles
- **THEN** the session is `queued`, its turn count includes the turn, it holds no slot and has no failure diagnostic

#### Scenario: Repeated startup timeouts

- **GIVEN** a session whose two previous turns were requeued after admission timeouts
- **WHEN** its next turn's admission also times out
- **THEN** the session fails with code `agent_admission_timeout` and category `timeout`, and its summary names the CLI start rather than the provider connection

#### Scenario: A turn that started resets the count

- **GIVEN** a session requeued once after an admission timeout
- **WHEN** its next turn finishes
- **THEN** a later admission timeout is again requeued

### Requirement: A running worker confirms a settled reap

Cancelling a session SHALL abort its active turn and ask the guest whether that turn's process has been removed. The removal check SHALL keep asking until its time budget ends. A dropped check or a missing receipt SHALL NOT end that budget early. An unconfirmed reap SHALL keep the slot occupied and the session visible.

A session worker that stays up SHALL check again, on a bounded interval, each held slot whose turn that worker is not currently driving. It SHALL release a slot only when the check confirms that the turn started nothing outside the worker, or that the guest confirms removal for the turn's exact command. The release SHALL leave the session no longer running, SHALL revoke its capability, and SHALL keep that turn's first diagnostic. The worker SHALL keep serving while a slot stays unconfirmed. It SHALL NOT stop or kill a process to confirm removal.

#### Scenario: A dropped removal probe is asked again

- **GIVEN** a running VM turn that is cancelled
- **WHEN** the first removal probe ends without a confirmation and a later probe within the same budget answers that the worker was removed
- **THEN** the slot is released by that turn, the session is no longer running, and the turn's diagnostic is the cancellation rather than an unconfirmed reap

#### Scenario: The same worker confirms a reap it already missed

- **GIVEN** a session worker that stayed up, a slot it still holds, and a turn that already recorded an unconfirmed reap
- **WHEN** the guest later confirms removal for that turn's exact command
- **THEN** the slot is released without restarting the worker, the session is no longer running, and the unconfirmed reap remains that turn's only diagnostic

#### Scenario: No receipt yet

- **GIVEN** a held slot whose turn this worker is not driving, and a guest that has no matching removal receipt
- **WHEN** the running worker checks settled slots
- **THEN** the slot stays held, the session keeps its state, and the worker keeps serving other sessions

#### Scenario: A turn still in flight is not probed

- **GIVEN** a session worker driving a turn that still holds its slot
- **WHEN** the running worker checks settled slots
- **THEN** that slot is not released and its turn is not asked for a removal receipt

### Requirement: Memory exhaustion is its own failure

When the kernel kills a Claude VM tool worker's CLI for memory, the failed turn SHALL keep `agent_turn_failed` with `agent_memory_exhausted` as its cause, in the `resources` category, with guidance about memory rather than the provider, unless an earlier failure came first: one the turn already had, such as a frame or output limit, or one named by output the CLI completed before the kill. An attempt cancelled, superseded or replaced before settlement SHALL be stored as cancelled. The worker SHALL recognize it as a `SIGKILL` the app did not send while the container's out-of-memory kill count rose. Other exits SHALL keep their codes.

#### Scenario: The CLI is killed for memory

- **GIVEN** a Claude VM tool session whose worker container reaches its memory limit, and the kernel kills the CLI
- **AND** the turn had no earlier failure, none is named by output the CLI completed before the kill, and the attempt is not cancelled, superseded or replaced before settlement
- **WHEN** the turn's failure is retained
- **THEN** it is stored as a failed turn caused by `agent_memory_exhausted`, with category `resources`, and its summary and recovery speak of memory rather than provider availability.
- **AND** a coordinator from before this change keeps the memory cause and its category, as today, and still frees its slot.

#### Scenario: The final report is lost

- **GIVEN** a CLI killed for memory whose guest connection drops before its final report, so the coordinator recovers the outcome from the guest's turn journal
- **AND** the attempt is not cancelled, superseded or replaced before settlement
- **WHEN** the turn's failure is retained
- **THEN** when the guest's record of the cause is present and valid as the probe reads the entry, it is stored as a failed turn caused by `agent_memory_exhausted`, with category `resources`, as when the final report arrives.
- **AND** with a guest or coordinator that doesn't journal or read the cause, or without a valid record when the probe reads the entry, it is stored as a generic failed turn without the memory cause.

#### Scenario: A write to the dying CLI fails first

- **GIVEN** the app is writing an operator message to the CLI's input when the kernel kills the CLI for memory
- **AND** the turn had no earlier failure, and the attempt is not cancelled, superseded or replaced before settlement
- **WHEN** the write fails and the turn's failure is retained
- **THEN** the turn first reads the output the CLI completed before the kill, and is stored as a failed turn caused by `agent_memory_exhausted`, not as a delivery or input failure, unless that output names another failure, as it would with no write in flight.

#### Scenario: A kill that is not for memory

- **GIVEN** a CLI that ends by `SIGKILL` while the container's out-of-memory kill count is unchanged, or that exits with a non-zero code, or a session on a host with no cgroup count, with no earlier failure
- **WHEN** the turn fails
- **THEN** the CLI's failure is `agent_process_failed`, and the session adapter and the guest's report map it as before, for example to a failed turn caused by `agent_process_failed`, or to an unavailable resume when a resumed CLI exits before it starts.

#### Scenario: The app stopped the CLI

- **GIVEN** a turn the app cancels or reaps, ending the CLI with `SIGKILL`
- **WHEN** the turn settles
- **THEN** its existing cancellation or failure code is kept.

### Requirement: An in-turn message the exiting CLI refuses keeps the turn's output

When a Claude session's CLI refuses an operator message written during a turn, the turn SHALL keep reading the CLI's output and SHALL end as it would have without the write. The refused write SHALL NOT acknowledge the message. If the CLI hasn't exited within a bounded wait, the turn SHALL fail as a delivery failure, as before. Normal settlement still decides the stored state: an earlier failure wins, and a cancelled, superseded or replaced attempt is stored as cancelled.

#### Scenario: The CLI finishes as a message is written

- **GIVEN** a running Claude session whose CLI has written a successful result and exits normally while the app is writing an operator message to it
- **AND** the turn had no earlier failure, and its attempt is not cancelled, superseded or replaced before settlement
- **WHEN** the write is refused and the turn settles
- **THEN** the turn ends successfully, not as a delivery failure, no failure is retained, the refused write doesn't acknowledge the message, and the session settles as any successful turn does: if the attempt is still live and the message is still deliverable at settlement, it is stored as queued for another turn to deliver it.

#### Scenario: The agent read the message itself

- **GIVEN** the same turn, but the agent had already acknowledged the message by returning its inbox cursor or token, not merely by fetching it
- **AND** the attempt is still live, with no pending input, no open question and no continuation owed at settlement
- **WHEN** the write is refused and the turn settles
- **THEN** the turn ends successfully and the session is stored as finished, not queued.

#### Scenario: Output completed before a memory kill names another failure

- **GIVEN** a Claude VM tool session on a subscription route whose CLI writes an authentication error and is then killed for memory while the app is writing an operator message to it
- **AND** the turn had no failure before that error, and its attempt is not cancelled, superseded or replaced before settlement
- **WHEN** the write is refused and the turn settles
- **THEN** the session waits for a login, as it would with no write in flight, and the refused write doesn't acknowledge the message.

#### Scenario: The CLI fails as a message is written

- **GIVEN** a running Claude session with no earlier terminal error and no cancellation, whose CLI exits with a non-zero code, not for memory, while the app is writing an operator message to it
- **WHEN** the write is refused and the turn settles
- **THEN** the turn keeps the state and cause a process failure has on its route with no write in flight (on a host session, interrupted with `agent_process_failed`; on a VM session, a failed turn caused by `agent_process_failed`), and the refused write doesn't acknowledge the message.

#### Scenario: The CLI stays running after refusing input

- **GIVEN** a running Claude session whose CLI closes its input but doesn't exit, with no earlier failure and no cancellation before the wait passes
- **WHEN** an operator message write is refused and the bounded wait passes
- **THEN** the turn ends as a delivery failure, with the state and cause that has today on its route, and the refused write doesn't acknowledge the message.

#### Scenario: The attempt is cancelled after a refused write

- **GIVEN** a running Claude session whose operator message write was refused as its CLI exited, whatever the CLI wrote
- **WHEN** the operator cancels the attempt, or it is superseded or replaced, before the turn settles
- **THEN** the session is stored as cancelled, no failure from the CLI's output or exit replaces that, and the refused write doesn't acknowledge the message.

#### Scenario: An opening write is refused

- **GIVEN** a Claude session whose CLI closes its input before the opening or admission text is written
- **WHEN** that write is refused
- **THEN** the turn ends as it does today, without waiting for the CLI to exit.

### Requirement: File-delivered images steer the agent to the app's image tools

When a VM tool session receives an image as a temporary file, from `fetch_evidence`, an image tool or an ask preview, the result SHALL tell the agent to look at the file with its image/file tool and not to load it into scripts or image libraries, because the session's memory is limited. It SHALL name the app's tools for zooming and cropping: `fetch_evidence` with a region, and `inspect_region` where the stage has it.

#### Scenario: A photo delivered as a file

- **GIVEN** file delivery
- **WHEN** an authorized `fetch_evidence` succeeds
- **THEN** the result's guidance tells the agent to view the file, not to process it in a script, and to zoom or crop with `fetch_evidence` regions or `inspect_region`.

### Requirement: Step instructions sealed into each attempt

Each attempt of a step SHALL seal that step's saved instructions in its input when the input is sealed, and the session SHALL receive them as operator guidance for its step, after the app's own instructions, never as part of the profile or stage instruction bytes or their digests. The text SHALL be the one saved when the attempt's work was queued, for a multi-lot group each lot's; a later save SHALL reach only work queued after it. A lot queued before its text was captured SHALL get none.

#### Scenario: Instructions reach a new Research session

- **GIVEN** Research's saved instructions "Open the manufacturer's own datasheet first."
- **WHEN** a Research session for a lot is queued and starts
- **THEN** its sealed input holds that text, its opening carries it as operator guidance for Research, and the profile's instruction digest is unchanged.

#### Scenario: Other steps don't receive them

- **GIVEN** instructions saved for Research only
- **WHEN** Examine and Images sessions start
- **THEN** neither input nor opening carries them.

#### Scenario: Edited while a session runs

- **GIVEN** a Research attempt sealed with text A, running or waiting for a slot
- **WHEN** the operator saves text B
- **THEN** that attempt and its resumed turns keep A, no inbox item is sent for the edit, and the next Research work queued after the save receives B.

#### Scenario: A brief from the stage inputs change

- **GIVEN** a `bench-intake-input/7` attempt of Images with saved Images instructions
- **WHEN** its brief is sealed
- **THEN** the brief's operator-sourced material holds the text as "operator guidance for this step", outside the stage instruction pack and its digest.

#### Scenario: Lots queued on either side of an edit

- **GIVEN** a Research lot queued while Research's instructions were A, then B saved, then a second Research lot queued
- **WHEN** a multi-lot Research session claims queued lots
- **THEN** the two lots are never in one session, and each session's guidance is the text its lots were queued with.

#### Scenario: Retained inputs

- **GIVEN** an attempt sealed before this change, with no step instructions field
- **WHEN** it is claimed or resumed
- **THEN** it runs as it did, with no step guidance.

### Requirement: Sessions run at the sealed effort

A provider session's attempt SHALL seal its step's effort with its model: the step's own pair, or the provider's default pair when the step uses the provider's default model. With an effort, a Claude turn SHALL pass `--effort <level>` and a Codex turn SHALL send it as `effort` on each `turn/start`. With none, nothing SHALL be sent. A later save SHALL NOT change a sealed attempt. Inputs that seal no selection SHALL carry no effort.

#### Scenario: Claude at High

- **GIVEN** Examine set to Claude Opus 5.5 at High
- **WHEN** an Examine session starts or resumes
- **THEN** the Claude CLI runs with `--model claude-opus-5-5 --effort high`.

#### Scenario: Codex at Default

- **GIVEN** Research set to Codex GPT-6.2-Sol with Effort Default
- **WHEN** its turns start
- **THEN** no `turn/start` carries an `effort` field.

#### Scenario: A step on Default

- **GIVEN** Images on Default and the Codex card's default model and effort set to GPT-6.2-Sol at Medium, with Codex the default provider
- **WHEN** an Images attempt is sealed
- **THEN** its sealed selection is Codex GPT-6.2-Sol at Medium.

#### Scenario: No selection sealed

- **GIVEN** a `synthetic-session/1` attempt, whose input seals no provider selection
- **WHEN** it is sealed and runs
- **THEN** it carries and sends no effort.

#### Scenario: Unaccepted effort is still sent

- **GIVEN** an effort saved that the model's current list doesn't accept
- **WHEN** a session runs
- **THEN** the saved effort is sent as saved, and the provider's answer, accepting or refusing it, is the session's outcome.

#### Scenario: One-turn runner

- **GIVEN** any provider profile the server accepts
- **WHEN** an attempt is sealed for it
- **THEN** the attempt is a session attempt whose input seals the saved effort, or none where none is saved. No input version without an effort field is sealed.

### Requirement: Raw provider output is captured per turn

For each provider turn that starts a CLI and whose settlement finalizes its capture ("Raw output is stored at settlement and kept 14 days" says when), the app SHALL build a raw output record: at most 64 KiB of stdout's opening lines and 512 KiB of its newest, with one marker between them giving the lines and bytes left out; the last 64 KiB of the stderr it kept; totals; a marker for each stdout refusal; and a marker wherever text is cut or kept only as its size. The opening lines are chosen while the CLI runs, as those whose sizes as captured fit 64 KiB together, a line over the 1 MiB step limit counting as its size marker; once the record is built, the ones that fit 64 KiB stay in the head, the first cut with a marker if it alone does not, and the rest become candidates for the newest lines. While the CLI runs, only the newest 8,192 lines after the head SHALL be held as candidates, so a tail of short lines can stop at that count before it fills 512 KiB. The head, tail and stderr budgets SHALL count the kept text as the bytes it adds to the stored record, its JSON-escaped UTF-8 length, after the last check and with every marker, so a record's stored size is bounded whatever its text; the live head counts bytes as captured. Stderr SHALL be kept only until the child refuses output (it fails, or stderr passes 128 KiB) or the capture cutoff passes; stderr read after that is counted in the totals only. When the turn ends the child early (an adapter refusal reaps it), stderr the child prints while it exits is still captured, and a secret it cuts off partway is cut, not kept. A turn SHALL have no record when its CLI fails to spawn, its capture time has run out, or raw output is off for the worker. Capture SHALL NOT change how the turn is read or what it settles to. Whether a turn captures is decided once, before its CLI starts. While the CLI runs, capture SHALL only copy and count its output. Parsing and redacting the record SHALL run once the turn's outcome is fixed (on the host, after settlement; on a VM, after the guest or tool worker sends its terminal frame), in units of bounded size, so it can delay other work by at most one unit at a time. A capture failure while the turn runs SHALL leave a record marked incomplete that keeps its totals, keeps the stdout lines captured before the failure only as size markers, and keeps nothing read after it; a turn whose finalization fails, misses its wait or reaches the capture cutoff SHALL have no record. Text and markers SHALL appear only on the routes that keep text (see "Provider credentials never enter raw output"); on any other route the record keeps its totals and flags only, and the scenarios below describe its totals.

#### Scenario: No record without a confirmed start or capture time

- **GIVEN** a turn whose CLI fails to spawn, and a VM turn whose capture cutoff has passed, or was never sent by an older coordinator, when its CLI closes
- **WHEN** each turn settles
- **THEN** each keeps its existing outcome and has no record.

#### Scenario: A CLI that starts but prints nothing

- **GIVEN** a Codex VM turn on an API key whose CLI spawns but writes no stdout before it fails
- **WHEN** the turn settles
- **THEN** it keeps its existing outcome, and its record holds no stdout text and totals of zero stdout lines.

#### Scenario: A long turn keeps its start and end

- **GIVEN** a Claude VM tool turn, under the tool-session output limits, whose stdout is 3 MiB in 4,000 lines of plain tool output text, which no rule shortens, and which then fails
- **WHEN** its raw output record is read
- **THEN** stdout holds the turn's first lines up to 64 KiB and its last lines up to 512 KiB, with one marker between them giving the omitted lines and bytes, and the totals say 3 MiB and 4,000 lines were read.

#### Scenario: A first line larger than the head

- **GIVEN** a host turn whose first stdout line is 70 KiB, followed by more short lines of tool output text than the 512 KiB tail holds once rendered
- **WHEN** its raw output record is read
- **THEN** stdout has no opening lines and starts with the marker giving the lines and bytes left out, followed by the newest lines.

#### Scenario: An oversized frame at the start

- **GIVEN** a Claude VM tool turn whose first stdout line is a 1.5 MiB image echo, followed by short lines
- **WHEN** its raw output record is read
- **THEN** stdout opens with that line's size marker and keeps the short lines after it in the head, as far as they fit.

#### Scenario: Escaped text is counted as stored

- **GIVEN** a turn whose newest stdout lines are numbered, valid provider frames whose tool output is mostly escaped control characters, so their rendered lines fit 512 KiB but their stored form does not, where only the stored-byte budget limits the tail: each line's stored form, with its separator, fits 512 KiB less the 256 bytes kept for markers on its own, the lines that fit number fewer than the 8,192 held after the head, and the work and walk limits are not reached
- **WHEN** its raw output record is stored
- **THEN** the tail keeps exactly the newest lines whose stored form fits 512 KiB less the 256 bytes it keeps for its markers, by number, and the stored stdout is at most 576 KiB.

#### Scenario: Stdout that spends the work budget

- **GIVEN** a Claude VM tool turn whose newest stdout lines are a dozen 900 KiB image echoes, and whose stderr is numbered plain-text lines that stay over 64 KiB after redaction
- **WHEN** its raw output record is read
- **THEN** stderr holds its newest lines with a marker giving the bytes left out, the two together within 64 KiB, however much work the stdout lines took.

#### Scenario: Output the child refuses

- **GIVEN** a host turn under the default limits whose CLI prints a line over the frame limit or passes the output limit partway through a chunk, and a Claude VM tool turn whose consumer falls behind until the queued-byte limit is passed
- **WHEN** the child refuses the output and the turn fails
- **THEN** the record holds a marker saying what was refused, its totals count the refused bytes and the rest of that chunk as refused, and output read after the failure is counted, not kept.

#### Scenario: Stderr over its limit and a partial line at refusal

- **GIVEN** a host turn whose CLI has printed half a stdout line when its stderr passes 128 KiB
- **WHEN** the child refuses the output and the turn fails
- **THEN** the record's stderr totals count the refused stderr bytes, and its stdout totals count the buffered half line as refused, with a marker.

#### Scenario: Unterminated last line

- **GIVEN** a turn that has not failed whose CLI exits after printing a last line with no newline
- **WHEN** the turn ends however `AgentChild` reports it
- **THEN** the record holds a marker giving the unterminated line's size, and the turn's outcome is the same as without capture.

#### Scenario: Capture fails

- **GIVEN** a turn whose capture throws while handling a line, and whose CLI then prints more stdout and stderr
- **WHEN** the turn finishes
- **THEN** the turn settles as it would have without capture, and its record is marked incomplete and keeps its totals, with the stdout lines captured before the error kept only as size markers and nothing from the output printed after it.

### Requirement: Raw output is redacted where the CLI runs

Before a raw output record leaves the process that ran the CLI, the app SHALL replace secrets, base64 data and encrypted reasoning with placeholders, and SHALL keep the provider's readable reasoning as text, wherever it appears. In stdout, the app SHALL look for JSON printed inside a string with a bounded scan for balanced candidates, parse each candidate up to four levels deep, redact its strings the same way and re-serialize it if anything in it changed; JSON nested deeper is redacted as text. A string whose candidates exceed the scan's restart, attempt or size limits, or whose candidate the remaining work budget can't parse or re-serialize, keeps only its size, and the frame's other values are kept; a frame whose walk itself the work budget refuses keeps only its size as a whole ("A line that can't be inspected safely"). Stderr is redacted as text and not searched for JSON. The app SHALL also keep streamed fragments in the provider's own stream events and any string over 256 KiB only as their size, cut control replies to the fields the recorder reviews, show home directories as `~`, and keep strings with their `\uXXXX` and `\/` escapes undone. Streamed fragments are Claude text, thinking and tool-input deltas, and Codex agent message, plan, reasoning, command output and file change deltas; the completed item carries the whole text. Encrypted reasoning is a Claude thinking block's `signature`, a `redacted_thinking` block's `data` and a `signature_delta`'s `signature`, where Claude's protocol carries reasoning: an `assistant` message's `message.content[]`, and a `stream_event`'s `event.content_block` on `content_block_start` and `event.delta` on `content_block_delta`; each SHALL become a marker giving its size. Codex app-server reasoning items carry no encrypted reasoning; Codex's raw response notifications, which the app does not request, are an unrecognized layout. The same shapes anywhere else, such as a tool result or a tool call's input, are ordinary text. Secrets SHALL be matched by exact value (plain, JSON-escaped and with escapes undone), by the `sk-` pattern (`sk-` followed by 16 or more letters, digits, `_` or `-`, wherever it starts, so a word that happens to contain one is redacted too), and by `Bearer` and JSON Web Token patterns. Base64 data is a run of 2,048 or more base64 or base64url characters with no break in it. A stdout line SHALL keep text only when its frame has a recognized provider layout and was walked within limits; otherwise only a size marker. A kept line that still holds a 10-character piece of a known value outside a key's public prefix, or a credential pattern, in any form the recorder reads SHALL keep only its size. These rules apply on the routes that keep text (see "Provider credentials never enter raw output"); on any other route the record keeps no text at all.

#### Scenario: A Bearer word is redacted with everything in its reach

- **GIVEN** a turn whose output prints `Bearer`, in any letter case, followed by colour codes, escapes or other formatting and then a token not known to the app
- **WHEN** its raw output record is read
- **THEN** the word, the next 64 characters, any further whitespace, escapes and colour codes, and the token they lead to, through to the next whitespace, are replaced by one placeholder; a string escaped more than four layers deep is kept only as its size, and past 32 layers of quoting everything from the word on is dropped; no `bearer` remains in the record.

#### Scenario: Secrets and images are redacted

- **GIVEN** a turn whose stdout echoes an image as base64, includes a `thinking` block with its signature, and prints the session capability, and whose stderr prints a `Bearer` header
- **WHEN** its raw output record is read
- **THEN** the image data, the signature and the capability are each replaced by a placeholder, the `Bearer` word and its value are replaced by one placeholder, the thinking text is kept, and the rest of each line beyond that reach is kept, with the changes this requirement lists.

#### Scenario: Secret-named environment values

- **GIVEN** a CLI environment with a variable whose name contains `TOKEN`, `KEY`, `SECRET`, `PASSWORD` or `CREDENTIAL` and whose value is 8 characters or more, and stderr that prints that value
- **WHEN** its raw output record is read
- **THEN** the value is replaced by a placeholder naming the variable.

#### Scenario: Claude reasoning

- **GIVEN** a Claude turn on an API key whose stdout includes a `thinking` block with its signature, a `redacted_thinking` block, and stream events carrying `thinking_delta` and `signature_delta`
- **WHEN** its raw output record is read
- **THEN** the thinking text is kept, the signature, the redacted data and the signature delta are each replaced by a marker giving their size, and each thinking delta is kept only as its size.

#### Scenario: Codex reasoning

- **GIVEN** a Codex turn on an API key whose app-server item notifications, and the turn notifications that carry those items, include a reasoning item with `summary` and `content` strings, and whose `item/reasoning/summaryTextDelta` and `item/reasoning/textDelta` notifications carry deltas
- **WHEN** its raw output record is read
- **THEN** the summary and content text is kept, each delta is kept only as its size, and each item's type and ID are kept.

#### Scenario: Secrets inside reasoning

- **GIVEN** a turn whose `thinking` text and a Codex reasoning summary each quote a known secret value and a `Bearer` token
- **WHEN** its raw output record is read
- **THEN** the value and the `Bearer` word with its reach are each replaced by a placeholder, and the rest of the reasoning is kept.

#### Scenario: A secret inside nested JSON

- **GIVEN** a tool that prints JSON holding another JSON document as a string, two and three levels deep, whose innermost value is a known secret containing `"` and `\`, beside an ordinary field
- **WHEN** its raw output record is read
- **THEN** each copy of the secret is replaced by a placeholder and the ordinary field is kept; the same holds for a `Bearer` token, whose placeholder stays inside its own string, and for a base64 image whose `/` characters are escaped at each level.

#### Scenario: A reasoning-shaped tool result

- **GIVEN** a Codex turn whose MCP tool returns a structured result holding an object with `type` `reasoning` and an `encrypted_content` string, a Claude tool call whose input holds a `redacted_thinking`-shaped object, and a real Claude `redacted_thinking` block
- **WHEN** its raw output record is read
- **THEN** the tool result's and the tool input's strings are kept, and only the real block's data is replaced by a marker giving its size; a `thinking_delta`-shaped object inside a tool result likewise keeps its text.

#### Scenario: A quoted Codex rollout

- **GIVEN** a turn whose reply or tool output quotes lines of a Codex rollout file holding `agent_reasoning` or `agent_reasoning_raw_content` events, their deltas, a `Reasoning` turn item with `summary_text` and `raw_content`, or a `reasoning` item with its summary and content parts
- **WHEN** its raw output record is read
- **THEN** those lines are kept as the reply or tool output they appear in, cut short or not, with the changes this requirement lists.

#### Scenario: A line that can't be inspected safely

- **GIVEN** a Claude VM tool turn whose stdout has a 1.7 MB image echo line and then an accepted frame with more than 100,000 values, and two other turns that each end on a line the parser refuses, one nested too deep and one not valid JSON
- **WHEN** they are captured
- **THEN** the image line, being over the 1 MiB step limit, the wide frame and each refused line are kept only as a marker giving their size.

#### Scenario: A small image echo

- **GIVEN** a Claude VM tool turn whose stdout ends with a recognized frame carrying a 200 KiB base64 image
- **WHEN** it is captured
- **THEN** the frame is kept with its other fields and the base64 replaced by a placeholder.

#### Scenario: An unrecognized frame layout

- **GIVEN** a Codex turn whose app-server sends a notification method the recorder does not recognize
- **WHEN** it is captured
- **THEN** the line is kept only as a fixed marker giving its size, and nothing from its method name is kept.

#### Scenario: Tool output is kept as tool output

- **GIVEN** a tool result whose text is an ordinary file's contents, including JSON cut short partway through
- **WHEN** it is captured
- **THEN** the text is kept, with the changes this requirement lists.

#### Scenario: Reasoning inside tool output

- **GIVEN** a Claude VM tool turn whose shell tool prints lines of the agent's own transcript containing `thinking` blocks, and another tool result holding a file with JSON shaped like a reasoning block
- **WHEN** they are captured
- **THEN** in both, the reasoning is kept as tool output, with the changes this requirement lists; a signature in it is kept unless it is a base64 run of 2,048 characters or more.

#### Scenario: Plain-text transcript excerpt in tool output

- **GIVEN** a Claude VM tool turn whose shell tool prints a reasoning passage from the agent's transcript as plain text, without its JSON wrapper
- **WHEN** it is captured
- **THEN** the text is kept, with the changes this requirement lists.

### Requirement: Provider credentials never enter raw output

The app SHALL keep text only on these routes: Claude VM subscription, and an API key from the CLI's environment, on the host or in the VM. On the Claude VM route, it SHALL redact the token the turn started with by exact value, and every `sk-ant-` token by pattern. A turn mounts only the token version it started with, which never changes, so a token saved during the turn is covered by the pattern alone. On any other route, including Codex subscription, host subscription and any route it does not recognize, the record SHALL keep only its totals and be marked withheld.

#### Scenario: Supported routes, checked with canaries

- **GIVEN** a fake CLI that prints inert canary credentials on stdout and stderr, run as a Claude VM tool turn with a subscription token, and as a host turn with each provider's API key
- **WHEN** each turn settles and its record is stored, read and downloaded
- **THEN** no canary appears in a worker frame for the VM turn, nor in any stored row, read response or download, and the turns' other text is kept.

#### Scenario: Claude token saved during a turn

- **GIVEN** a Claude VM tool turn during which the operator saves two new `sk-ant-` tokens one after the other, and a CLI that prints both and the token it started with
- **WHEN** the record is finalized, stored and read
- **THEN** none of the three tokens appears in the worker frame, the stored row or the read response.

#### Scenario: Routes without fixed credentials

- **GIVEN** a Codex VM subscription turn whose account file holds an opaque canary token, and a host turn on a subscription route
- **WHEN** each record is finalized, stored and read
- **THEN** each record has no text, keeps its totals and is marked withheld, the canary appears nowhere, and each turn's outcome is unchanged.

### Requirement: VM turns carry their raw output

A VM turn's record SHALL follow its unchanged terminal frame as a separate trailing frame, for finished and failed turns. The outcome SHALL come from the terminal frame alone; each receiver SHALL wait at most 500 ms, and never past the capture cutoff, for the trailing frame, and SHALL drop a late, unreadable, invalid or oversized record, or one with text on a route that keeps none. A record's budgets SHALL keep its serialized size within the 4 MiB frame limit whatever its text. In the scenarios below, a record retained is one that arrived within the wait and that storage accepted. A journal-recovered turn SHALL have no record, nor SHALL a turn whose connection either side closes, or that is lost or cancelled, before the receiver reads its final frame, including a turn the coordinator fails after dispatch.

#### Scenario: A failed VM tool turn

- **GIVEN** a Claude VM tool session whose turn fails because the adapter refuses a frame of a recognized layout that it does not expect at that point
- **WHEN** the coordinator settles it
- **THEN** the turn's failure and its raw output record are both retained, and the record's stdout contains the frame the adapter refused.

#### Scenario: A direct guest turn

- **GIVEN** a VM turn that its tool worker runs to the end and finishes
- **WHEN** the guest relays the worker's outcome and record, and the coordinator settles the turn
- **THEN** its record is retained.

#### Scenario: A record at every limit

- **GIVEN** a Claude VM tool turn whose stdout head, stdout tail and stderr are each filled to their budget with control characters
- **WHEN** the tool worker sends the turn's outcome and record
- **THEN** the record fits the frame and, when it arrives within the receivers' wait, is retained.

#### Scenario: A record that would break the frame

- **GIVEN** a tool worker or guest whose record fails its schema or would exceed the frame limit, and another whose trailing record frame is stalled by the relay until the capture cutoff
- **WHEN** each sends the turn's outcome
- **THEN** each outcome settles from its terminal frame as it would have, and the turn shows no saved output.

#### Scenario: An invalid trailing record

- **GIVEN** a valid terminal frame followed by a trailing record frame whose stdout exceeds its limit, or whose record has an unknown field
- **WHEN** the coordinator reads it
- **THEN** the record is dropped, the outcome and any failure are retained as before, and the turn shows no saved output.

#### Scenario: Mixed versions

- **GIVEN** a guest built before raw output capture with a new coordinator, or a new guest with a coordinator built before it
- **WHEN** one of its turns finishes or fails
- **THEN** the turn settles as before, and the turn shows no saved output.

#### Scenario: Guest and coordinator with different budgets

- **GIVEN** a guest whose record uses the 512 KiB tail, sent to a coordinator that still checks stdout text at 256 KiB of UTF-8, and a guest with the older limit of 256 KiB of UTF-8 stdout text sent to a coordinator with the new budgets
- **WHEN** each turn finishes
- **THEN** the first record is dropped if its stdout passes the older limit and retained otherwise, the second is retained whatever its text, and each turn settles from its terminal frame.

#### Scenario: Cancelled VM turn

- **GIVEN** a VM turn cancelled by the operator, whose connection is closed before the guest's final frame
- **WHEN** the turn settles as cancelled
- **THEN** it has no record.

### Requirement: Raw output is stored at settlement and kept 14 days

The runner SHALL store a turn's record in a transaction of its own after that turn's settlement commits, with the state the turn settled to, at most once per attempt and turn. A turn that started no CLI, whose reap is unconfirmed, or whose settlement no longer owns the turn SHALL have no record. The worker SHALL store and sweep only through one raw output connection opened at startup, when the role, database and server have room for it. It SHALL store records only when a startup check on that connection finds that the database can't log a bound value; otherwise it SHALL store none, and still sweep while that connection stays open. If that connection can't be opened, or is lost, storage and the sweep SHALL stop until the worker restarts. A store or sweep whose statement fails or is cut, as behind a lock, SHALL lose only that record or run, provided any cancel request sent is confirmed ended and the connection then rolls back within a bound. Otherwise the connection is lost. Storing the record SHALL NOT delay or change the settlement, and the turn SHALL NOT wait for it; when the store cannot keep up, is behind a lock or the worker is shutting down, the record MAY be lost. A record SHALL read as unavailable 14 days after capture, and an hourly sweep SHALL delete it after that; application archives SHALL NOT contain records.

#### Scenario: Each settled state stores its record

- **GIVEN** host turns that settle as `finished`, `waiting_input`, `queued` for pending input, `failed`, `interrupted`, `waiting_for_login`, `resume_unavailable` and `cancelled`
- **WHEN** each settles, with the writer free
- **THEN** each stores one record with the state it settled to.

#### Scenario: The writer is full or stopping

- **GIVEN** a turn that settles while the writer already holds its limit of records, or while the worker shuts down
- **WHEN** the turn settles
- **THEN** its settlement commits unchanged and the turn returns without waiting, and it may have no record.

#### Scenario: A settlement replayed after a fence refusal

- **GIVEN** a turn whose settlement is refused by the supervisor fence and replayed
- **WHEN** the replay commits
- **THEN** exactly one raw output record exists for that attempt and turn.

#### Scenario: The store fails

- **GIVEN** a turn whose record the database refuses
- **WHEN** the turn settles
- **THEN** the outcome, capability revocation and slot release commit, and the turn shows no saved output.

#### Scenario: A backup holds the table

- **GIVEN** a running worker, and a backup whose share lock on the raw output table outlasts a store's and a sweep's lock waits
- **WHEN** a turn's store and a sweep run behind the lock, and the backup then finishes
- **THEN** the turn settles as it would have, that store's record is lost, the sweep's run ends without deleting, and later stores and sweeps work on the same connection without a restart.

#### Scenario: A later claim moves past the turn first

- **GIVEN** a settled turn whose session a later claim has moved to its next turn before the record is stored
- **WHEN** the runner stores the record
- **THEN** the record is stored under the earlier turn, the one that ran, and the claim does not wait for it.

#### Scenario: A turn that timed out before admission or was cancelled

- **GIVEN** a host turn cancelled by the operator after its CLI printed output, and a host turn requeued after its CLI started but timed out before admission
- **WHEN** each settles
- **THEN** each turn's record is stored with the state it settled to, though the error it settled with replaced the provider's.

#### Scenario: Turns with no record

- **GIVEN** a turn put back on the queue because no capacity was free, a turn whose CLI executable is missing, a Codex VM turn whose launch wrapper finds the account lock held, a turn on a retired profile, a turn left with an unconfirmed reap, and a stale settlement whose slot was already released
- **WHEN** each is handled
- **THEN** none of them has a record.

#### Scenario: Storage cap

- **GIVEN** a raw output table already holding its cap of 5,000 records
- **WHEN** another turn settles, and later the sweep deletes expired records and a further turn settles
- **THEN** the first turn settles as it would have with no record stored and a fixed event saying the cap was reached, and the later turn's record is stored.

#### Scenario: The database could log stored values

- **GIVEN** a worker whose coordinator role still has a parameter-logging limit other than `0`
- **WHEN** it starts, turns settle and the sweep runs
- **THEN** it logs `raw_output_logging_unsafe`, stores no record, settles each turn as it would have, and, while its raw output connection stays open, still deletes expired records.

#### Scenario: Sweep backlog

- **GIVEN** a seeded backlog of expired records larger than one run's budget
- **WHEN** the sweep runs
- **THEN** each run deletes at most its budget and stops at shutdown, and later runs clear the rest, unless raw output has stopped for the worker. Reads still treat expired records as unavailable either way.

#### Scenario: Old records are swept

- **GIVEN** a raw output record captured 15 days ago and one captured 2 days ago
- **WHEN** the sweep runs as the runner role
- **THEN** the older one is deleted and the newer one is kept, and the session's failure and history are unchanged.

#### Scenario: Application archive

- **GIVEN** a database holding raw output records
- **WHEN** an application archive is made and restored
- **THEN** the restored database has the table and no records.

### Requirement: Raw output reads are scoped

The app SHALL offer an attempt's turn list, newest first and at most 50, with each turn's availability and, when available, its capture metadata but no text; and one turn's redacted stdout and stderr. A turn without a record captured in the last 14 days SHALL read as unavailable, with no reason. Both reads SHALL apply the session failure read's authority; a read outside it, or of an unknown attempt or turn, SHALL return not found.

#### Scenario: Turn list without text

- **GIVEN** an attempt with three turns, two with records and one without
- **WHEN** its raw output list is read
- **THEN** it returns the three turns newest first, two available with their metadata and one unavailable, and no stdout or stderr text.

#### Scenario: Expired before the sweep

- **GIVEN** a record captured 15 days ago that the sweep has not yet deleted
- **WHEN** its list and turn are read
- **THEN** the turn reads as unavailable.

#### Scenario: Legacy attempt

- **GIVEN** an attempt whose turns all ran before this change
- **WHEN** its list and one of its turns are read
- **THEN** every turn reads as unavailable, and neither read is an error.

#### Scenario: Unknown turn or read outside scope

- **GIVEN** an attempt with two turns whose command belongs to the caller, and another attempt whose command belongs to another actor or target
- **WHEN** turn 3 of the first, or any part of the second, is read
- **THEN** the read returns not found.

### Requirement: Raw output button

A failed attempt SHALL offer a Raw output button for that attempt wherever its failure is summarized: Agents page rows, Processing rows, the session drawer, the session page header and each failed earlier attempt on the session page. The button SHALL show whether or not debug mode is on, without expanding Failure details, and even when the diagnostic can't be read. With debug mode on, the session page header SHALL offer it for every session's current attempt.

#### Scenario: Failed session with debug mode off

- **GIVEN** a failed Research session and debug mode off
- **WHEN** its Agents page row shows collapsed and the operator activates Raw output
- **THEN** the dialog opens for its current attempt, and the row still shows no code or ID.

#### Scenario: An earlier failed attempt

- **GIVEN** a session whose first attempt failed and which was started fresh
- **WHEN** the operator activates Raw output on the first attempt's divider on the session page
- **THEN** the dialog lists the first attempt's turns, not the current attempt's.

#### Scenario: Diagnostic can't be read

- **GIVEN** a failed session whose failure details read fails
- **WHEN** its Processing row shows
- **THEN** the Raw output button still shows and opens the dialog.

#### Scenario: Running session with debug mode off

- **GIVEN** a running Examine session and debug mode off
- **WHEN** its session page and Processing row render
- **THEN** no Raw output button is shown.

### Requirement: Raw output dialog

The Raw output dialog SHALL be marked as raw output and list the attempt's newest 50 turns, saying when there are more; from a failure it SHALL select that failure's turn, else the newest turn. It SHALL show a turn's stdout or stderr with Copy and Download and notes on omitted, redacted, withheld and unsaved output, read text only when shown, keep it only while open, and change nothing.

#### Scenario: Finished session in debug mode

- **GIVEN** a finished Examine session with two turns and debug mode on
- **WHEN** the operator activates Raw output on its session page
- **THEN** the dialog lists both turns, and opening the older one reads only that turn's text.

#### Scenario: The failure's turn has no record

- **GIVEN** an attempt whose turn 3 settled `interrupted` with a retained diagnostic and its record dropped
- **WHEN** the operator opens Raw output from that failure, and again after the attempt is resumed and turn 4 finishes
- **THEN** the first time the list gives `failure_turn` 3 and the dialog selects turn 3 and says no output is saved for it; the second time the list has no `failure_turn` and the dialog selects turn 4.

#### Scenario: Failed turn with no saved output

- **GIVEN** a failed attempt whose only turn's record is older than 14 days
- **WHEN** the operator opens Raw output from its failure
- **THEN** the dialog selects that turn and says no output is saved for it, and the failure summary and recovery still show.

#### Scenario: More than 50 turns

- **GIVEN** an attempt with 51 turns
- **WHEN** the operator opens Raw output
- **THEN** the dialog lists the newest 50 and says older turns are not shown.

#### Scenario: Session with no turns

- **GIVEN** a queued session that has not run a turn, and debug mode on
- **WHEN** the operator opens Raw output from its session page
- **THEN** the dialog says the session has no turns yet.

#### Scenario: Debug mode turned off while open

- **GIVEN** the dialog opened from a finished session in debug mode
- **WHEN** debug mode is turned off
- **THEN** the dialog closes, its text is discarded, and the button is no longer shown.

### Requirement: Stage tool sets

For sessions whose input is `/7`, the intake tool server SHALL add these tools to the common set, which is the list in "Session tool boundary":

- Every stage: flag.
- Examine: read_batch with full readings, inspect_region, match_logo and read_guide.
- Research: read_lot, read_vocabulary, match_logo and read_guide, and read_tags when its input was sealed with Auto tags on.
- Images: read_lot, inspect_region, preview_images, propose_images and read_guide.

This requirement does not change the guest built-in and web tools a shared VM profile adds outside the intake tool server.

#### Scenario: Images has no vocabulary

- **GIVEN** an Images session of `shared-vm-agent/4`
- **WHEN** admission compares its intake tool list
- **THEN** the list holds the common tools plus flag, read_lot, read_guide, inspect_region, preview_images and propose_images, and nothing else.

### Requirement: Sessions start from a sealed brief

A session whose input is `/7` SHALL start from a brief sealed into its input: the batch and its instructions, the human-provided facts marked as human, the questions already asked about its subject, the evidence it may fetch with the regions earlier stages used, the lot's match state, and its stage's additions (`docs/agent-sessions.md` §2.2). The opening SHALL render it within its budget and say when `read_lot` or `read_batch` holds the rest.

#### Scenario: Research starts with Examine's findings

- **GIVEN** Examine identified a lot from a photo region read as "16.000 ECS 2338" and slip line 4
- **WHEN** the lot's Research session starts
- **THEN** its opening holds the identity with its id, both observations with their readings and regions, the operator's facts, the asked questions and the evidence list.

#### Scenario: Brief edited between pages

- **GIVEN** a session that read page one of its lot's current view at revision 5
- **WHEN** the operator edits the lot, and the session asks for page two with the returned token
- **THEN** page two comes from revision 5 and says that a newer revision exists.

### Requirement: Research and Images sessions serve lot groups

For `/7` work, a Research or Images session SHALL serve a lot group: 1 to N lot jobs of its stage, all in the same mode at claim, in one batch, taken at claim, oldest first, from queued lots that Match allows and that are neither superseded nor stale. N SHALL be the attempt's sealed cap for its stage. A lot that becomes ready after the claim SHALL go to a new session. Each lot SHALL keep its own job, and the session SHALL hold one concurrency slot.

A lot whose own inputs no session can take SHALL stay queued with no session, and a session SHALL still be able to take the stage's other lots under the sealing rules below: one whose linked Part has a selected attachment, or one with no photo or meaningful note left. Processing SHALL show such a lot's reason and what to change. Once the operator removes that reason, later claims SHALL treat the lot like any other queued lot, with no other action. A lot whose own notes or media are over what one session input can hold, with no such attachment selected, SHALL fail on its own, and the stage's other lots SHALL still be claimed.

#### Scenario: Three lots in one session

- **GIVEN** a Research cap of 5 and three lots decided as new Parts while a fourth waits on its match question
- **WHEN** a Research session is claimed
- **THEN** it serves the three decided lots, and the fourth joins a later session once decided.

#### Scenario: A lot whose Part has a selected attachment

- **GIVEN** a concurrency slot to spare and two lots of a batch with a note, queued for Research, one of them linked to a Part with a selected attachment
- **WHEN** the claim runs after 20 seconds with no lot queued
- **THEN** a session serves the other lot, and the linked lot stays queued with a reason naming its Part's attachment.
- **WHEN** the operator sets the attachment to Not chosen
- **THEN** a later claim takes the linked lot.

### Requirement: Lot groups are sealed when a session can start and the queue is still

The claim SHALL seal a lot group only when a session queued now could take a concurrency slot: fewer queued sessions that could start are waiting for a slot than slots are free under the session limit. A queued session that can't start, as "Sessions that can't start hold nothing back" in processing-coordination says, SHALL NOT count, while one put back to wait for a free VM connection SHALL. It SHALL also wait until no lot still queued has joined or rejoined the stage's queue in that batch within a quiet period of 20 seconds, unless the claim can fill a group to the stage's cap or the oldest lot it can take has been queued for 60 seconds. A lot the claim cannot take now SHALL NOT end the quiet period, however long it has been queued. Until then the lots SHALL stay queued with no session.

#### Scenario: Lots that become ready seconds apart

- **GIVEN** a Research cap of 5, a concurrency slot to spare and two lots of one batch whose Research is queued 10 seconds apart
- **WHEN** 20 seconds have passed since the second lot was queued
- **THEN** one Research session is claimed and serves both lots, and no session was claimed for the first lot alone.

#### Scenario: No slot to spare

- **GIVEN** every concurrency slot is held or already awaited by a queued session that could start
- **WHEN** lots are queued for Research
- **THEN** they stay queued with no session until a slot is to spare.

#### Scenario: A full group does not wait

- **GIVEN** a Research cap of 2, a concurrency slot to spare and three lots queued for Research within a second
- **WHEN** the claim next runs
- **THEN** one session is claimed with the two oldest lots, and the third waits for the quiet period.

#### Scenario: One lot is queued again and again

- **GIVEN** a Research cap of 5, a concurrency slot to spare, one lot queued for Research and another that is queued again every 10 seconds
- **WHEN** the first lot has been queued for 60 seconds
- **THEN** the next claim seals a session that serves it.

### Requirement: Lots per session settings

Settings › Agents › Sessions SHALL hold "Lots per Research session" and "Lots per Images session", each an integer from 1 to 20, defaulting to 5 and 8, sealed into each new `/7` Research and Images attempt. A cap of 1 SHALL give one-lot sessions.

#### Scenario: Cap changed mid-batch

- **GIVEN** a running Images session sealed with a cap of 8
- **WHEN** the operator sets the cap to 2
- **THEN** the running session keeps its lots, and the next Images session takes at most 2.

### Requirement: Per-lot handling inside a group

Each lot section of the brief SHALL hold the lot's identity, observations, human facts, asked questions, evidence and match state and mode. `read_lot` SHALL return only lots in the group. A lot waiting on Match SHALL not stop the session's other lots.

#### Scenario: One lot pauses in identify mode

- **GIVEN** a Research session identifying two lots
- **WHEN** one lot's amendment opens a match question
- **THEN** the session keeps working on the other lot, and resumes the first when its mode arrives.

#### Scenario: Late candidate for one lot

- **GIVEN** a running Images session serving lots A and B
- **WHEN** a match note from lot A's Research adds an alias, and the new search finds a candidate without changing A's identity revision
- **THEN** only lot A's membership is held: a `match_hold` item reaches the running turn on its own control path, ahead of any pending chat for A and without advancing A's cursor or applying a mode, the session stops work on A at the end of its turn, publishes B's proposal while the question is open, and resumes A when its mode arrives.

### Requirement: Media scope in a lot group

Grouped media tools SHALL infer the lot when exactly one active member holds all the requested media. When several members qualify, the caller SHALL supply an active `lot_id` whose scope holds every requested version. Media delivery SHALL remain bound to that member through completion.

#### Scenario: Two lots share a photo

- **GIVEN** lots A and B share a photo in an Images session
- **WHEN** the session previews it without naming a lot
- **THEN** the tool asks for the lot ID before rendering
- **AND** a subsequent preview naming B can complete if A leaves while it renders.

#### Scenario: A peer cites a shared page after delivery

- **GIVEN** the session received a page for lot A and recorded its release
- **WHEN** lot B cites the page on the same attempt after A leaves
- **THEN** the citation is accepted if the page is in B's own evidence scope, with no second fetch required
- **AND** a citation outside B's scope is refused.

### Requirement: Skipped lots leave their group

When a decision skips a stage for a lot held in that stage's group, such as already imported for a held Images lot, its membership SHALL end as finished. Its peers SHALL continue, and the session SHALL settle when no active member remains.

#### Scenario: Held Images lot decided as already imported

- **GIVEN** an Images session whose lot A is held on a late candidate while lot B runs
- **WHEN** lot A is decided as already imported
- **THEN** A's membership ends as finished and B continues; had A been the last active member, the session would settle.

### Requirement: Typed stage outputs

Each agent stage SHALL publish only its own output kind: `examine-identity/2` and `examine-facts/1` for Examine, `research-identity/1` and `research/1` (each with match notes) for Research, and `images/1` for Images. Research MAY publish `research-identity/1` in identify mode and in any later mode. An `examine-facts/1` SHALL hold any of quantity, packaging, date code, condition and NOS signals, and a quantity with a value SHALL state its basis; a field the identity holds SHALL be refused in it. The server SHALL refuse a proposal of another kind, or carrying fields the stage or its mode may not propose.

#### Scenario: Images can't research

- **GIVEN** an Images session
- **WHEN** it proposes a category or description
- **THEN** the proposal is refused with a correctable validation result naming the disallowed fields.

#### Scenario: An identity field among the facts

- **GIVEN** an Examine session with a lot whose maker it read from a logo
- **WHEN** it publishes the lot's facts with a maker, and then again with only a date code
- **THEN** the first is refused with a correctable validation result naming the field, and the second is accepted.

### Requirement: Proposals name their lot

For `/7` work, an Examine proposal SHALL name any live lot of its batch, and a Research or Images proposal SHALL name an active member of its session's group, and the server SHALL refuse one naming another lot.

#### Scenario: A lot outside the group

- **GIVEN** a Research session serving lots A and B, and Examine leading the same batch
- **WHEN** Research proposes for lot C and Examine proposes for lot C
- **THEN** Research's proposal is refused naming the lot, and Examine's is accepted.

### Requirement: Human facts take precedence

`/7` stage packs SHALL weigh human-provided facts above the evidence as the agent reads it, that evidence above earlier stages' readings, and those above web sources. When evidence contradicts a human fact, the session SHALL ask once, citing the conflict, and SHALL NOT replace the human value.

#### Scenario: Doubting a correction

- **GIVEN** an operator-corrected reading that a datasheet appears to contradict
- **WHEN** Research proposes
- **THEN** it uses the operator's value or asks one question naming the reading, the datasheet and the conflict.

### Requirement: Questions are not asked twice

In a session whose input is `bench-intake-input/7`, a publishing `ask` SHALL return the existing question, storing nothing, when an open or answered question already covers the same subject and overlapping fields, unless the new question names evidence or a conflict the earlier one did not, or names the open question it replaces. A `preview: true` ask SHALL bypass this check, store no question and follow BI-019's preview rules, including its temporary renders.

#### Scenario: Examine already asked

- **GIVEN** an answered question on the lot about identity and quantity, and a `/7` Research session
- **WHEN** Research asks about the same fields with no new evidence or conflict
- **THEN** ask returns the answered question and its answer, and nothing new appears in Needs you.

#### Scenario: Preview beside an existing question

- **GIVEN** an open question on the lot's quantity in a `/7` session
- **WHEN** the session previews a new quantity question with figures, then publishes it with no new evidence
- **THEN** the preview is answered under BI-019's preview rules rather than with the existing question, and the publishing call returns the existing question.

#### Scenario: Replacing an open question

- **GIVEN** an open question on the lot's quantity in a `/7` session
- **WHEN** the session publishes a quantity question with no new evidence that names the open question as the one it replaces
- **THEN** the new question is stored and the earlier one closes as replaced.

### Requirement: Image and logo tools run in the app

`inspect_region`, `preview_images` and `match_logo` SHALL run in the media decoder on the retained original the session may fetch, and return their images and results to the agent within the frame and image limits. `preview_images` SHALL render a recipe exactly as approval would derive it. `propose_images` SHALL publish only recipes whose source versions are in scope for the lot it names. No Images output SHALL carry marks.

#### Scenario: Preview then propose

- **GIVEN** an Images session with a photo of a single diode
- **WHEN** it previews a recipe with a quarter turn and a 3.5° straightening and then proposes it
- **THEN** the recipe render behind the preview and the later derived crop are the same pixels before montage labels, downscaling or encoding, the montage depicts that render, and the proposal names the source version and recipe.

#### Scenario: Marks stay out of Images

- **GIVEN** a lot whose open question shows a picture of its label with the agent's circle
- **WHEN** an Images session proposes a crop of the same region and the operator confirms it
- **THEN** the derived crop and its stock attachment have no marks drawn in.

### Requirement: Stage guides on demand

`read_guide` SHALL return named sections of the stage's guide, sealed with the profile, ported from the repository's skills (cropping rules, logo look-alikes, research sources and traps, transcription rules).

#### Scenario: Look-alike logos

- **GIVEN** an Examine session unsure between two similar maker's marks
- **WHEN** it calls read_guide for the logo look-alikes section
- **THEN** it receives that section's text, the same for every session of the profile.

### Requirement: Stage sessions get only live groups' instructions

For sessions whose input is `/7`, the batch's saved instructions SHALL reach the session, in its brief and through its inbox, only for the batch and for evidence groups that are not retired. A sealed brief keeps what it sealed; a later ungroup reaches the session through its current view.

#### Scenario: Group ungrouped before a session starts

- **GIVEN** a batch with an instruction saved for an evidence group that the operator then ungroups
- **WHEN** a `/7` Research session is queued or replaced for one of its lots
- **THEN** neither its brief nor its inbox holds the group's instruction, and the batch's own instruction reaches it.

#### Scenario: Earlier attempt's pending instruction

- **GIVEN** an earlier attempt with an unacknowledged instruction for a group the operator has since ungrouped
- **WHEN** a `/7` attempt is queued on the same lineage
- **THEN** that instruction is withdrawn and never given to the `/7` session, and stays in the history if the earlier attempt was given it.

#### Scenario: Pending instruction withdrawn

- **GIVEN** a `/7` session that has not yet read an instruction for an evidence group
- **WHEN** the operator ungroups the group
- **THEN** the session is never given the instruction, isn't woken for it and doesn't show it in its history, while instructions it was already given stay there.

### Requirement: VM web tool sessions run under the stage profile

VM tool sessions with the web tool surface SHALL run under `shared-vm-agent/4`, the `/7` stage profile, with its own fixed instructions, instruction digest and tool profile version. No attempt SHALL be sealed or run under `shared-vm-agent/2` or `shared-vm-agent/3`, and the server SHALL refuse either as its configured profile.

#### Scenario: Retired VM profile configured

- **GIVEN** `INTAKE_PROCESSING_PROFILE` set to `shared-vm-agent/3`, or to `shared-vm-agent/2` as today
- **WHEN** the web process or the session worker starts
- **THEN** it refuses the profile as unsupported and serves no request and claims no work.

#### Scenario: Web access under the stage profile

- **GIVEN** a new `/7` Research session on `shared-vm-agent/4` with public web pages allowed
- **WHEN** it runs
- **THEN** the new session has the web tool surface under `/4`.

### Requirement: Every agent value carries a confidence level

Every value an agent gives SHALL carry one confidence level, High, Medium or Low: an observation's readings, each candidate, the maker and the NSN of Examine's identity, each of Examine's facts that has a value, each catalogue value of a Research proposal, and each identity value of Research's identity amendment. The server SHALL refuse an agent's value with no level or with any other uncertainty label.

#### Scenario: A reading without a level

- **GIVEN** an Examine session recording an observation
- **WHEN** it gives the markings with no confidence level, and then again with Medium
- **THEN** the first call is refused with a correctable validation result naming the missing level, and the second is recorded.

### Requirement: Confidence says nothing about sources

Whether a value's sources conflict SHALL NOT be a confidence level, and a reading the operator entered or corrected SHALL carry no level.

#### Scenario: Sure of a value whose sources conflict

- **GIVEN** a Research session with a datasheet giving 16 MHz and a distributor page giving 12 MHz
- **WHEN** it proposes 16 MHz at High with the distributor's value as an alternative
- **THEN** the proposal is accepted, the value is High, and its sources are reported as conflicting.

### Requirement: Values name their own sources

Each value of an Examine output MAY name its own sources from among the sources its proposal relies on: observations of its lot, evidence versions, notes and answers. Each value of Examine's identity, and a quantity that has a value, SHALL name at least one. The server SHALL refuse a value naming a source its proposal does not rely on, and an identity or facts record relying on an observation of another lot.

#### Scenario: Quantity with no source

- **GIVEN** an Examine session with a lot of one bag
- **WHEN** it publishes the lot's facts with a quantity naming no source, and then again with the quantity naming a photo and a condition naming none
- **THEN** the first is refused with a correctable validation result naming the quantity's sources, and the second is accepted.

#### Scenario: A source the record does not rely on

- **GIVEN** an Examine session publishing a lot's facts
- **WHEN** the date code names an observation that the record does not list among its relied-on sources, and then again with the observation listed
- **THEN** the first is refused with a correctable validation result naming the source, and the second is accepted.

#### Scenario: Another lot's observation

- **GIVEN** an Examine session with lots A and B
- **WHEN** it publishes lot A's facts relying on an observation of lot B
- **THEN** the record is refused naming the observation.

### Requirement: A Research value may cite a listed web page

A Research value MAY cite a web page that its proposal lists among its own sources. The server SHALL refuse a value citing a web page the proposal does not list. A web page SHALL stay a source the agent reported and SHALL NOT be a relied-on source.

#### Scenario: A web page behind one value

- **GIVEN** a Research session that read a manufacturer's datasheet page and lists it among its proposal's sources
- **WHEN** it proposes a frequency citing that page, and a tolerance citing a page the proposal does not list
- **THEN** the frequency's source is accepted and shown as reported by the agent, and the proposal is refused naming the tolerance's source.

### Requirement: Source kinds

A value MAY say what kind of source it came from: a label, a packing slip, handwriting, a distributor's page, the manufacturer's page or a datasheet. The server SHALL refuse, as correctable, a Research value whose kind none of its own sources can be: a page or datasheet kind needs a web page or a file, and a label, packing slip or handwriting needs a source other than a web page. Whose page a web page is SHALL be the agent's word, shown as such. A source kind SHALL NOT change a value's confidence, its use or whether it is imported.

#### Scenario: A value from the manufacturer's page

- **GIVEN** a Research session that read a part's page on its manufacturer's site
- **WHEN** it proposes the Part's name citing that page as a manufacturer's page
- **THEN** the proposal is accepted, and Review names the source kind "Manufacturer page" beside the proposed value and lists the page as reported by the agent

#### Scenario: A label kind with only a web page

- **GIVEN** a Research session
- **WHEN** it proposes a name of kind label that cites only a datasheet's web page
- **THEN** the proposal is refused naming the value's source kind

### Requirement: A field an agent could not determine

Examine's facts SHALL be able to say that a field could not be determined, with why and with no value or confidence level.

#### Scenario: Illegible date code

- **GIVEN** a lot whose date code is scratched off
- **WHEN** Examine publishes the lot's facts with the date code not determined, saying the code is scratched off
- **THEN** the record is stored with the reason and no date code value, and a later facts record for the lot that gives a date code supersedes it.

### Requirement: Host sessions run under the host stage profile

Provider sessions run directly on the host SHALL run under `native-agent/3`, which seals only `bench-intake-input/7` inputs, keeps `native_unverified`, and has its own base instructions, stage packs and guides, each pinned by digest and checked at claim and by `read_guide` as for `shared-vm-agent/4`. The web process and the session worker SHALL refuse `native-agent/2` and `shared-vm-agent/1` as their configured profile.

#### Scenario: Host lot session seals a stage input

- **GIVEN** a server configured with `native-agent/3`, saved Agent settings resolving Research to Claude, and a lot whose Match allows Research
- **WHEN** a lot group claims the lot
- **THEN** the lot's input is `bench-intake-input/7` with profile `native-agent/3`, the stage tool profile current `/7` inputs seal, the host Research pack's digest and `session_route` `local`, and its web setting sealed off

#### Scenario: Host pack changed after sealing

- **GIVEN** a queued `native-agent/3` attempt whose stored Research pack no longer gives the digest its input sealed
- **WHEN** the session worker claims it
- **THEN** the claim refuses it as `agent_input_invalid` and no provider turn starts

#### Scenario: Retired host or plain VM profile configured

- **GIVEN** `INTAKE_PROCESSING_PROFILE` set to `native-agent/2` or `shared-vm-agent/1`
- **WHEN** the web process or the session worker starts
- **THEN** it refuses the profile as unsupported and serves no request and claims no work

#### Scenario: Host Research without web

- **GIVEN** a `native-agent/3` Research session in full mode whose brief and evidence hold no datasheet
- **WHEN** it publishes `research/1` with a `datasheet.url`
- **THEN** the publication is refused as `web_source_unavailable`, a correctable result, nothing is stored, and the session can publish again citing only delivered evidence, notes and proposals; a datasheet given as a retained batch PDF (`datasheet.version`) with delivered sources is accepted

### Requirement: Synthetic sessions run only on the host

`synthetic-session/1` SHALL run only in the host session worker, on the local route. The web process and the session worker SHALL refuse at startup an `INTAKE_SYNTHETIC_ROUTE` other than `local` with `unsupported_synthetic_route`. No synthetic manifest SHALL run in a guest, and no VM lane SHALL be offered without a provider.

#### Scenario: Bridge route configured

- **GIVEN** `INTAKE_SYNTHETIC_ROUTE=bridge` on the web process or the session worker, with or without a database
- **WHEN** it starts
- **THEN** it exits with `unsupported_synthetic_route` before listening or claiming work

#### Scenario: Synthetic manifest reaches a guest

- **GIVEN** a guest that receives a command whose manifest is `synthetic-session/1`
- **WHEN** it validates the manifest
- **THEN** it refuses with `invalid_profile` and starts nothing

#### Scenario: Relay without a provider route

- **GIVEN** `tooling/deployment/bridge/relay.mjs` started with no subscription flag and no `INTAKE_VM_API_KEY_PROVIDER`
- **WHEN** it starts
- **THEN** it refuses to run and offers no lane, and a coordinator that receives a `bench-lane/2 none none plain` offer closes the connection

### Requirement: Examine gives question material for a doubtful field

A `/7` Examine record SHALL carry question material for each field that asks (MPN, manufacturer, quantity, packaging, date code and condition) that it gives at Low or could not determine: a prompt, optional figures, and whether a typed answer makes sense. The app SHALL refuse a record that leaves material out, as correctable, naming each field.

#### Scenario: Material left out

- **GIVEN** a `/7` Examine lead
- **WHEN** it publishes a lot's facts with a quantity of 50 at Low and no question material
- **THEN** the record is refused as correctable, naming the quantity, and nothing is stored

#### Scenario: An unreadable MPN

- **GIVEN** a lot whose label is too worn to read
- **WHEN** the lead publishes an identity with no candidate MPN, saying the MPN could not be determined because the print is worn, with a prompt and a figure of the label
- **THEN** the identity is stored and Match searches with its markings

### Requirement: An identity can say a field could not be determined

A `/7` Examine identity SHALL be able to say that its MPN or manufacturer could not be determined, with why. The app SHALL refuse, as correctable and naming the field, an identity that says so while it selects a value for that field, from a candidate or from its maker.

#### Scenario: A contradicted field

- **GIVEN** a `/7` Examine lead
- **WHEN** it publishes an identity whose first candidate gives the MPN 1N4148 and which also says the MPN could not be determined
- **THEN** the identity is refused as correctable, naming the MPN

#### Scenario: The maker contradicts

- **GIVEN** a `/7` Examine lead that read a Vishay logo
- **WHEN** it publishes an identity whose maker is Vishay and which says the manufacturer could not be determined
- **THEN** the identity is refused as correctable, naming the manufacturer

### Requirement: A doubtful field's question is worked out from its fact

For each field the rule marks as asked, the app SHALL show a question worked out from the field's current value, alternatives and question material each time it is read, without storing it and without the session asking. The question SHALL exist exactly while the field is asked: a newer record, a later stage's value or an operator's value SHALL change or end it at once. The question SHALL carry an opaque `basis` that an answer echoes.

#### Scenario: A Low quantity

- **GIVEN** a lead that estimates a bag of resistors at 50 from how full it is, at Low, with the alternative 100 printed on the opened bag's label
- **WHEN** it publishes the lot's facts with the prompt "How many resistors are in the bag?"
- **THEN** the lot shows a question with the options "Keep 50" and "100", each with its level and sources, and a typed number, and the lead keeps working

#### Scenario: The quantity is no longer doubtful

- **GIVEN** that question
- **WHEN** the lead publishes the lot's facts with a quantity of 100 at High from the label photo
- **THEN** the lot shows no question about its quantity

#### Scenario: Research settles the MPN

- **GIVEN** a lot whose MPN is Low in Examine's identity, with its question shown, while Low values are provisional
- **WHEN** Research's identity amendment gives the same MPN at Medium from the datasheet
- **THEN** the MPN shown is Research's, provisional, and the lot shows no question about its MPN

### Requirement: A field question offers only importable values

A value the field's operator edit would refuse SHALL be shown under the question's prompt as what the agent read, cut to 80 characters, SHALL NOT be offered, and SHALL NOT be the question's assumption. An identity candidate Match has not searched SHALL still be offered. A typed answer the field's capture edit refuses SHALL be refused as invalid.

#### Scenario: Candidates before Match settles

- **GIVEN** a lot whose Part has a spec and whose MPN Examine gave at Low with two candidates, before Match has searched either
- **WHEN** the operator opens the question
- **THEN** both candidates are offered, and choosing one opens Review's identity confirmation prefilled with it

#### Scenario: A condition no stock status takes

- **GIVEN** a lot whose condition Examine read at Low as "ex-equipment, cleaned", which no stock status maps, with an alternative "used", while condition is not important and Low values are provisional
- **WHEN** the operator opens the question
- **THEN** the question shows "ex-equipment, cleaned" and "used" as what Examine read, and the step is a typed answer with "Left blank until answered" as its assumption

### Requirement: A field question's assumption follows the outcome

A field question's assumption SHALL name the agent's value when that value is used and the field's operator edit accepts it, whether or not the step offers it as an option. It SHALL say the field is held when it is held, and left blank otherwise.

#### Scenario: A held quantity

- **GIVEN** a lot whose quantity Examine gave as 50 at Low, while Low values hold
- **WHEN** the operator opens the question
- **THEN** its assumption is "Held until answered", not "Uses 50 until answered"

#### Scenario: A held quantity nobody could read

- **GIVEN** a lot whose quantity Examine could not determine, with no alternatives, while quantity is important
- **WHEN** the operator opens the question
- **THEN** the step is a number with the assumption "Held until answered"

### Requirement: A field question's step

A field question's values to choose from SHALL be those the field's operator edit accepts: the agent's value as "Keep" when it does, then the alternatives it accepts. With two to six it SHALL be a choice of them, taking a typed answer when the field is the quantity, the material allows one or the field has no value. One with more than six SHALL offer the first six and a typed answer. One with one value or none SHALL be a typed answer, a number for quantity.

#### Scenario: Nothing to choose from

- **GIVEN** a lot whose date code Examine could not determine, with no alternatives
- **WHEN** the lead publishes the lot's facts with a prompt and a figure of the label
- **THEN** the lot shows a question asking for the date code as typed text, with the figure

#### Scenario: Figures

- **GIVEN** a lot whose date code Examine could not determine, with a figure of the label in its material
- **WHEN** the operator opens the question
- **THEN** the figure is shown, rendered from the proposal's recipe

#### Scenario: A figure outlasts the render sweep

- **GIVEN** a lot's date code question with a figure, unanswered for two days
- **WHEN** the render sweep runs
- **THEN** the figure's render is kept, and the question still shows it

#### Scenario: Options carry their evidence

- **GIVEN** an identity with three MPN candidates, the first at Low
- **WHEN** the lot's MPN question is shown
- **THEN** each option gives its candidate's level, sources and reason

#### Scenario: One value only

- **GIVEN** a lead that gives a quantity of 50 at Low with no alternatives
- **WHEN** it publishes the lot's facts
- **THEN** the question asks for a number, and its assumption says 50 is used until it is answered

### Requirement: The operator's value ends a field question

An operator's value for a field, from an answer, Review's confirmation or replacement, or an edit in Capture, SHALL end the field's question. The operator's answer to the lot's Match question SHALL do the same for MPN and manufacturer, with the decision's values.

#### Scenario: Review's Needs answer filter

- **GIVEN** a lot with no agent question and an asked quantity
- **WHEN** the operator filters Review to lots that need an answer
- **THEN** the lot is listed and counted, and leaves the filter once the quantity is answered

#### Scenario: Confirmed in Review

- **GIVEN** a lot whose quantity of 50 is Low, with its question shown
- **WHEN** the operator confirms 50 in Review › Records
- **THEN** the quantity is 50 from the operator and the lot shows no question about it

#### Scenario: Match's answer settles the identity

- **GIVEN** a lot whose MPN Examine could not determine, with its question shown, and an open Match question after unresolved identification
- **WHEN** the operator answers Match's question with a new Part on what is known
- **THEN** the lot shows no MPN question and nothing about the MPN holds the lot

### Requirement: Field questions take no room from the batch's results

The app SHALL serve a batch's field questions in a read of their own, not on the batch's Processing snapshot. A published Examine record SHALL be charged against the batch's retained-result limit as any result is, with nothing added for its question material or its figures.

#### Scenario: Every lot of a large batch asks

- **GIVEN** a batch whose lots each have a Low quantity with question material, more than forty of them
- **WHEN** the lead publishes each lot's facts and the records themselves are within the retained-result limit
- **THEN** every publication is accepted, and the batch's field questions and its Processing snapshot can both be read

### Requirement: A field question counts as asked

A session's own question about the same lot and an overlapping field SHALL be refused as asked twice while the field is asked, unless it brings new evidence or a conflict, and once the operator has given its value, unless it names a conflict. A preview, and an ask naming the open question it replaces, SHALL NOT be checked, as today. MPN and manufacturer overlap `identity`, and quantity overlaps `quantity`.

#### Scenario: Asked twice

- **GIVEN** a lot whose quantity is asked
- **WHEN** the lead asks its own question about the lot's quantity without new evidence
- **THEN** the question is refused as asked twice

#### Scenario: Answered before a later stage asks

- **GIVEN** a lot whose quantity question the operator answered with 480
- **WHEN** the Research session asks about the lot's quantity citing a newer photo, without naming a conflict
- **THEN** the question is refused as asked twice

#### Scenario: New evidence disagrees with the answer

- **GIVEN** a lot whose quantity question the operator answered with 480
- **WHEN** the Research session asks about the quantity, naming the conflict that a newer photo shows 500
- **THEN** the question is asked

#### Scenario: Rewording a conflict question

- **GIVEN** that open Research question about the quantity
- **WHEN** Research asks again, naming that question as the one it replaces, without naming another conflict
- **THEN** the new question replaces it

### Requirement: A field answer becomes the accepted value

An answer to a field question SHALL make the typed value its chosen option stands for, or the typed answer, the field's accepted value, with the operator as its source, through the same capture edit the operator's confirmation in Review sends for that field. Choosing "Keep" SHALL make the agent's value the operator's.

#### Scenario: The operator answers the quantity

- **GIVEN** the question about the bag of resistors
- **WHEN** the operator chooses 100
- **THEN** the lot's quantity is 100 from the operator and the lot shows no question about it

#### Scenario: An answered MPN

- **GIVEN** a lot whose Part has a spec and whose MPN Examine could not determine, with its question shown
- **WHEN** the operator answers with 1N4148W-7-F made by Diodes Inc. in Review's identity confirmation
- **THEN** both are the operator's, the lot's identity revision advances, and Match searches again with that MPN and manufacturer

#### Scenario: A structured value

- **GIVEN** a question about a lot's packaging, offering Examine's "cut tape, opened" and an alternative "reel, sealed"
- **WHEN** the operator chooses "reel, sealed"
- **THEN** the lot's packaging is a reel with a sealed seal, from the operator, exactly as the alternative gave it

### Requirement: An identity answer can start the Part

On a lot with no Part, or linked to a Part with no spec, an MPN or manufacturer answer SHALL open a Part-start form for the lot, prefilled with the chosen MPN and manufacturer and Research's category when there is one, with a category picker otherwise. Starting the Part SHALL make the identity the operator's. The start SHALL echo the identity question's `basis` and be refused, creating no Part, when the question has changed.

#### Scenario: A held MPN on a new lot

- **GIVEN** a fresh agent-made lot whose MPN Examine gave at Low with two candidates, while Low values hold, so Research has not run
- **WHEN** the operator chooses a candidate, gives the category and starts the Part
- **THEN** the Part is started with that MPN and manufacturer as the operator's, the MPN no longer holds Research, and Match searches again unless it already searched that pair

#### Scenario: An operator's new Part with no spec

- **GIVEN** a lot the operator added with a new Part that has no spec, whose MPN Examine gave at Low
- **WHEN** the operator chooses a candidate in the Part-start form, gives the category and saves
- **THEN** the Part's spec is created with that MPN and manufacturer as the operator's

#### Scenario: A stale Part start

- **GIVEN** that Part-start form opened from the question
- **WHEN** Examine publishes a newer identity before the operator starts the Part
- **THEN** the start is refused as changed, no Part is created, and the current question is shown

### Requirement: MPN and manufacturer are answered in Review

On a lot whose Part has a spec, MPN and manufacturer questions SHALL be answered together through Review's identity confirmation, prefilled with the chosen candidate, drafting a manufacturer not yet in the catalogue. The confirmation SHALL make both the operator's, and Match SHALL search again with them unless its latest settled search already included both.

#### Scenario: A manufacturer not in the catalogue

- **GIVEN** a lot whose MPN and manufacturer Examine gave at Low, with a manufacturer the catalogue does not have
- **WHEN** the operator confirms 2N3904 made by Acme Semi, drafting Acme Semi
- **THEN** both are the operator's, and Match searches again with 2N3904 and Acme Semi

#### Scenario: Keeping the searched identity

- **GIVEN** a lot whose MPN 1N4148W-7-F by Diodes Inc. is Low, which Match's latest settled search included
- **WHEN** the operator confirms that identity
- **THEN** both are the operator's, and Match's search stands without searching again

#### Scenario: Choosing a candidate

- **GIVEN** a lot whose MPN is Low, with candidates 1N4148W-7-F and 1N4148WS
- **WHEN** the operator chooses 1N4148WS in the question
- **THEN** Review's identity confirmation opens prefilled with 1N4148WS and its manufacturer, and nothing changes until the operator confirms

### Requirement: An identity answer never picks between like-named manufacturers

An identity answer SHALL carry the manufacturer name the operator gave, or say they chose the company itself. Under the batch's lock, the server SHALL find the companies the batch has read with that name in any case. With several, it SHALL refuse the answer and name each, and the form SHALL offer them. With one, an answer that doesn't give it SHALL be refused as made on an older batch, as SHALL one giving a company when none has the name.

#### Scenario: Another session reads a like-named company

- **GIVEN** an open answer naming "Lite-On", which one company the page knows of has
- **WHEN** a session reads another company, "LITE-ON", into the batch and the operator confirms
- **THEN** nothing is saved, the refusal names both companies with their IDs, and the form keeps the answer and asks which one it is

#### Scenario: The operator chooses one

- **GIVEN** that refused answer
- **WHEN** the operator chooses "LITE-ON" and confirms
- **THEN** the lot's Part has that company as its manufacturer

#### Scenario: A company read since the page loaded the batch

- **GIVEN** an answer naming a manufacturer the page's batch lacks
- **WHEN** a session has read that company, and no other of its name, before the operator confirms
- **THEN** the answer is planned again on the current batch and uses that company, not a new one

### Requirement: A stale field answer is refused

An answer to a field question, including an identity answer through Review's confirmation, SHALL echo the `basis` of the question it was shown, and SHALL be refused, with the current question shown, if the basis worked out now differs or the field is no longer asked. A typed quantity SHALL be accepted when Review's quantity edit would accept it, decimals included, and refused as invalid otherwise.

#### Scenario: The question changed

- **GIVEN** the question about the bag of resistors, shown to the operator
- **WHEN** the lead publishes new facts with the quantity 80 at Low and the operator then chooses 100
- **THEN** the answer is refused because the question changed, and the operator is shown the current one

#### Scenario: The other field changes while confirming

- **GIVEN** Review's identity confirmation opened from the lot's MPN question, prefilled with Examine's manufacturer
- **WHEN** Research amends only the manufacturer and the operator then confirms
- **THEN** the confirmation is refused because the question changed, and the operator is shown the current one

#### Scenario: A newer identity while confirming

- **GIVEN** Review's identity confirmation opened from the lot's MPN question
- **WHEN** Examine publishes a newer identity for the lot and the operator then confirms
- **THEN** the confirmation is refused because the question changed, and the operator is shown the current one

#### Scenario: A measured quantity

- **GIVEN** a question about a lot of cable measured in metres
- **WHEN** the operator types 2.5
- **THEN** the lot's quantity is 2.5 from the operator

#### Scenario: Not a number

- **GIVEN** the question about the bag of resistors
- **WHEN** the operator types "about a hundred"
- **THEN** the answer is refused as invalid

### Requirement: A failed VM turn is described by its cause

When a VM guest reports a failed turn (`agent_turn_failed`) with a registered cause, the retained failure SHALL keep the code `agent_turn_failed` and that cause, and SHALL take its category, summary and recovery from the cause, as a host turn failing with that code would. A failed turn that carries a provider error SHALL be described by that error, as the next requirement says, and not by a cause beside it. A cause the guest reports as untyped (`agent_unknown`) SHALL give the `internal` category.

#### Scenario: Unsupported CLI version in the VM

- **GIVEN** a Claude VM tool turn whose CLI reports a version the app hasn't qualified
- **WHEN** the turn's failure is retained
- **THEN** it is stored as `agent_turn_failed` caused by `agent_version_unqualified`, in the `configuration` category with that category's summary and recovery, as the same failure on a host is

#### Scenario: Provider error in the VM

- **GIVEN** a VM turn whose provider ends the turn with the error kind `overloaded`
- **WHEN** the turn's failure is retained
- **THEN** it is stored as `agent_turn_failed` with the provider error, in the `provider_network` category, and its summary says the provider had no capacity

#### Scenario: Untyped failure in the guest

- **GIVEN** a VM turn that fails in the guest with an error that has no failure code
- **WHEN** the turn's failure is retained
- **THEN** it is stored as `agent_turn_failed` caused by `agent_unknown`, in the `internal` category, and no exception text is stored

#### Scenario: Admission timeout in the VM

- **GIVEN** a VM turn whose CLI's admission times out
- **WHEN** the turn settles
- **THEN** it goes back to the queue as a startup timeout, and once the retries are spent fails with code `agent_admission_timeout` in the `timeout` category, as before

### Requirement: A provider error decides the advice

A turn that fails with a provider error (`agent_turn_failed`) SHALL take its category, summary and recovery from the error's kind, on a host and on a VM alike, and SHALL say only what the kind proves. Only a kind that reports a failed connection SHALL have the network advice, unless it carries an HTTP status by which the provider refused the request.
A kind that names no cause SHALL use its result type or HTTP status where that names one, and otherwise SHALL say that the provider named no cause, without claiming a network fault. The provider's message text SHALL NOT be stored or shown in the failure. The advice SHALL NOT change how the turn settles or whether it is retried.

#### Scenario: Usage limit

- **GIVEN** a Codex turn, on a host or a VM, that ends with the error kind `usageLimitExceeded`
- **WHEN** the turn settles and its failure is read
- **THEN** the session is `failed` as before, the summary says the provider account's usage limit was reached, and the recovery points to the account's credit or plan and not to the network

#### Scenario: Connection failure

- **GIVEN** a Codex turn that ends with `httpConnectionFailed` and no HTTP status
- **WHEN** its failure is read
- **THEN** its category is `provider_network` and its recovery is to check provider availability and connection settings

#### Scenario: Unnamed error

- **GIVEN** a Claude turn that ends with the kind `unknown`, and no result type or HTTP status that names a cause
- **WHEN** its failure is read
- **THEN** its category is `internal`, and it says the provider named no cause

### Requirement: Failure categories follow where the failure came from

The app's own output limits (`agent_output_capacity`, `agent_frame_capacity`) SHALL be `resources` failures. A CLI that stopped (`agent_process_failed`, `agent_input_closed`) and a failed delivery (`agent_delivery_failed`) SHALL be `interrupted` failures, and `agent_process_failed` SHALL have its own summary naming the CLI stopping. Every other code SHALL keep its category and guidance, and a retained failure SHALL keep its stored category.

#### Scenario: Output over the session's limit

- **GIVEN** a session whose CLI writes a frame larger than the session's frame limit
- **WHEN** the turn's failure is retained
- **THEN** it is stored as `agent_frame_capacity` in the `resources` category, with that category's summary and recovery rather than provider guidance

#### Scenario: The CLI stops unexpectedly

- **GIVEN** a host session whose CLI exits with a non-zero code, not for memory
- **WHEN** the turn settles
- **THEN** the session is `interrupted` as before, and its failure is stored as `agent_process_failed` in the `interrupted` category, with a summary saying the CLI stopped, not about provider availability, and the recovery the next requirement gives an `interrupted` session

#### Scenario: No relay for the route keeps its guidance

- **GIVEN** no Claude relay connected to the coordinator
- **WHEN** a Claude tool turn's wait ends
- **THEN** it fails with `agent_vm_unavailable`, its category is `provider_network` and its summary and recovery name the agent VM connection, as before

#### Scenario: A failure stored before the change

- **GIVEN** an `agent_frame_capacity` failure retained before this change in the `provider_network` category
- **WHEN** the session's failure is read
- **THEN** it is shown with its stored category, summary and recovery

#### Scenario: An older build reads a failure stored after the change

- **GIVEN** a failure retained by this change in a category it moved to
- **WHEN** a build from before this change reads it
- **THEN** the read succeeds, because the category and code are both ones the older build lists

### Requirement: The server works out how each session continues

The server alone SHALL work out how a session continues, from the runner's own gates (inbox, delivery, wake sweep and claim) with pause, archive and Start fresh's eligibility. The Processing, session list and history reads SHALL carry it as `continuation` for every session. An item of Processing with no session has none. Failure reads SHALL keep their shape and render `recovery` from it.

#### Scenario: A host crash is stored as the writer recorded it

- **GIVEN** a host session whose CLI stops, so the runner settles it `interrupted`
- **WHEN** its failure is recorded
- **THEN** the retained diagnostic keeps the category `interrupted` and the recovery its writer stored, whatever the session does next

#### Scenario: A read projects the crash's advice from the continuation

- **GIVEN** that failure, on a session still current, in a live batch
- **WHEN** its failure is read, as a summary or as its details
- **THEN** the session's continuation is `message`, and the failure's recovery says to send the session a message to continue it, while the retained diagnostic is unchanged

#### Scenario: The same crash on a VM can't resume

- **GIVEN** a VM turn that fails with `agent_turn_failed` caused by `agent_process_failed`, so the session settles `failed`
- **WHEN** its failure is read
- **THEN** it is in the `interrupted` category, its continuation is `fresh` with `failed` as what stopped it, and its recovery says the session can't continue and to start a fresh session

#### Scenario: The continuation follows what happens next

- **GIVEN** an `interrupted` session whose failure is retained
- **WHEN** it is read after a message wakes it, after its turn starts running, after its cancellation commits but before the worker settles its row, or after Start fresh replaces it
- **THEN** its continuation is, in turn, `queued`, `running` (its recovery says to wait until the process is confirmed stopped), `fresh` with `cancelled` as what stopped it, and `replaced`, offering neither a message nor Start fresh

#### Scenario: Pause and archive come first, in order

- **GIVEN** an `interrupted` session in a batch whose agents are paused, in an archived batch, or both
- **WHEN** it is read
- **THEN** its continuation is still `message`, preceded by resuming the batch's agents, pressing Resume archived batch, or both in that order; once the inbox holds a message for it, the continuation is `queued` with the same steps, since the wake sweep continues it when they are cleared; a stopped session in an archived batch needs only Resume archived batch before Start fresh

#### Scenario: A lot back in the queue

- **GIVEN** a session whose job went back to the queue, so no attempt holds it
- **WHEN** its history is read
- **THEN** its continuation is `history`: nothing sent to it is read, and the lot's next session takes it up

#### Scenario: A group lot Match holds, or one that has left

- **GIVEN** a lot group's session waiting for a message, one of whose lots Match holds or has left
- **WHEN** that lot's view of the session is read
- **THEN** its continuation names the lot's standing and a lot still in the session to message instead, or, when no lot can take a message, the action `none`, with any batch step first, until Match clears one

#### Scenario: A message the inbox takes but no turn reads yet

- **GIVEN** an idle session whose lot's identity a Capture edit broke after it ran, or whose claim Match would hold back
- **WHEN** it is read
- **THEN** its continuation is `message` with what it waits for: the message is queued, and no turn reads it until that gate clears

#### Scenario: A queued turn the claim parks

- **GIVEN** a queued lot group whose every lot Match holds, or an idle session the wake sweep queues with no new message
- **WHEN** it is read
- **THEN** its continuation is `queued`, waiting for Match and naming the lot's standing in the first case

#### Scenario: A fresh session refused for another reason

- **GIVEN** an idle session cancelled in an archived batch before the worker settles its row
- **WHEN** it is read
- **THEN** its continuation is `fresh` after Resume archived batch, with the refusal the replacement route gives once the batch is unarchived; the route refuses the archive first

### Requirement: Every surface renders the session's continuation

Every surface that says how a session continues SHALL render only the continuation of its latest read, never working it out from other facts. A send SHALL confirm only that the message is queued. State pills MAY classify the session's state but SHALL NOT contradict the continuation.

#### Scenario: Reads agree

- **GIVEN** a session shown by the Processing read, the Agents list and the history read, pinned or not
- **WHEN** each is read for the same job and attempt
- **THEN** each carries the same continuation

#### Scenario: A build that doesn't read continuations

- **GIVEN** an open tab on a build from before continuations, whose schemas refuse unknown fields
- **WHEN** it reads Processing, the Agents list or a history
- **THEN** each read carries `continuation` as it does for every tab, and the tab can't read it until it is reloaded

#### Scenario: A pill kept as history

- **GIVEN** a session whose continuation is `replaced`, or `history` for an attempt that isn't superseded, or a group lot Match holds
- **WHEN** its header or the lot's pill is shown
- **THEN** it reads Replaced, Ended, or Waiting on Match

#### Scenario: An interrupted session's page

- **GIVEN** an `interrupted` session whose continuation is `message`
- **WHEN** its page, drawer or card is shown
- **THEN** it says to send the session a message to continue it, offers Start a fresh session, and its message box stays open

#### Scenario: A stopped session's page

- **GIVEN** a session whose continuation is `fresh`
- **WHEN** its page is shown
- **THEN** it says what stopped it and to start a fresh session, after any step the continuation lists, and offers Start a fresh session

#### Scenario: Pause or Resume lands after a send

- **GIVEN** a message sent to an interrupted session, confirmed as queued
- **WHEN** a pause lands and then Resume, or Resume and then a pause
- **THEN** the confirmation still says only that it is queued, and the advice above the message box follows the latest read each time

#### Scenario: A pinned session that was replaced

- **GIVEN** a session that Start fresh has replaced, opened from a link pinned to it
- **WHEN** its page or drawer is shown
- **THEN** it renders the pinned attempt's continuation, `replaced`: its header reads Replaced, it offers no Start fresh and no advice to send a message, and its message box is closed

#### Scenario: An answer a stopped session hasn't read

- **GIVEN** an answer the asking session hasn't read
- **WHEN** its job's continuation is `running`, `message` or `queued`, `fresh`, has steps first, names a held or departed lot, or is `replaced` or `history`
- **THEN** the answer's note says, in turn, that the session is reading it, reads it when it resumes, reads it once a fresh session starts (since Start fresh keeps the inbox) or which refusal stops one, reads it once you take those steps and once Match clears the lot or the gate it waits for clears, not while the lot is out, or reads it in the lot's next session; without a continuation, only that it hasn't been read

#### Scenario: A group lot's pill

- **GIVEN** a lot group whose lot Match holds
- **WHEN** the lot's pill is shown from the Processing read and from the session reads
- **THEN** both read Waiting on Match, and the lot's card says to send the message from a lot still in the session

#### Scenario: Every lot of a group held

- **GIVEN** a lot group whose every lot Match holds
- **WHEN** a lot's page or drawer is shown
- **THEN** its message box says only that the session isn't reading this lot's messages, and its advice says no lot can take a message until Match clears one, naming no lot to send from

### Requirement: A brief database failure doesn't end a turn or stop the worker

A host inbox read, or a step of the session worker's loop that doesn't handle its own failures, that fails with a database timeout, a lost connection or a conflict SHALL be tried again at its next poll or pass, and SHALL count as failed only once such failures have come five in a row over at least a minute. Any other failure SHALL count at once. A failed step SHALL NOT hold up the pass's other steps. A read tried again SHALL neither lose an item nor give one twice, also when the connection was lost after its commit. Losing the supervisor lock SHALL stop the worker at once. A worker that fails once it is ready SHALL stop with `session_agent_failed`, unless the failure has a code of its own, and never with `session_agent_startup_refused`.

#### Scenario: One slow inbox read

- **GIVEN** a running turn whose inbox read runs past the database's statement timeout
- **WHEN** the next poll reads the inbox
- **THEN** the turn is still running, and is given any item waiting there

#### Scenario: A commit whose answer is lost

- **GIVEN** a running turn whose inbox read commits and then loses its connection before the answer comes
- **WHEN** the next poll reads the inbox
- **THEN** that read's item is still waiting, and the turn is given it once, in its place by the usual order, unless it was acknowledged, withdrawn or held meanwhile

#### Scenario: A worker step times out

- **GIVEN** a session worker with turns running
- **WHEN** a step of its loop can't get a database connection in time
- **THEN** the worker keeps its turns running and tries the step again on its next pass

#### Scenario: Failures last

- **GIVEN** a start or wake step of the worker's loop that has timed out on every pass, at least four times and for over a minute
- **WHEN** it times out again
- **THEN** the worker stops with `session_agent_failed`

### Requirement: A cancelled turn stops even when the database can't be read

A running turn SHALL stop once its attempt is read as no longer running. A state read that fails with a database timeout, a lost connection or a conflict, or that has no answer within 10 seconds, SHALL be tried again, and SHALL stop the turn only once such failures have come five in a row over at least a minute. Any other failure SHALL stop the turn at once. A cancelled turn SHALL be told to stop within 91 seconds of its cancel, and from the cancel on SHALL have no inbox item read for it, publish nothing and acknowledge nothing. An item already read when the cancel commits MAY still reach the CLI, and stays unacknowledged. A turn stopped because its state couldn't be read SHALL log the error and settle as a cancelled one would, and where that is as `agent_cancelled`, the failure SHALL have a cause. A turn that completes anyway, an unconfirmed worker, a deadline and a worker stop SHALL settle as before.

#### Scenario: One slow state read

- **GIVEN** a running turn whose state read runs past the database's statement timeout
- **WHEN** the next read finds the attempt running
- **THEN** the turn is still running

#### Scenario: Cancelled while the state can't be read

- **GIVEN** a running turn whose state reads all time out
- **WHEN** the operator cancels it, and its next inbox read or tool call reaches the database
- **THEN** it is given nothing, its tool call is refused, and it settles as cancelled

### Requirement: A delivery failure doesn't replace an earlier result

A turn's failure SHALL be the first recorded by the provider's output, the CLI process or the delivery. A failed host inbox read SHALL NOT count after a success. For Claude, a success SHALL NOT end the checks on later output and exit, and a refused write SHALL be `agent_delivery_failed` unless it waits for the CLI's exit, also when it is refused after delivery has stopped. Codex SHALL keep its teardown after a success. Cancellation, deadlines and worker stops SHALL settle as before.

#### Scenario: An inbox read fails during a VM turn

- **GIVEN** a running VM turn whose guest takes a failed inbox read as a reply, and whose host inbox read fails before the provider's output or the CLI process has decided the turn
- **WHEN** the turn ends
- **THEN** its failure is `agent_delivery_failed` and the session is `interrupted`, as on a host, without a probe of the guest

#### Scenario: An inbox read fails during a turn on an older guest

- **GIVEN** a running VM turn whose guest doesn't offer to take a failed inbox read as a reply, and whose host inbox read fails
- **WHEN** the turn ends
- **THEN** the turn's connection closes and it settles through the journal probe, as before

#### Scenario: The provider's error comes first

- **GIVEN** a running host session whose turn has read a failed result with a provider error kind from the CLI, and whose inbox read then fails before the turn ends
- **WHEN** the turn settles
- **THEN** its failure is `agent_turn_failed` with that provider error kind, not `agent_delivery_failed`, and the session is `failed`, as before

#### Scenario: The provider's success comes first

- **GIVEN** a running Claude host session whose turn has read a successful result from the CLI, and whose inbox read then fails before the turn ends
- **WHEN** the turn settles
- **THEN** it settles as a successful turn when the CLI's remaining output and exit pass the usual checks, rather than `agent_delivery_failed` and `interrupted` as before, and the operator message the delivery didn't acknowledge stays pending

#### Scenario: A failure after the provider's success

- **GIVEN** a running Claude session whose CLI reports a successful result and then, in a later frame, uses a tool it isn't allowed, with no delivery failure
- **WHEN** the turn settles
- **THEN** its failure is `agent_tool_refused`, as before

#### Scenario: A completion before the turn's start is confirmed

- **GIVEN** a Codex session whose completion notification arrives before the reply to its turn start, and that reply has no turn ID
- **WHEN** the turn settles
- **THEN** its failure is `agent_protocol_invalid`, as before, also when the notification reported a failure

#### Scenario: A Codex write refused after a success

- **GIVEN** a Codex session whose CLI reports a successful result, and whose operator-message write in flight is refused while the turn is being torn down
- **WHEN** the turn settles
- **THEN** it settles as a successful turn, as before

#### Scenario: A Codex inbox read that fails during teardown after a success

- **GIVEN** a Codex host session whose CLI reports a successful result while an inbox read is in flight, and whose child records a failure during teardown before that read fails
- **WHEN** the turn settles
- **THEN** it settles as a successful turn, as before

#### Scenario: A Claude write refused after delivery stopped

- **GIVEN** a Claude session whose write doesn't wait for the CLI's exit, whose CLI reports a successful result, and whose in-flight operator-message write is refused only after delivery has stopped
- **WHEN** the CLI's input closes and the turn settles
- **THEN** its failure is `agent_delivery_failed` rather than `agent_input_closed` as before, and a host session is `interrupted` rather than `failed`, as when the same write is refused before delivery stops; the operator message stays pending

#### Scenario: A refused write the turn reads first

- **GIVEN** a running host session, Claude or Codex, whose operator-message write is refused before the CLI reports a result, and whose turn reads the CLI's closed input before the delivery handles the refused write
- **WHEN** the turn settles
- **THEN** its failure is `agent_delivery_failed` rather than `agent_input_closed` as before, and the session is `interrupted` rather than `failed`, as when the delivery handles the refusal first; the operator message stays pending

#### Scenario: The delivery fails first while a result is buffered

- **GIVEN** a running host session whose inbox read fails while a successful result the CLI has already written is still unread
- **WHEN** the turn is stopped and settles
- **THEN** its failure is `agent_delivery_failed`, and a host session is `interrupted` as before

#### Scenario: A refused write to a CLI killed for memory

- **GIVEN** a Claude VM tool session whose delivery write is refused because the kernel killed the CLI for memory, with no earlier result from the CLI
- **WHEN** the turn settles
- **THEN** it is stored as a failed turn caused by `agent_memory_exhausted`, as before

#### Scenario: An authentication result before a refused write and a memory kill

- **GIVEN** a Claude VM subscription session whose turn has read an authentication error from the CLI, after which a delivery write is refused and the kernel kills the CLI for memory
- **WHEN** the turn settles
- **THEN** it waits for login, as it would without the write

#### Scenario: An earlier child failure

- **GIVEN** a running host session whose CLI exceeds the frame limit before its inbox read fails, including while that delivery's inbox read is in flight and before the turn has read the child's failure
- **WHEN** the turn settles
- **THEN** its failure is `agent_frame_capacity` and the session is `failed`, rather than `agent_delivery_failed` and `interrupted` as before when the inbox read's failure was handled before the turn read the child's

#### Scenario: Cancelled while a delivery fails

- **GIVEN** a running session that is cancelled while its delivery fails
- **WHEN** the turn settles
- **THEN** it settles as a cancelled turn, as before

### Requirement: An interrupted VM turn keeps what cut it short

When a dispatched VM turn is cut short by a frame over its limit, a frame that can't be read, a lost connection or a guest's refusal, and its worker isn't confirmed gone, the turn's `agent_reap_pending` failure SHALL name what cut it short as a cause. When the worker is confirmed gone, its `agent_process_failed` failure SHALL name it too, unless it is only the lost connection. A cancelled turn, or an error with no failure code, SHALL add no cause.
A cause SHALL NOT change when a turn settles, whether it is retried or when its slot is released: each still needs the turn's journal or the proof that its worker is gone.
A guest SHALL send a refusal only to a coordinator that asked for one, as one code from a fixed list. No error's message, payload, provider text or path SHALL be stored or sent.

#### Scenario: A reply over the frame limit

- **GIVEN** a running VM turn whose tool reply is over the frame limit, and a guest that can't be confirmed gone
- **WHEN** the turn is interrupted
- **THEN** its failure is `agent_reap_pending` with the cause `agent_frame_capacity`, its slot stays held, and the log record names the attempt, the limit and the size

#### Scenario: The guest refuses the turn

- **GIVEN** a guest that can't read the turn's sealed input, and a coordinator that asked for refusals
- **WHEN** the guest refuses the turn and its worker is confirmed gone
- **THEN** the failure is `agent_process_failed` with the cause `agent_input_invalid`

#### Scenario: A guest or coordinator of another version

- **GIVEN** a guest that doesn't offer refusals, or a coordinator that doesn't ask for them
- **WHEN** the guest refuses a turn or a probe
- **THEN** the guest only closes the connection, and the turn settles as before

### Requirement: A turn recovered from the guest's journal keeps its cause

When a VM turn settled from the guest's turn journal failed, and the guest's record of its cause and provider error is present and valid for that entry when the probe or a re-sent command reads it, the turn SHALL keep them, and SHALL be retained and settled as it would have been from the final report. An entry without such a record SHALL settle from its outcome alone, as before. Raw provider output SHALL NOT be recovered from the journal.

#### Scenario: Final report lost after a failure with a cause

- **GIVEN** a VM turn that failed with cause `agent_frame_capacity`, whose connection drops before the coordinator reads its final report, and whose guest's record of the cause is present and valid when the probe reads the entry
- **WHEN** another paired peer answers the journal probe
- **THEN** the turn is stored as `agent_turn_failed` caused by `agent_frame_capacity`, with that cause's category and guidance

#### Scenario: Final report lost after a provider error

- **GIVEN** a VM turn that failed with the provider error kind `rate_limit`, whose connection drops before its final report, and whose guest's record of it is present and valid when the probe reads the entry
- **WHEN** the journal probe answers
- **THEN** the turn is stored with that provider error kind, as it would have been from the final report

#### Scenario: Final report lost after an admission timeout

- **GIVEN** a VM turn whose admission timed out, whose connection drops before its final report, and whose guest's record of the cause is present and valid when the probe reads the entry
- **WHEN** the journal probe answers
- **THEN** the turn goes back to the queue as a startup timeout, as it would have with the final report

#### Scenario: A guest from before the change

- **GIVEN** a guest that journals only the outcome
- **WHEN** a lost final report is recovered from its journal
- **THEN** the turn is stored as a generic failed turn, as before

#### Scenario: A coordinator from before the change

- **GIVEN** a guest that journals the cause, and a coordinator that reads only the outcome
- **WHEN** a lost final report is recovered
- **THEN** the turn is stored as a generic failed turn and its slot is freed, as before

#### Scenario: A command replayed to a coordinator from before the change

- **GIVEN** a guest that journals the cause, a valid record of an admission timeout beside a complete entry, and a coordinator from before this change that re-sends the same command
- **WHEN** the guest replays the recorded end in its final frame
- **THEN** the frame carries the recorded cause, and the coordinator settles the turn as it would have settled the first report: it goes back to the queue as a startup timeout while its retries remain, and fails with `agent_admission_timeout` once they are spent, not as a generic failed turn as before

#### Scenario: A guest image rolled back

- **GIVEN** a journal entry recorded by a guest with this change, read by a guest from before it
- **WHEN** the coordinator probes it
- **THEN** the older guest answers with the recorded outcome, as it does for its own entries

#### Scenario: No detail recorded

- **GIVEN** a complete journal entry with no recorded cause beside it, such as one a guest from before this change wrote
- **WHEN** the journal probe answers or a command is replayed
- **THEN** the turn settles from its outcome alone, and nothing is logged

#### Scenario: Detail that can't be read

- **GIVEN** a complete journal entry whose recorded cause is present but malformed, oversized, for a different command or not a registered code
- **WHEN** the journal probe answers or a command is replayed
- **THEN** the turn settles from its outcome alone, the dropped detail is logged with a fixed event and reason, and no detail text is logged

#### Scenario: The cause can't be recorded

- **GIVEN** a failed turn whose outcome is recorded, and a guest that can't write its cause, or can't within the short time its report waits
- **WHEN** the turn ends
- **THEN** the final report is sent with the cause, the guest logs a fixed event with a reason, and a later probe or re-sent command that finds no valid record settles the turn from its outcome alone, as before

#### Scenario: Interrupted while recording

- **GIVEN** a guest that stops after recording a turn's outcome, before or while it records the cause
- **WHEN** the journal probe reads the entry
- **THEN** the turn settles from its outcome alone, as before

### Requirement: A session whose turns keep crashing fails

A turn SHALL count as crashed when its CLI stops or a message can't be delivered, and that settles its session `interrupted`. The third in a row SHALL settle the session `failed` with that turn's code, and it SHALL NOT be woken again. A turn that settles any other way SHALL reset the count. A requeued turn, and losing or stopping the app's worker, SHALL leave it unchanged.

A turn whose VM worker is gone SHALL count only when a named cause other than a lost connection explains it.

#### Scenario: A message that crashes the CLI every time

- **GIVEN** a host session with an unread message whose CLI crashes on every turn
- **WHEN** its third turn in a row crashes
- **THEN** the session is `failed` with code `agent_process_failed`, holds no slot, is not queued again, and its continuation offers a fresh session

#### Scenario: A turn that ends normally

- **GIVEN** a session whose last two turns crashed
- **WHEN** its next turn ends normally and the one after crashes
- **THEN** the session is `interrupted` and can still be resumed

#### Scenario: The worker stops during a turn

- **GIVEN** a session whose last two turns crashed
- **WHEN** the worker is stopped or lost during its next turn
- **THEN** the session is `interrupted`, and the wake sweep still resumes it

#### Scenario: The VM worker is lost again and again

- **GIVEN** a session with an unread message on a VM whose connection keeps dropping
- **WHEN** each of its turns ends with its VM worker gone and no recorded outcome
- **THEN** the session stays `interrupted` and is resumed each time

#### Scenario: The VM worker is gone for a named cause

- **GIVEN** a session whose last two turns crashed
- **WHEN** its next turn's guest sends a frame over the limit, and the VM confirms the worker removed
- **THEN** the session is `failed`

#### Scenario: Cancelled before the third crash settles

- **GIVEN** a session whose last two turns crashed, with a third running
- **WHEN** its attempt is cancelled and the turn then crashes
- **THEN** the session settles as `cancelled`

### Requirement: Research looks the catalogue up in InvenTree

`read_vocabulary` with a search and the kind category, company or parameter template SHALL also search the configured InvenTree for that kind. With a kind and a record's ID, it SHALL read that record from InvenTree and return its entry with the reference to cite, saving it unless the batch holds it as InvenTree has it now. When InvenTree can't be read or no lookups are left, it SHALL give no reference, and say how to list what the batch holds.

#### Scenario: An existing category in a new batch

- **GIVEN** a new batch with no categories, and InvenTree holding "Semiconductors/Diodes"
- **WHEN** Research searches categories for "diode", asks for that category by its ID and proposes it
- **THEN** the search returns it with its path and no reference, the second call returns a reference, and the proposal is accepted as an existing category

#### Scenario: A template linked to the chosen category

- **GIVEN** InvenTree linking the template "Terminal Count" to the category "Memory"
- **WHEN** Research lists the links of "Memory" and asks for that one by ID
- **THEN** the template and its link are both read into the batch, and a parameter that cites both is accepted

#### Scenario: A template not linked to the category

- **GIVEN** InvenTree holding the template "Access Time", which "Memory" doesn't link
- **WHEN** Research searches templates for "access" and asks for it by ID
- **THEN** its reference is returned, and a proposal whose parameter cites it without a link is accepted

#### Scenario: A template linked to a category above

- **GIVEN** InvenTree linking "Mounting Type" to "Semiconductors", the category above "Memory"
- **WHEN** Research lists the links of "Memory"
- **THEN** the link is listed as inherited, with no link reference to cite

#### Scenario: A template no Part can use

- **GIVEN** InvenTree has the template "Access Mode" disabled
- **WHEN** Research searches for it and asks for it by ID
- **THEN** the search says it can't be used, the read is refused, and nothing is read into the batch

#### Scenario: An unusable template already in the batch

- **GIVEN** a disabled template that the operator read into the batch
- **WHEN** Research reads its brief or searches for it
- **THEN** no citable reference to it is given, and the search says it can't be used

#### Scenario: A category InvenTree no longer has

- **GIVEN** a category the batch holds, deleted from InvenTree since
- **WHEN** Research lists its links
- **THEN** the answer says InvenTree has no such category, and lists no other category's links

#### Scenario: Asked for twice

- **GIVEN** a category the batch already holds from the current InvenTree
- **WHEN** Research asks for it by ID
- **THEN** the held entry is returned, with no second observation

#### Scenario: A category that holds only subcategories

- **GIVEN** InvenTree marks "Semiconductors" as holding only subcategories
- **WHEN** Research asks for it by ID
- **THEN** the call is refused, saying to choose a category under it, and nothing is read into the batch

#### Scenario: Parent-only category already in the batch

- **GIVEN** the operator read "Semiconductors", which holds only subcategories, as a new category's parent
- **WHEN** Research reads its brief or searches for it
- **THEN** no citable reference to it is given, and the search says it holds only subcategories

#### Scenario: Another stage

- **GIVEN** an Images session
- **WHEN** it calls `read_vocabulary`
- **THEN** it is refused as today, and no lookup is made

### Requirement: Catalogue lookups are read-only and bounded

A lookup SHALL go through the intake server, never from an agent to InvenTree, and SHALL only read. It SHALL be bounded in results and time, and each session attempt in number of lookups of all kinds together. Research SHALL leave room for the operator within the batch's observation limit, and SHALL stop adding templates and links before it stops adding categories and companies. No database transaction or lock SHALL be held while a lookup waits.

#### Scenario: Too many matches

- **GIVEN** a search that matches more categories than one lookup returns
- **WHEN** Research makes it
- **THEN** the result says how many there are and that the list is partial

#### Scenario: Batch nearly full

- **GIVEN** a batch with only the operator's room left
- **WHEN** Research asks for a category the batch doesn't hold
- **THEN** the call is refused as capacity reached, says what to do instead, and the operator can still read a record into the batch

#### Scenario: Many parameters

- **GIVEN** a batch in which Research has read as many templates and links as it may
- **WHEN** it asks for another link, then for a company the batch doesn't hold
- **THEN** the link is refused as capacity reached, and the company is read

#### Scenario: Too many lookups

- **GIVEN** a session attempt that has made its allowed lookups
- **WHEN** it searches again
- **THEN** no InvenTree read is made, the batch's own records are returned, and the result says InvenTree wasn't searched

### Requirement: Research searches before proposing a new record

Research's instructions SHALL say to search InvenTree for a category, company or parameter template before proposing it as new. For a company that may be the same as one InvenTree has, they SHALL say to leave the choice to the operator.

#### Scenario: Instructions of each profile

- **GIVEN** the Research instructions of `shared-vm-agent/4` and `native-agent/3`
- **WHEN** a session starts from them
- **THEN** they say to search first, how to get a reference to cite, and to carry on when InvenTree can't be searched

### Requirement: Research carries on without InvenTree

When InvenTree can't be reached, doesn't answer in time or gives an unusable answer, a search SHALL return the batch's own records of that kind and say InvenTree wasn't searched, and a read by ID SHALL say it isn't known whether InvenTree has it. Neither SHALL say that InvenTree has no such record. The session SHALL NOT wait for InvenTree to return. A proposal for a new record SHALL be accepted whether or not InvenTree was searched.

#### Scenario: InvenTree unreachable

- **GIVEN** InvenTree is unreachable
- **WHEN** Research searches for "diode" and then proposes "Diodes" as a new category
- **THEN** the search answers within its bound, saying InvenTree wasn't searched, and the proposal is accepted

#### Scenario: Another session reads the record meanwhile

- **GIVEN** a read by ID that InvenTree doesn't answer in time, while another session reads the same company into the batch
- **WHEN** the first read ends
- **THEN** its answer says it isn't known whether InvenTree has the company, and how to list the companies the batch holds

#### Scenario: A match that can't be read

- **GIVEN** a search that listed a company, in a session that then can't read it into the batch
- **WHEN** the read fails, the batch is full or the session has no lookups left
- **THEN** the refusal says to name the listed company in the proposal's reason

#### Scenario: Something else answers for InvenTree

- **GIVEN** a proxy that answers a company's address with its own 404 page
- **WHEN** Research asks for that company by ID
- **THEN** the answer says it isn't known whether InvenTree has the company

#### Scenario: The answer comes too late

- **GIVEN** a search the session has stopped waiting for
- **WHEN** the intake server gets InvenTree's answer
- **THEN** the search still counts as unanswered, because the agent never saw the result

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

An idle session SHALL be woken by `override` and `value` notices, which include every part of them and the stale outputs they name, only once the newest of them on any lot it holds was written a minute ago, or the oldest five minutes ago. A turn ending with only such notices pending SHALL NOT queue the session sooner. Any other pending item SHALL wake it as before and deliver them with it, except an item the lead gets as context only, such as a dropped amendment, which SHALL wait for its next turn. A running session SHALL receive them during its turn, and its tool results SHALL count them as pending.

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

An inbox item steered into a running turn SHALL count as acknowledged only once the agent could see it: the provider showed it to the model in that turn, or a later tool call or `read_inbox` in that turn followed it. An item the provider accepted but never showed SHALL stay pending and be given again. A finished turn SHALL acknowledge each inbox only up to its first item that doesn't count, passing over any the session acknowledged itself. That item and those after it SHALL stay pending and be given again.

#### Scenario: A refused item before an accepted one

- **GIVEN** a running turn whose provider refused one steered item, then accepted a later one from the same inbox
- **WHEN** the turn finishes without the session having read the inbox itself
- **THEN** neither is acknowledged, and the next turn is given both, in order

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

A `/7` session SHALL be able to mark a question about a live lot it works on as blocking approval: a lot session its own lots, the Examine lead any live lot of its batch. While such a question is open, the lot SHALL NOT be approved. It SHALL stop blocking once answered, or once it closes unanswered because it was replaced, the asking session closed it, or the session's work on the lot ended.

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

#### Scenario: The session closes its blocking question

- **GIVEN** Research's blocking question about lot A's SKU
- **WHEN** lot A's identity changes and Research closes the question as invalid
- **THEN** lot A's approval is no longer blocked by it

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

### Requirement: Sessions that may propose the next identity are told of a dropped amendment

When a stale amendment no longer counts towards a lot's identity, the lot's Research session and the batch's Examine lead SHALL each be told once, naming the amendment, the fields it gave and why it went stale. The item SHALL NOT wake the lead by itself; the lead gets it in its next turn. When the identity the amendment was merged into is itself replaced before Match has dropped it, by a new one from Examine or a correction by the operator, no drop is told.

#### Scenario: The operator answers a question an amendment relied on

- **GIVEN** a lot whose Research amendment gave the MPN 1N4148W-7-F, and an idle Examine lead
- **WHEN** the operator answers a question that the amendment relied on and Examine's work didn't, which makes the amendment stale
- **THEN** Research is woken and told that the MPN was dropped and why, and its brief gives 1N4148W-7-F as context only
- **AND** the lead stays idle, and is told the same in its next turn.

### Requirement: Briefs list dropped amendments as context only

The briefs of the lot's Research and of the Examine lead SHALL list a dropped amendment with what it said, marked as context only, including for a Research session that starts after the drop, and after the identity it was merged into is replaced. A proposal citing it SHALL be refused.

#### Scenario: Citing a dropped amendment

- **GIVEN** a Research session whose brief lists a dropped amendment
- **WHEN** it publishes a new amendment that cites the dropped one
- **THEN** the new one is refused as stale.

#### Scenario: The lot has no Research session at the drop

- **GIVEN** a lot whose Research finished and whose session is over, and whose amendment gave the MPN 1N4148W-7-F
- **WHEN** the amendment is dropped, and Match later starts the lot's Research again, for the same identity or a new one
- **THEN** no session is started for the drop alone
- **AND** the new session's brief lists the amendment with 1N4148W-7-F and why it went stale, and its inbox still has the unread notice, before it can publish.

### Requirement: What a dropped amendment said is given only while its evidence is there

When evidence that a dropped amendment, or an output it relies on, rests on has been deleted, before or after the drop, the brief SHALL name its fields and why it went stale without what it said. The same SHALL apply when the server can't fully check whether such evidence was deleted. Either way the brief SHALL say that what it said was left out, and which of the two is the reason.

#### Scenario: Evidence deleted

- **GIVEN** a lot whose Research amendment gave the MPN 1N4148W-7-F and its manufacturer from a photo
- **WHEN** the operator deletes the photo
- **THEN** both are told that the MPN and manufacturer were dropped because their evidence was deleted, and neither the item nor the brief's dropped amendment gives 1N4148W-7-F.

### Requirement: A lookup cites a record only as InvenTree has it now

A search or listing that InvenTree answered, and a read by ID, SHALL give the reference of a record the batch holds only when that read agrees with what InvenTree says of the record now. This SHALL cover the results and the batch's own list beside them, which leaves out any record InvenTree didn't list. A search InvenTree didn't answer lists the batch's records as last read.

#### Scenario: A record its old name no longer finds

- **GIVEN** a batch holding the template "Access Time", since renamed "Latency" or deleted in InvenTree
- **WHEN** Research searches for "access time"
- **THEN** InvenTree lists nothing and no reference to the earlier read is given

#### Scenario: A record changed since the batch read it

- **GIVEN** a batch holding the template "Access Time", disabled or renamed in InvenTree since
- **WHEN** Research searches for it
- **THEN** the match shows how it is now, no reference to the earlier read is given, and asking for it by ID reads it again or refuses it

### Requirement: A catalogue search lists its matches

A catalogue search SHALL return each match's ID and name, and its citable reference when the batch already holds it. A category SHALL also have its path and whether it holds only subcategories, a template its units and whether a Part can't use it, and a company whether it isn't set up as a manufacturer. The search SHALL list the matches within its limit and never choose between them.

#### Scenario: A maker under a fuller name

- **GIVEN** a new batch, and InvenTree holding "National Semiconductor" and "National Instruments"
- **WHEN** Research searches companies for "National Semiconductor Corporation"
- **THEN** both are listed, neither is marked as the match, and nothing is read into the batch until Research asks for one by ID

#### Scenario: A company that isn't a manufacturer

- **GIVEN** InvenTree holding "Rockby Electronics" as a supplier only
- **WHEN** Research searches companies for "rockby"
- **THEN** it is listed as not set up as a manufacturer

### Requirement: Research suggests Part tags when Auto is on

A Research session whose input was sealed with the batch's Auto tags on SHALL be offered `read_tags`, a `propose` that takes `tags` on `research/1`, and an instruction to suggest tags for a new Part. No other session SHALL be offered the tool, the field or any text about tags.

`read_tags` SHALL search the configured InvenTree's tags by name, or with no search give the first 100 by name, with InvenTree's total. It SHALL share the other catalogue lookups' limits, write nothing to InvenTree or the batch, and say when InvenTree couldn't be searched, never that it has no such tag.

The server SHALL refuse a `read_tags` call, and an output with `tags`, unless the session's sealed input asks for tags and Auto is still on. It SHALL refuse `tags` outside full mode.

An output SHALL hold at most 8 tags. Each SHALL be 1 to 100 characters, with no comma, control character or space at either end, and SHALL give its confidence and sources. Two that InvenTree would take as one tag SHALL be refused. A tag's sources SHALL be checked, linked and able to make the output stale like those of Research's other values.

On publishing, the server SHALL record for each tag whether the session's own searches showed that InvenTree has it, showed that it doesn't, or didn't settle it.

#### Scenario: An existing tag and a new one

- **GIVEN** Auto on, InvenTree with the tags `audio` and `NOS`, and a Research session in full mode that called `read_tags` with no search
- **WHEN** it publishes `research/1` with the tags `audio` and `germanium`, each citing a delivered note
- **THEN** the output is stored, `audio` is recorded as one InvenTree has and `germanium` as one it doesn't, and the output's links name the note.

#### Scenario: Auto off

- **GIVEN** a Research session of a batch with Auto off
- **WHEN** it lists its tools and reads its opening
- **THEN** there is no `read_tags`, `propose` has no `tags` field, and nothing mentions tags
- **WHEN** it publishes `research/1` with `tags` anyway
- **THEN** the output is refused, naming the field, and nothing is stored.

#### Scenario: Auto turned off while Research runs

- **GIVEN** a session offered `read_tags`, and the operator then turning Auto off
- **WHEN** it publishes an output with `tags`
- **THEN** the output is refused with an instruction to publish without them, and the same output without `tags` is accepted.

#### Scenario: InvenTree can't be searched

- **GIVEN** Auto on and InvenTree unreachable
- **WHEN** the session calls `read_tags` and then publishes the tag `audio`
- **THEN** the answer says InvenTree wasn't searched, and the tag is stored as not settled.

#### Scenario: One tag in two spellings

- **WHEN** a session publishes the tags `NOS` and `nos`
- **THEN** the output is refused, naming the second.

#### Scenario: Filling an existing Part's gaps

- **GIVEN** Auto on and a lot in gaps mode
- **WHEN** its Research session publishes `tags`
- **THEN** the output is refused.

### Requirement: Outputs count by lot, not by attempt

The Processing read SHALL show the newest output of each kind for its lot, as current, provisional or stale, whichever of the lot's attempts published it. Newest SHALL mean from the attempt that took the lot last, then published last. An older output, or one of a retired lot, SHALL be shown only while its attempt is the job's current one, and then as stale. Review's values, field questions and plans SHALL use no output shown as stale.

#### Scenario: A lot started fresh

- **GIVEN** a lot whose failed session published a Research output that is not stale
- **WHEN** the operator starts it fresh and no session has claimed it, or the new one has published nothing
- **THEN** Processing lists the lot with that output still counting, and Review still uses its values.

#### Scenario: The new session publishes

- **GIVEN** that lot, whose new session then publishes a Research output
- **WHEN** Processing and Review are read
- **THEN** only the new output counts, and nothing is offered from the earlier one.

#### Scenario: The new session finishes without that kind

- **GIVEN** a lot started fresh, whose new session publishes an identity amendment and finishes with no Research output
- **WHEN** Processing is read
- **THEN** the earlier Research output is still shown beside the amendment
- **AND** it counts until something makes it stale, as the amendment does once Match merges it and the identity changes.

#### Scenario: The newest goes stale

- **GIVEN** a lot with two Research outputs, the newer of which goes stale
- **WHEN** Processing and Review are read
- **THEN** the newer is shown as stale, the older doesn't count, and Review is offered values from neither.

### Requirement: A kept output replaces what it was kept from

An output a session kept SHALL count as the newest of its kind for its lot, and the output it was kept from SHALL NOT be offered beside it. When the newest output of a kind no longer holds, the session SHALL be asked to decide on it even if an older one still holds. Keeping that older output SHALL store a copy.

#### Scenario: An older output still holds

- **GIVEN** a lot whose session published output A and then output B, and what B relies on changes while what A relies on doesn't
- **WHEN** the session keeps A
- **THEN** a copy of A is stored and is the lot's only output of that kind that counts.

### Requirement: An identity amendment counts while Match holds it

Research's identity amendments add to each other. Each SHALL be shown as current or provisional while it is not stale and Match holds it: in the lot's identity, waiting to be applied, or with its question open. One that was refused or dropped SHALL NOT count again.

#### Scenario: An amendment Match dropped

- **GIVEN** an amendment from an earlier attempt that Match merged, and a new Examine identity that replaced what it was merged into
- **WHEN** Processing is read
- **THEN** the amendment is not shown.

### Requirement: A limit never drops an output silently

A limit on how many outputs a job shows SHALL apply only after they are chosen. A job over it SHALL fail the read.

#### Scenario: Many replaced outputs

- **GIVEN** a lot whose sessions published more outputs than the limit, all but a few of them replaced
- **WHEN** Processing is read
- **THEN** the newest of each kind is shown.

### Requirement: A lot whose wait ended stays listed

The Processing read SHALL list a lot job that has no current attempt because its wait for a session ended, when a session took it before or, in a live batch, the wait failed, and its lot is not retired. It SHALL show the job in its own state, or as superseded in an archived batch, with the outputs that still count and nothing to cancel. Any other job no session ever took SHALL NOT be listed once its wait ends.

#### Scenario: Cancelled while waiting

- **GIVEN** a lot with a Research output, started fresh and waiting for a session
- **WHEN** the operator cancels the wait
- **THEN** Processing lists the lot as cancelled with its Research output.

#### Scenario: Never had a session

- **GIVEN** a lot waiting for its first session
- **WHEN** the operator cancels the wait
- **THEN** Processing does not list the job.

#### Scenario: A failed wait in an archived batch

- **GIVEN** a lot no session has had, whose wait failed for its size
- **WHEN** the operator archives the batch
- **THEN** neither Processing nor the header shows the job.

### Requirement: A finished lot starts again for a notice once its output is out of force

A lot that a failed session had finished SHALL stay Done and keep its output. Once the newest output that session published for it is no longer in force, and it has an unread notice that would wake a session, the system SHALL queue the lot's stage again, unless its batch is paused, Match doesn't let it start, or a limit below applies. Its next session SHALL be given every unread notice. A notice that would wake no session yet SHALL NOT queue it.

#### Scenario: A notice after the group failed

- **GIVEN** a Research session that finished a lot and then failed, once, so that recovery left the lot Done
- **WHEN** the operator corrects the count of an observation the lot's output relied on
- **THEN** the lot's Research is queued again although its identity is unchanged, and the new session reads what was corrected.

#### Scenario: A notice the failed session never read

- **GIVEN** a lot's first session, which finished it, was then told that a count the output relied on had changed, and failed before reading it
- **WHEN** the failed group is recovered
- **THEN** the lot is queued again and its next session is given the notice.

#### Scenario: A new identity after the failure

- **GIVEN** a lot left Done by its first session, which finished it and then failed
- **WHEN** Examine names the lot as something else, and its photos can be used
- **THEN** Match queues its stages under the new identity as for any finished lot that no session still holds, once, and the session that starts reads every notice waiting for the lot.

### Requirement: A finished lot's output is in force until Processing shows it as stale

An output SHALL count as in force until it is marked stale, a note it rests on is replaced, or a lot it rests on moves on from the Match outcome, identity or binding it was published under. While a finished lot's output is in force, a notice SHALL NOT queue the lot, and the output SHALL stay visible. The notice SHALL wait for the lot's next session, whatever starts it.

#### Scenario: A note the output cites is replaced

- **GIVEN** a finished lot whose first session failed, with an unread notice beside its output in force
- **WHEN** the operator replaces a photo note the output cites
- **THEN** Processing shows the output as stale and the lot's stage is queued again
- **AND** its next session is given the notice.

#### Scenario: A notice that leaves the output in force

- **GIVEN** a lot left Done by its first session, which finished it and then failed
- **WHEN** its Research is told that an amendment was dropped, which stales nothing in the output
- **THEN** no session starts for the notice alone, and the lot stays Done with its output shown and Start fresh available
- **AND** its next session, from Start fresh, Match or a later notice that stales the output, is given the notice.

### Requirement: A notice leaves a finished lot Done while its input can't be sealed

For a notice, the system SHALL take a finished lot from its last session's attempt only in the transaction that sealed its input and found that one session can take it. While the input can't be sealed, the notice SHALL wait and leave the lot Done with its out-of-date output. The system SHALL look again within 30 seconds of a change to the batch or the agent settings, and otherwise at least every 15 minutes, and SHALL NOT seal the input in between.

#### Scenario: The lot can't be sealed yet

- **GIVEN** a lot left Done by its first session, which finished it and then failed, whose Part has a selected attachment
- **WHEN** the operator corrects a count that its output relied on
- **THEN** the lot stays Done with its out-of-date output, and Start fresh is refused because of the attachment
- **AND** once the operator clears the attachment, the lot is queued again, or shows as Failed if its photos and notes no longer fit a session.

#### Scenario: A photo is still being decoded

- **GIVEN** a lot left Done by its first session, which finished it and then failed, with a photo still being decoded
- **WHEN** the operator corrects a count that its output relied on
- **THEN** the lot's job stays Done, and Processing shows it as superseded, as it does any job whose photos aren't ready and aren't over a session's limits, with its out-of-date output
- **AND** once the photo is decoded, the lot is queued again.

### Requirement: Restarting a finished lot for notices is limited

When the failed session had finished the lot, and the lot's group before that failed too, with no Start fresh since, a notice that would queue the lot under an unchanged Match outcome and Capture binding SHALL leave it Failed instead. A session started for a notice that fails before finishing the lot SHALL still get the one retry any unfinished lot gets. A lot left Failed this way SHALL keep its last attempt, and a session that Start fresh gives it SHALL be given the notice.

#### Scenario: The sessions keep failing

- **GIVEN** a lot started again for a notice, whose new session finished it and then failed too
- **WHEN** the operator then corrects a count that its output relied on
- **THEN** no third session starts, and the lot shows as Failed with Start fresh
- **AND** Start fresh gives a new session the notice.

#### Scenario: The session started for the notice fails before finishing

- **GIVEN** a lot started again for a notice
- **WHEN** the new session fails without finishing the lot
- **THEN** the lot is queued once more, and is Failed if that session fails before finishing too
- **AND** its next session is given the notice again only if no session has acknowledged it.

### Requirement: A finished lot too large for a session is marked Failed

When a notice would queue a finished lot whose input can be sealed but is over what one session can take, the system SHALL mark the lot Failed without queueing it, and the lot SHALL keep its last attempt. Under a new Match outcome or Capture binding that Match didn't queue it for, because its photos couldn't be used then, the lot SHALL instead stay Done, and SHALL be queued once its input fits, whatever failed before.

#### Scenario: The lot no longer fits a session

- **GIVEN** a lot left Done by its first session, which finished it and then failed, whose notes have since grown past the size limit of one session's input
- **WHEN** the operator corrects a count that its output relied on
- **THEN** no session starts and the lot shows as Failed, with Start fresh once its input fits again.

### Requirement: The rules on notices leave other ways to queue a finished lot alone

The rules on notices to a finished lot SHALL NOT limit Match, Start or Start fresh, which queue it by rules of their own.

#### Scenario: A new identity while the lot can't be sealed

- **GIVEN** a finished lot with a notice waiting, whose Part has a selected attachment
- **WHEN** the operator says that the lot is something else
- **THEN** Match queues its stage for the new identity at once, and it waits without an attempt, with its out-of-date output still listed
- **AND** once the operator clears the attachment, a session starts if the input fits, and is given the notice.

### Requirement: Start fresh measures a lot as its next claim would

Start fresh SHALL measure a lot's input as the lot's next claim would seal it for a session of its own. While that is over what one session can take, Start fresh SHALL be refused and the lot SHALL stay as it is.

#### Scenario: Start fresh at the size limit

- **GIVEN** a lot whose last session failed, whether or not it had finished the lot, and whose notes put its next claim's input just over the limit
- **WHEN** the operator reads Processing or asks for Start fresh
- **THEN** Start fresh is refused for the size of the input, and the lot keeps its last session's attempt
- **AND** once the notes are short enough to fit, Start fresh is accepted and the lot gets a session.

### Requirement: A lot its session kept isn't started again for the same notice

A lot that a live session keeps through an identity change SHALL NOT be given another session for the notice of that change. If that session fails before it publishes under the new identity, the lot is unfinished. It SHALL then be queued once more, unless its group before also failed without finishing it, with no Start fresh since.

#### Scenario: A live session kept the lot through a new identity

- **GIVEN** a lot's first session, still running, that published its output for the lot and kept the lot when it got a new identity
- **WHEN** Match tells the session what to do with it
- **THEN** no other session starts for that notice
- **AND** if the session then fails without publishing again, the lot is queued once. Its next session works under the new identity, and is given the notice only if no session has acknowledged it.

### Requirement: A lot over a session's limits says so

In a live batch, a lot over the media limits, for how many photos and documents one session takes and how much their notes hold, SHALL be shown in its own state with that as the reason, and SHALL NOT read as replaced by other work. A lot refused for its size when a session was due to take it SHALL be shown as Failed with the same reason until it is queued again. The reason SHALL say to remove photos or documents, and that shortening long notes may be enough.

#### Scenario: A lot fails its first wait

- **GIVEN** a lot no session has had, waiting for Research
- **WHEN** its notes grow past what one session takes before a session is due to take it
- **THEN** Processing lists its Research as Failed with that reason
- **AND** once the operator shortens the notes and queues it again, a session takes it.

#### Scenario: A finished lot gets more photos

- **GIVEN** a lot whose Research is Done
- **WHEN** it gets more photos than one session takes
- **THEN** its Research still reads as Done, with that reason, and Start fresh is refused.

#### Scenario: A question on a lot that grew

- **GIVEN** a lot with an open question from its session
- **WHEN** it gets more photos than one session takes
- **THEN** the question stays open and can be answered.

### Requirement: The size reason gives way where another says more

A waiting lot whose Part has a selected attachment SHALL give the attachment as its reason in place of its size. A lot whose wait was cancelled or replaced SHALL give no reason. The limit on a session's whole input, which the media and all other text share, SHALL be checked only when a session is due or Start fresh is offered, so a lot over that limit alone SHALL give no reason before then.

#### Scenario: The attachment comes first

- **GIVEN** a waiting lot over the limit, whose Part has a selected attachment
- **WHEN** the operator opens Processing
- **THEN** the lot says that a session can't take the attachment
- **AND** once the operator clears it, the lot says that it is over the limit.

### Requirement: A lot stays in its sessions when its identity changes

For `/7` work, an identity change by anyone SHALL NOT end a lot's membership of its Research or Images group, before or after the group's first turn. The lot SHALL wait in the group until its identity is current and Match has settled it, while its other lots run.

#### Scenario: A reading corrected while the group runs

- **GIVEN** a running Research session serving lots A and B, which has published an output for each
- **WHEN** the operator corrects a reading on lot A that its identity cites
- **THEN** lot A stays in the group and waits, the session keeps working on B, and no new Research session is claimed for A

#### Scenario: Before the group's first turn

- **GIVEN** an Images session claimed with lots A and B that has not run
- **WHEN** Examine publishes lot A's identity with a different MPN
- **THEN** lot A stays in the group and waits for Match, the session starts for B, and A runs in the same session once Match allows it

#### Scenario: Every lot of the group waits

- **GIVEN** a finished one-lot Research session
- **WHEN** the lot's identity goes stale
- **THEN** the session stays waiting without a concurrency slot until its lot can run again

#### Scenario: Claimed again once the identity settles

- **GIVEN** that waiting one-lot Research session, after a reading correction staled its lot's identity
- **WHEN** the lead publishes the lot's identity again with a different MPN and Match settles it
- **THEN** the worker claims the session, which receives the `match` item for the lot's new revision and runs, and is not queued again before that turn

### Requirement: The session is told what went stale and why

When a lot's identity stops being current for a session, each group holding it SHALL get an `identity_hold` to stop work on that lot at the end of its turn, and the items naming the cause and the outputs it staled SHALL wait with the lot. When the lot can run again, the session SHALL get one decision item naming the identity change and the outputs, questions and flags to decide on; a continuation `match` item MAY also list the same outputs. Each item that lets a held lot go on SHALL say that any hold on it is over, since one read can give both. A resumed turn SHALL name in its prompt each lot that can run, whose `match` item the session has acknowledged, and for which it has since neither stored an output nor finished a turn that began owing it. If one of those lots is held before the prompt is sent, the turn SHALL go back to the queue.

#### Scenario: A revision the session has not reached

- **GIVEN** a Research group working on lot A at identity revision 3
- **WHEN** a request moves A's identity to revision 4, which is current
- **THEN** the group gets an `identity_hold` for A, since A's identity is no longer current for it

#### Scenario: The hold reaches a running turn

- **GIVEN** a Research session mid-turn on lots A and B
- **WHEN** the operator moves a region that lot A's identity cites
- **THEN** the turn receives an `identity_hold` for A by steering, ahead of A's other items, and A's items wait

#### Scenario: A new identity settles

- **GIVEN** that session, with output P on lot A no longer current
- **WHEN** Examine publishes A's identity with MPN 74HCT00 and Match settles it
- **THEN** the session receives Examine's identity notice and then one `match` item naming the identity's change from revision 3 to 4, the MPN as the changed field, and P as an output to keep or revise

#### Scenario: The same identity after a correction

- **GIVEN** the same session, lot A's identity stale after a reading correction
- **WHEN** the lead publishes A's identity with the same MPN, manufacturer and aliases, and Match settles it
- **THEN** the session receives one decision item naming A's identity at the same revision with no changed field, and P as an output to keep or revise, possibly followed by a continuation `match` item that also lists P

#### Scenario: A hold and its release in one read

- **GIVEN** an idle Images session whose lot A was held by a region correction and released before the session's next turn
- **WHEN** that turn reads its inbox and gets the `identity_hold` and the decision item together
- **THEN** the decision item says that any hold on A is over, including one given with it

#### Scenario: A turn owed for a released lot

- **GIVEN** a group session that acknowledged lot A's `match` item and ended its turn without storing an output for A, with nothing new in its inbox
- **WHEN** it is resumed for the turn it is owed
- **THEN** its prompt says it has no new inbox items and names A as released, with no output stored since

#### Scenario: Two changes in a row

- **GIVEN** a Research session that acknowledged the `match` item for lot A's revision 4, which listed output P, and has not yet kept or revised P
- **WHEN** a second change moves A to revision 5 and Match settles it
- **THEN** the `match` item for revision 5 lists P as an output to keep or revise

#### Scenario: An operator correction that stands

- **GIVEN** a Research session whose output P on lot A cites Examine's identity, while the operator's identity correction for A stands
- **WHEN** Examine publishes A's identity again and the operator's identity stays in force at the same revision
- **THEN** P is no longer current, and the session receives one item naming A's identity at the same revision and P as an output to keep or revise

#### Scenario: One hold until the session is told to decide

- **GIVEN** a running Research session holding lot A, whose identity a reading correction has just staled, sending the session a hold
- **WHEN** the lead publishes A's identity with a different MPN before Match settles
- **THEN** the session gets no second hold, and gets one decision item once Match settles

#### Scenario: A correction while a settlement is in flight

- **GIVEN** a Research session holding lot A, whose identity Examine replaced with the same content, at the same revision, and whose search Match has not yet settled
- **WHEN** the operator corrects a reading A's identity cites, and then Match settles the search
- **THEN** the session gets a hold, the settlement's item does not end it, and the session stays held until the lead publishes A's identity again and Match settles that

#### Scenario: A correction while a new revision's search is in flight

- **GIVEN** a Research session holding lot A, which got a hold when Examine published A's identity with a different MPN, before Match settled its search
- **WHEN** the operator corrects a reading A's identity cites, and then Match settles the search
- **THEN** the session gets no second hold, A still waits after the settlement because its identity is not current, and when the lead publishes A's identity again with other content the session gets a new hold, answered by that identity's `match` item; republished with the same content, it gets no new hold and is told to go on once Match settles

#### Scenario: Same content after a hold, nothing to decide

- **GIVEN** a running Research session holding lot A, with no output on A yet, held after a reading correction staled A's identity
- **WHEN** the lead publishes A's identity with the same content
- **THEN** the session gets one item saying A can be worked on again with nothing to decide, and a later correction of A sends it a new hold

#### Scenario: The session's own amendment

- **GIVEN** a Research session and an Images session both holding lot A
- **WHEN** the Research session amends A's identity and the app merges it
- **THEN** the Images session gets a hold for A and the Research session does not, since it already waits on its own amendment

#### Scenario: The hold alone does not wake a session

- **GIVEN** a finished Images session holding only lot A
- **WHEN** lot A's identity goes stale
- **THEN** the session is not resumed until A can run again, and is then resumed with the hold, the stale notice and the decision notice in order

### Requirement: A session can keep an earlier output

A `/7` Research or Images session SHALL be able to keep an earlier `research/1` or `images/1` of its lot's lineage that is no longer current, under the lot's current identity, as it was or with a patch of the fields it changes, restating `relies_on` where a cited source changed. A kept output SHALL pass every check publishing does. An empty patch SHALL be a plain keep.

#### Scenario: Keep after a moved region

- **GIVEN** an Images session told that lot A's region moved and its crop output C, citing that observation at revision 3, is no longer current, and A's new identity has settled
- **WHEN** the session keeps C with no patch and `relies_on` citing the observation at revision 4
- **THEN** a new output equal to C apart from its reliance is stored, pinned to A's current outcome and identity revision, and named as kept from C

#### Scenario: A cited observation changed

- **GIVEN** a Research output P citing observation O at revision 3, which the operator's correction moved to revision 4
- **WHEN** the session keeps P without restating `relies_on`
- **THEN** it is refused as stale naming O, and keeping P with `relies_on` citing O at revision 4 is accepted

#### Scenario: Keeping while the lot waits

- **GIVEN** lot A's identity is stale and Match has not settled a new one
- **WHEN** the session keeps P
- **THEN** it is refused as stale, and nothing is stored

#### Scenario: Keeping a current output

- **GIVEN** output P, or a plain kept copy of P, is the lot's newest current output of its kind
- **WHEN** the session keeps P with no patch
- **THEN** the current one is returned and nothing is stored

#### Scenario: Keeping an output again after a patched copy

- **GIVEN** the session kept P with a patch, so the patched copy is the lot's newest current output of its kind
- **WHEN** the session keeps P with no patch
- **THEN** a new copy of P is stored and is the newest

#### Scenario: The lot stays reviewed

- **GIVEN** a lot marked reviewed whose Research output gave an accepted description, which went stale with a reading correction
- **WHEN** the session keeps that output with no patch
- **THEN** the lot stays reviewed

### Requirement: A partial redo is a patched keep

A session that finds part of an earlier output wrong SHALL be able to keep it with a patch that sets or removes only those fields. The app SHALL apply the patch to the earlier output, validate the whole result against its kind, and refuse it as a publish of that value would be refused. A value equal to the earlier output's SHALL count as unchanged for the lot's review.

#### Scenario: One value patched

- **GIVEN** a reviewed lot whose Research output gives an accepted description and an accepted Part name, and whose identity was replaced at the same revision after a reading correction, leaving its MPN and manufacturer as they were
- **WHEN** the session keeps the output with a patch setting a new name
- **THEN** the new output has the earlier description and the new name, it is current, and the lot's review is voided by the changed name alone

#### Scenario: A patch that breaks the output

- **GIVEN** a Research output whose description has one source
- **WHEN** the session keeps it with a patch removing that source
- **THEN** it is refused naming the description's sources, and nothing is stored

#### Scenario: A patch path that does not exist

- **GIVEN** an Images output with two images
- **WHEN** the session keeps it with a patch setting a field of the fourth image
- **THEN** it is refused naming that operation, and nothing is stored

#### Scenario: A patch of a field it may not change

- **WHEN** the session keeps an output with a patch setting `subject_id` or `relies_on`
- **THEN** it is refused naming that operation, and nothing is stored

### Requirement: A session closes its own questions after an identity change

An identity change SHALL close no question. A `/7` session SHALL be able to close an open question its current attempt asked, giving the reason: answered by the change, invalid, or redundant. The decision notice SHALL list the session's open questions on the lot. An open question SHALL keep blocking approval, if it does, until it is answered or closed, and Review SHALL mark one asked under an earlier identity revision. Flags SHALL stay.

#### Scenario: A blocking question about the old MPN

- **GIVEN** a Research session's open question about lot A, asked under identity revision 3 and marked as blocking approval, and another about its quantity
- **WHEN** the operator corrects A's MPN and Match settles revision 4
- **THEN** both questions stay open, the blocking one still blocks approval, Review marks both as asked before the lot's identity changed, and the decision notice lists both

#### Scenario: The session closes the answered question

- **GIVEN** that decision notice
- **WHEN** the session closes the blocking question as answered by the change
- **THEN** it no longer blocks approval, Review shows it closed with the reason, and the quantity question stays open

#### Scenario: The operator answers first

- **GIVEN** the same open quantity question after the identity change
- **WHEN** the operator answers it with a count, and the session then tries to close it
- **THEN** the count is written to the lot, the session's answer item names revision 3 as the one asked under and 4 as the lot's now, and the close is refused naming the question as answered

#### Scenario: The session closes first

- **GIVEN** the same open quantity question
- **WHEN** the session closes it as redundant, and the operator then submits an answer to it
- **THEN** the answer is refused as a stale question, and nothing is written to the lot

#### Scenario: Another session's question

- **WHEN** a session closes a question that another session asked
- **THEN** it is refused, and the question stays open

### Requirement: Sessions work under an identity revision

A `/7` Research or Images session SHALL work under the identity revision it was sealed with until it acknowledges a `match` item carrying a later one, and also under a revision that its own merged amendment made. It SHALL NOT publish or keep an output for a lot, ask about it or flag it unless the lot's identity is current at a revision it works under.

#### Scenario: Changed between a read and a publish

- **GIVEN** a Research session that read lot A at identity revision 3
- **WHEN** the operator corrects A's identity, and the session then publishes for A
- **THEN** the output is refused as stale, and nothing is stored

#### Scenario: A question while the lot is held

- **GIVEN** a Research session working under lot A's revision 3, after Match settled A at revision 4 and before the session reads its `match` item
- **WHEN** the session asks the operator about lot A
- **THEN** it is refused, telling the session to wait for A's new identity and acknowledge it first, and no question is stored; after `read_inbox` the same question is accepted under revision 4

#### Scenario: Acknowledged, then published

- **GIVEN** the same session, after Match settled A at revision 4 and its `match` item is pending
- **WHEN** the session reads its inbox, acknowledging the item, and publishes for A citing A's current identity
- **THEN** the output is accepted and pinned to revision 4

### Requirement: Lots leave a group only for these causes

A `/7` lot SHALL leave its Research or Images group only when Match skips its stage, its Capture binding cannot continue, it is cancelled, retired or regrouped, its session fails, or Start fresh (the operator starting the stage again for that lot) moves it. An identity change SHALL NOT release it. A failed session's incomplete lots SHALL be requeued one by one, each once in a row, and Start fresh on a lot SHALL move it to a new session.

#### Scenario: Amendment holds one Images lot

- **GIVEN** a running Images session serving lots A and B
- **WHEN** lot A's Research session amends A's identity and the new search finds a candidate
- **THEN** A stays in the Images group and waits with the session told, B keeps running, and A resumes in the same session once Match allows it.

#### Scenario: Session fails

- **GIVEN** an Images session that finished one of its three lots
- **WHEN** it fails
- **THEN** the two unfinished lots are requeued individually, and the finished lot keeps its proposal.

#### Scenario: A failed worker still occupies its slot

- **WHEN** a failed group still holds its worker slot
- **THEN** completed lot outputs remain available and every unfinished lot from the group waits for confirmed worker exit before another group can claim it, regardless of what requeued it
- **AND** unrelated groups can continue

#### Scenario: Start fresh on the last active lot

- **WHEN** the operator restarts the last active lot of a group whose provider process still holds its slot
- **THEN** the command accepts the restart, the lot waits for a replacement, and the worker can claim the replacement once the old slot is released after confirmed process exit.
