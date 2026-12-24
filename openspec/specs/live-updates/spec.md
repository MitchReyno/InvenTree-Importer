# live-updates Specification

## Purpose

Tell open browsers promptly that retained batch state has changed, through a bounded same-origin WebSocket that carries only commit-ordered cursor hints, so clients refetch authoritative snapshots instead of trusting pushed payloads, and fall back to polling whenever the channel is unavailable.

## Requirements

### Requirement: Live authorized channel

The web process SHALL serve the `bench-intake-live/3` WebSocket at `/api/v1/live` only to same-origin clients of a configured server, with at most eight connections. Each socket MUST authorize itself with one text `subscribe` frame carrying the current bootstrap CSRF token within five seconds; the token never appears in the URL.

#### Scenario: Valid subscription

- **GIVEN** a configured server and a same-origin socket
- **WHEN** the client sends `subscribe` with the current CSRF token and its retained cursors
- **THEN** the server replies with a `ready` frame listing the current cursor for each tracked stream (up to the newest 100 streams in scope, setting `truncated: true` when more exist).

#### Scenario: Refused subscription

- **GIVEN** an open socket
- **WHEN** it sends a wrong CSRF token or two cursors for the same stream at different sequences (`subscription_refused`), a `bench-intake-live/3` subscription carrying `batch_id`, two identical cursors, or a binary or second frame (`invalid_subscription`), or sends no subscription within five seconds (`subscription_required`)
- **THEN** the server closes it with code 1008 and the reason shown.

#### Scenario: Protocol mismatch

- **GIVEN** an open socket
- **WHEN** the subscription names another protocol version such as `bench-intake-live/2` or `bench-intake-live/1`
- **THEN** the server closes it with code 1002 (`version_mismatch`), distinct from 1008 (`invalid_subscription`), so the client can require a reload.

#### Scenario: Refused upgrade

- **GIVEN** a different Origin, a server in `setup_required`, or eight open connections
- **WHEN** a client requests the upgrade
- **THEN** it receives HTTP 403 `live_unavailable`.

### Requirement: Live commit-ordered cursor hints

Each `changed` frame SHALL carry only the batch ID, stream ID, the stream's committed head sequence as an exact decimal string, a `reset` flag, the `topics` its newly committed events touch (from a fixed list), `progress_count` and `status_covered` (`0` and `false` until progress delivery is enabled). Hints SHALL reflect only committed events read in a repeatable-read, read-only transaction, and MUST NOT carry event payloads, domain data or commands.

#### Scenario: Committed edit

- **GIVEN** a subscribed client whose stream is already tracked after its initial `ready`, with no replacement `ready` due
- **WHEN** a Capture edit commits
- **THEN** the client receives a `changed` frame whose sequence equals the edit response's cursor, with `reset: false`, topics that include `capture`, and no payload.

#### Scenario: Edit before initial ready

- **GIVEN** a client that read a batch snapshot with cursor `n` and subscribes with it
- **WHEN** a single edit commits after the snapshot and before the initial projection reads the heads, and the stream is within the tracked 100-stream window
- **THEN** the initial `ready` carries `n + 1`; no `changed` frame repeats that head.

#### Scenario: Window whose topics cannot be listed

- **GIVEN** a subscribed client whose stream is already tracked, with no replacement `ready` due
- **WHEN** the next window is a reset, cannot be listed, or holds an event kind with no topic mapping
- **THEN** its `changed` frame names every topic; every kind an installed trigger writes maps to at least one topic.

#### Scenario: Uncommitted event

- **GIVEN** a transaction that has appended an event but not committed
- **WHEN** the projection is read
- **THEN** it still reports the previous head, and reports the new head only after commit.

#### Scenario: Sequence beyond JavaScript precision

- **GIVEN** a stream head of `9007199254740992`
- **WHEN** one more event commits
- **THEN** the hint reports exactly `9007199254740993`.

### Requirement: Live reset on gaps

The server SHALL set `reset: true` for a stream when the client's cursor is unknown, more than 128 events behind, or when the retained events between the cursor and the head are not contiguous, unless an initial or replacement `ready` is due, which takes precedence. A reset tells the client to reload a complete snapshot rather than rely on an incomplete event tail. A cursor ahead of the committed head SHALL instead produce a replacement `ready` frame on the channel.

#### Scenario: Cursor too far behind or ahead

- **GIVEN** a client cursor more than 128 events behind the head, or a cursor greater than the head
- **WHEN** the projection is read
- **THEN** a cursor too far behind gets a hint with `reset: true` (or only the `ready` that is due), and a cursor ahead of the head gets a replacement `ready` frame rather than a `changed` frame.

### Requirement: Live scope and stream limit

The projection SHALL include only batches of the configured actor, target and context, ordering the most recently updated first, and SHALL track at most 100 streams, flagging `truncated` in the `ready` frame when more exist. A rotated target context MUST end the subscription.

#### Scenario: Capped subscription

- **GIVEN** 101 batches in scope and a client subscribing with a retained cursor for the oldest batch
- **WHEN** the server builds the initial `ready` frame
- **THEN** `ready` lists only the newest 100 tracked streams with `truncated: true`, and the retained cursor does not pin the older batch into the tracked set.

#### Scenario: Foreign scope

- **GIVEN** a projection read for a different actor
- **WHEN** it lists streams
- **THEN** it returns no streams.

#### Scenario: Target context rotated

- **GIVEN** an open subscription
- **WHEN** the configured target context is no longer current
- **THEN** the projection fails with `live_context_changed` and the server closes the socket with code 1012.

### Requirement: Live projection only

The live channel SHALL be a projection service: it MUST NOT receive an inventory transport or command closure, accept command frames, or dispatch any approval, answer, cancellation or edit. Reconnecting MUST NOT submit any command.

#### Scenario: Command frame

- **GIVEN** an open socket
- **WHEN** it sends `{"type":"cancel","run_id":…}`
- **THEN** the server closes it with code 1008 and the owned fake target records no POST.

### Requirement: Live connection bounds

The server SHALL bound each connection's liveness, lifetime, input size and send queue, and SHALL terminate every open socket at shutdown.

#### Scenario: Oversized input

- **GIVEN** an open subscribed socket
- **WHEN** it sends 16,385 bytes
- **THEN** the server closes it with a non-normal close code and no target effect occurs.

#### Scenario: Slow peer

- **GIVEN** a peer whose buffered bytes plus the next frame exceed 64 KiB
- **WHEN** the server sends a frame
- **THEN** it terminates the peer instead of buffering more.

#### Scenario: Heartbeat and lifetime

- **GIVEN** an open subscription
- **WHEN** time passes
- **THEN** the server re-reads it about once a second, sends a heartbeat frame and ping every ten seconds, terminates a peer that missed the previous pong, and closes the connection after five minutes with code 1012.

### Requirement: Live events committed with domain changes

Domain transactions that change retained batch state (Capture edits and manual dispatch, cancellation and run decisions) SHALL append their stream event in the same transaction, holding the stream-head lock until commit, so event order follows commit order and a rolled-back change publishes nothing. Batch snapshots SHALL return their stream cursor from the same repeatable-read view as the state.

#### Scenario: Snapshot then hint

- **GIVEN** a client that read a batch snapshot with cursor `n`, subscribed with that cursor and received its initial `ready` tracking that stream at `n`, with no replacement `ready` due
- **WHEN** a single edit commits after that `ready`
- **THEN** it receives a `changed` hint for `n + 1` without a reset.

### Requirement: Live client reconciliation and polling fallback

The browser SHALL pause routine polling while the channel is live and refetch retained reads after each hint, and SHALL fall back to polling and reconnect whenever the channel fails. Unsaved drafts, pinned identities and command keys MUST be preserved.

#### Scenario: Disconnect while editing

- **GIVEN** a live client with an unsaved draft
- **WHEN** the socket closes
- **THEN** routine polling resumes, the draft remains, and reconnecting sends only a new subscription.

#### Scenario: Invalid or regressing frame

- **GIVEN** a live client
- **WHEN** a frame fails validation, repeats a stream cursor, regresses a sequence, or the server closes with 1002
- **THEN** the client stops reconnecting, reports that an application update is required, asks the operator to save or discard unsaved work before reloading, and sends no command.

#### Scenario: Hint during the initial read

- **GIVEN** an initial snapshot read still in flight
- **WHEN** a hint arrives
- **THEN** the client cancels and repeats the read so the older late result is not adopted.

#### Scenario: Polling intervals

- **GIVEN** a live channel
- **WHEN** it is healthy, truncated or unavailable
- **THEN** routine polling is paused, runs every fifteen seconds, or runs every two seconds respectively, and window focus or network recovery also refetches retained reads.

#### Scenario: Reconnect

- **GIVEN** a socket that closes, goes thirty seconds without a frame or cannot connect
- **WHEN** the client recovers
- **THEN** it refreshes bootstrap authorization and reconnects with exponential backoff capped at thirty seconds plus jitter.

### Requirement: Live unverifiable workspace state

When a manual review or Processing workspace cannot refresh its retained state, it SHALL keep showing the last retained snapshot, say that status is unavailable and disable its commands until a read succeeds. Unsaved input MUST be kept.

#### Scenario: Read fails after disconnect

- **GIVEN** the manual review workspace is open and its next read fails or is paused offline
- **WHEN** it renders
- **THEN** it shows "Status unavailable. Showing the last retained snapshot; commands are disabled until the application can verify current state." and its commands are disabled.

#### Scenario: Processing read fails with an unsaved answer

- **GIVEN** a Processing workspace with a typed but unsaved answer
- **WHEN** a refresh fails
- **THEN** it shows "Processing status unavailable", disables queue, cancel and answer actions while keeping the typed value, and re-enables them after the next successful read.

### Requirement: Commands wait quietly for a verified read

A workspace showing cached or restored data SHALL keep its commands disabled until a successful HTTP read for that resource and scope, whose request started after it opened, has been adopted into the cache. A manual cache write (even of equal data), a restored entry, or a failed, cancelled or paused read SHALL NOT count.

#### Scenario: A cache write is not a verified read

- **GIVEN** Processing reopened while another view wrote its snapshot into the cache
- **WHEN** no HTTP read of its own has been adopted since it opened
- **THEN** its commands stay disabled until its own read lands.

### Requirement: The wait is quiet

While a workspace waits for a verified read, its disabled commands SHALL give the reason "Updating…" on hover, on keyboard focus and to assistive technology, its inputs SHALL keep their values, and no banner SHALL show unless the wait passes 3 s or the read fails.

#### Scenario: A draft open during a refresh

- **GIVEN** Review reopened from cache with a lot edit still open, and its first read still running
- **WHEN** the operator hovers or tabs to "Mark selected reviewed"
- **THEN** the command is announced as unavailable with "Updating…", stays focusable and does nothing when pressed; when the read lands, the draft is kept and the command stays unavailable because the lot edit is unsaved.

#### Scenario: A clean selection during a refresh

- **GIVEN** Review reopened from cache with lots selected, no edit open, and its first read still running
- **WHEN** that read is adopted
- **THEN** "Mark selected reviewed" becomes available.

#### Scenario: Read fails

- **GIVEN** a cached workspace whose read fails
- **WHEN** it renders
- **THEN** the existing "Status unavailable…" banner shows and the commands stay disabled, as "Live unverifiable workspace state" requires.

### Requirement: Background refreshes keep commands available

Once a workspace has a verified read, later background refreshes SHALL NOT disable its commands beyond each command's own conditions; for example, Review's acceptance still waits for its read to settle at the current capture revision. Each command SHALL keep its own expected revision and draft checks.

#### Scenario: Background refresh after verification

- **GIVEN** Review verified by a read since it opened
- **WHEN** a later live hint starts a background refresh
- **THEN** its manual-workflow commands stay available and each still sends its own expected revision, while acceptance waits for the read to settle at the current capture revision.

### Requirement: Commands without a revision wait for a settled read

A command that sends no expected revision (Pause, Resume, delivering instructions, and any other the audit finds) SHALL be available only with a settled verified read whose request started after the last relevant live hint was received, and SHALL be checked again when pressed.

#### Scenario: Instructions saved during a hint

- **GIVEN** Processing, where the operator saves an instruction edit and its live hint arrives before the save returns
- **WHEN** the automatic delivery is due
- **THEN** it waits as "Delivery pending" until a read started after the hint settles, then sends once, and Retry sends through the same gate.

#### Scenario: Commands without a revision

- **GIVEN** Processing, the Agents page or Settings › Agents showing Pause or Resume
- **WHEN** a read hasn't landed yet, or a relevant live hint has arrived, including during the reconciliation delay or while reconciliation waits behind a read already running
- **THEN** Pause and Resume, which send no expected revision, are unavailable until a read started after that hint settles, and are checked again when pressed.

### Requirement: Cached reads survive a reload in the same session

The app SHALL keep display-only snapshots of allowlisted reads in the browser tab's session storage, so a reload shows the last data at once while it refreshes. A snapshot SHALL be shown only after a fresh bootstrap confirms the same actor, target and target context, SHALL never count as a verified read, and SHALL expire after 12 hours or when the app build changes.

#### Scenario: Reload on Review

- **GIVEN** Review was read in this tab
- **WHEN** the operator reloads the page
- **THEN** the last Review data shows at once with commands disabled, and the page refreshes as on a return visit.

#### Scenario: New build or another target

- **GIVEN** reads persisted under one app build and target
- **WHEN** the app loads with a new build, or bootstrap reports another target
- **THEN** none of the persisted reads are shown.

### Requirement: Only allowlisted reads are stored

Only allowlisted resources, through display projections, SHALL be stored, under the app's own keys. Bootstrap and its CSRF token, credentials and sign-in payloads, the Agents list and session identifiers, media bytes and previews, URLs or keys carrying credentials, drafts, mutations, command intent and debug reads SHALL NOT be.

#### Scenario: What is stored

- **GIVEN** a session with Review, Processing and Agents read, and a credential dialog used
- **WHEN** session storage is inspected
- **THEN** it holds only the allowlisted display reads, with no CSRF token, credential, session identifier, draft or pending mutation.

### Requirement: A replaced read is not a failure

A read cancelled because a live update replaced it SHALL wait for the replacing read, for at most 10 seconds, and SHALL show nothing while it waits. Only a replacing read that fails, pauses or doesn't settle in time SHALL count as unavailable. A cancelled read SHALL still never verify a command.

#### Scenario: Live update during the reload after an answer

- **GIVEN** the operator answers a question, and the reload of saved values that follows is in flight
- **WHEN** the answer's live update cancels that read and a replacing read succeeds
- **THEN** no banner or message shows on any tab, and the new saved values show.

#### Scenario: Replacing read fails

- **GIVEN** a reload of saved values cancelled by a live update
- **WHEN** the replacing read fails
- **THEN** the batch reports the saved values as unavailable.

### Requirement: Unavailable saved values are reported calmly

When saved values can't be read, the batch SHALL show an amber notice saying when the values shown were loaded, with Try now, SHALL keep trying, and SHALL clear the notice once a read succeeds. Only when there are unsaved changes SHALL it name them, say they are kept and offer "Discard my changes". After a confirmed command whose status can't be read, Processing SHALL say "Saved. Showing the last status from HH:MM until it can be read again."

#### Scenario: Nothing edited

- **GIVEN** no unsaved changes, and the server can't be read after a save
- **WHEN** the reload fails
- **THEN** an amber notice reads "Couldn't load the latest values. Showing what was loaded at 13:12. Trying again…" with Try now and no Discard, and it clears itself once a read works.

#### Scenario: Unsaved changes

- **GIVEN** unsaved changes to Lot 3's quantity and Lot 5's location, and the server can't be read
- **WHEN** the reload fails
- **THEN** the notice says "Your unsaved changes to Lot 3 · quantity and Lot 5 · location are kept." with Try now and "Discard my changes", which drops only those changes.

#### Scenario: Saved command, status unavailable

- **GIVEN** an answer the server confirmed, and the Processing read after it fails
- **WHEN** Processing shows the outcome
- **THEN** it reads "Saved. Showing the last status from 13:12 until it can be read again.", and its commands stay disabled until a read succeeds.

### Requirement: Live agent settings revision hint

A subscribed socket SHALL receive an `agent_settings` frame carrying only the agent settings revision when a pass reads a revision different from the one its last pass read and sends no `ready`. The revision SHALL reflect only committed saves, and the frame MUST NOT carry settings, credential facts or commands. The browser SHALL treat the frame as it treats a `changed` frame: a hint to refresh its retained reads.

#### Scenario: A committed save

- **GIVEN** two subscribed sockets whose next pass sends no `ready`
- **WHEN** an agent settings save commits
- **THEN** each socket receives one `agent_settings` frame with the new revision, and no second frame while the revision stays the same

#### Scenario: A save in the pass that replaces ready

- **GIVEN** a subscribed socket
- **WHEN** an agent settings save commits before its next pass, and so does a new batch that enters the socket's tracked streams
- **THEN** the pass sends the replacement `ready`, on which the browser refreshes its reads, and no `agent_settings` frame for that save, then or on a later pass

#### Scenario: An uncommitted save

- **GIVEN** a subscribed socket and a transaction that has written a new settings revision but not committed
- **WHEN** the socket's pass runs
- **THEN** no frame carries the uncommitted revision, whatever else the pass sends, including a frame for an earlier committed revision the socket has not yet read. The uncommitted one is announced only by the first pass that reads it committed, when that pass sends no `ready`

#### Scenario: A save before the first pass

- **GIVEN** a client that read the agent settings and then subscribes
- **WHEN** a save commits before the socket's first pass
- **THEN** no `agent_settings` frame is sent for it, and the browser reads the saved settings when it refreshes its reads on `ready`

#### Scenario: The browser receives the frame

- **GIVEN** a page holding the agent settings read and another read
- **WHEN** an `agent_settings` frame arrives
- **THEN** both reads are refreshed, as on a `changed` frame, and a frame of this type with any other field is refused as an invalid frame

### Requirement: Live connections end with the session

In sign-in mode, a live connection SHALL open only for a session with granted access. The server SHALL close it within 15 seconds of the session ending or its access being refused, and MUST NOT send further workspace updates on it after that is known.

#### Scenario: Signed out in another tab

- **GIVEN** two tabs of one session with live connections
- **WHEN** the operator signs out in one tab
- **THEN** both connections close within 15 seconds, and neither can reconnect without a new sign-in.

#### Scenario: Permission removed with an idle tab

- **GIVEN** an open live connection and no other requests
- **WHEN** a needed permission is removed in InvenTree
- **THEN** the connection closes within 90 seconds.

#### Scenario: No session

- **GIVEN** a server in sign-in mode and a browser without a session
- **WHEN** it requests the live upgrade
- **THEN** it receives HTTP 403 `live_unavailable`.
