# live-updates Specification

## Purpose

Tell open browsers promptly that retained batch state has changed, through a bounded same-origin WebSocket that carries commit-ordered cursor hints and, for display alone, agents' newest status lines, so clients refetch authoritative snapshots instead of trusting pushed payloads, and fall back to polling whenever the channel is unavailable.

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
- **WHEN** the subscription names another protocol version, such as `bench-intake-live/2` or `bench-intake-live/1` from a tab loaded before the upgrade
- **THEN** the server closes it with code 1002 (`version_mismatch`), distinct from 1008 (`invalid_subscription`), and the tab stops reconnecting and reports that an application update is required.

#### Scenario: Refused upgrade

- **GIVEN** a different Origin, a server in `setup_required`, or eight open connections
- **WHEN** a client requests the upgrade
- **THEN** it receives HTTP 403 `live_unavailable`.

### Requirement: Live commit-ordered cursor hints

Each `changed` frame SHALL carry only the batch ID, stream ID, the stream's committed head sequence as an exact decimal string, a `reset` flag, the topics its newly committed events touch, a `progress_count` and a `status_covered` flag. Topics SHALL come from a fixed list, and every event kind SHALL map to at least one topic. A window the server cannot list, or one holding an event kind without a mapping, SHALL be sent as a reset, which names every topic and makes the client refetch every reconcilable read in scope. Hints SHALL reflect only committed events read in a repeatable-read, read-only transaction, and MUST NOT carry event payloads, domain data or commands.

#### Scenario: Committed edit

- **GIVEN** a subscribed client whose stream is already tracked after its initial `ready`, with no replacement `ready` due
- **WHEN** a Capture edit commits
- **THEN** the client receives a `changed` frame whose sequence equals the edit response's cursor, with `reset: false`, topics that include `capture`, and no payload.

#### Scenario: Edit before initial ready

- **GIVEN** a client that read a batch snapshot with cursor `n` and subscribes with it
- **WHEN** a single edit commits after the snapshot and before the initial projection reads the heads, and the stream is within the tracked 100-stream window
- **THEN** the initial `ready` carries `n + 1`; no `changed` frame repeats that head.

#### Scenario: Several events in one frame

- **GIVEN** a Capture edit and a status line commit for the same already tracked batch stream between two server reads, with no `ready` due
- **WHEN** the next frame is sent
- **THEN** it reports the newer head once, its topics include `capture` and `status` (from the committed kinds), and `status_covered` says whether the line was delivered as progress.

#### Scenario: Undelivered status in a mixed window

- **GIVEN** a window with a Capture edit and a status line whose progress is suppressed or can't be built, on an already tracked batch stream with no `ready` due
- **WHEN** the `changed` frame is sent
- **THEN** its topics are `capture` and `status`, with `status_covered: false`; the browser widens only the status contribution to `sessions` for display, and command cutoffs still treat the status part as status. When an initial or replacement `ready` is due, that `ready` takes precedence instead of sending a `changed` frame.

#### Scenario: Committed head moves backwards

- **GIVEN** a subscribed client and a stream whose committed head drops below the cursor last sent, for example after a restore
- **WHEN** the server next reads the projection
- **THEN** it sends a replacement `ready` with the new cursor set, each cursor naming its batch, rather than a lower `changed`. The client treats it as a scope-wide restored-history boundary: it clears pushed progress, stops counting earlier reads as proof for commands, adopts the restored snapshot in clean workspaces even at an equal or lower revision, keeps drafts visible so the operator can copy them before explicitly discarding and loading the restored state (old drafts cannot be resubmitted in place), and reconciles every reconcilable read in scope.

#### Scenario: Reset or unknown kind

- **GIVEN** a client cursor more than 128 events behind the head, or a window holding an event kind with no mapping
- **WHEN** the frame is sent
- **THEN** for an already tracked stream with no `ready` due, it has `reset: true` and names every topic, and a client with reads mounted for two batches refetches all of their reconcilable reads. When an initial or replacement `ready` is due, the `ready` takes precedence: it reconciles the full scope and clears cached-read proofs, with no reset `changed` at the same head.

#### Scenario: Unmapped event kind in source

- **GIVEN** a call site that appends an event kind missing from the topic table
- **WHEN** the server is typechecked or tested
- **THEN** the check fails naming that kind.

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

The server SHALL set `reset: true` for a stream when the client's cursor is unknown, more than 128 events behind, or when the retained events between the cursor and the head are not contiguous, unless an initial or replacement `ready` is due, which takes precedence. A reset tells the client to reload a complete snapshot rather than rely on an incomplete event tail. A cursor ahead of the committed head SHALL instead produce a replacement `ready` frame, which the client treats as a restored-history boundary.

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

The server SHALL bound each connection's liveness, lifetime, input size, send queue and projection pass, and SHALL terminate every open socket at shutdown. A projection pass that misses its deadline, or whose socket closes first, SHALL stop its database work (including a pending wait for a connection) and release its connection; an overdue pass also closes the socket, even while pings are answered.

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

#### Scenario: Stalled projection

- **GIVEN** several subscriptions whose projection passes stall while heartbeats continue, and clients reconnecting
- **WHEN** a pass misses its five-second deadline
- **THEN** it schedules no further replay queries, its in-flight query is cancelled, its transaction rolls back and releases its connection, the socket closes with 1012, and an ordinary HTTP read can still get a database connection.

### Requirement: Live events committed with domain changes

Domain transactions that change retained batch state SHALL append their stream event in the same transaction, holding the stream-head lock until commit, so event order follows commit order and a rolled-back change publishes nothing. These include:

- Capture edits;
- manual dispatch, cancellation and run decisions;
- agent session state changes and slot releases for an in-scope attempt;
- session status lines, each with an event naming its outbox session and sequence, and other history-visible outbox items, each with an event, appended last in the transaction (outbox items that history excludes, such as photo releases, are exempt);
- pause and resume, per affected batch;
- inbox items.

Batch snapshots SHALL return their stream cursor from the same repeatable-read view as the state.

#### Scenario: Snapshot then hint

- **GIVEN** a client that read a batch snapshot with cursor `n`, subscribed with that cursor and received its initial `ready` tracking that stream at `n`, with no replacement `ready` due
- **WHEN** a single edit commits after that `ready`
- **THEN** it receives a `changed` hint for `n + 1` without a reset.

#### Scenario: Edit before the initial projection

- **GIVEN** a client that read a batch snapshot with cursor `n` and subscribes with it
- **WHEN** a single edit commits after the snapshot and before the initial projection reads the heads, and the stream is within the tracked 100-stream window
- **THEN** the initial `ready` carries `n + 1` and the client reconciles the full scope; no `changed` frame repeats that head.

#### Scenario: Agent write without a hint

- **GIVEN** a code path that writes agent session, slot, history-visible outbox, pause or inbox state for an in-scope batch
- **WHEN** the server test suite runs
- **THEN** a test fails unless that path appends a stream event for the batch last in the same transaction, after every domain lock it takes.

#### Scenario: Slot released for a finished session

- **GIVEN** a held slot whose session is running, or already terminal
- **WHEN** the slot is released
- **THEN** the batch's stream advances once, after the slot update, in the same transaction, and a release that loses its compare-and-update publishes nothing.

### Requirement: Live client reconciliation and polling fallback

The browser SHALL pause routine polling while the channel is live and refetch retained reads after relevant hints, and SHALL fall back to polling and reconnect whenever the channel fails. Processing status lines, agent session lists and Settings session totals SHALL use the retained polling interval. Header work, whose slot occupancy has to stay current without a hint, SHALL also attempt a verification read every 45 seconds while the channel is live. Unsaved drafts, pinned identities and command keys MUST be preserved.

#### Scenario: Disconnect while editing

- **GIVEN** a live client with an unsaved draft
- **WHEN** the socket closes
- **THEN** every relevant cached read is marked not current before routine polling resumes, the draft remains, and reconnecting sends only a new subscription. Retained data stays visible but doesn't verify current displays or revisionless commands until a fallback read settles.

#### Scenario: Invalid or regressing frame

- **GIVEN** a live client
- **WHEN** a frame fails validation, lists a stream twice within one `ready`, carries a `changed` sequence equal to the stream's current cursor, carries a `changed` sequence lower than the stream's cursor, or the server closes with 1002
- **THEN** the client stops reconnecting, reports that an application update is required, keeps unsaved work and unconfirmed sends on screen for the operator to copy or discard before reloading, and sends no mutating request.

#### Scenario: Hint during the initial read

- **GIVEN** an initial snapshot read still in flight
- **WHEN** a relevant hint arrives
- **THEN** if the hint is command-relevant (any non-status kind, `ready`, reset or coverage loss), the client cancels and repeats the original initial read so its older result is not adopted and establishes no initial verification; a display-only status hint neither cancels it nor stops it from establishing verification. A replacement that is itself overtaken by a later command-relevant hint may finish and be kept as retained data, but establishes no initial verification. A workspace already verified before the hint keeps its revision-checked commands, except Start fresh, Review's two Processing-dependent suggestions and Delete, while its display shows the refresh.

#### Scenario: Polling intervals

- **GIVEN** a live channel
- **WHEN** it is healthy, truncated or unavailable
- **THEN** routine polling is paused, runs every fifteen seconds, or runs every two seconds respectively, and window focus or network recovery also refetches retained reads.

#### Scenario: Agents working on a healthy channel

- **GIVEN** a healthy, untruncated channel, with Processing, the Agents page, Settings › Agents and the header open, and sessions publishing status lines
- **WHEN** a minute passes
- **THEN** Processing status, session list and session total reads are made only after relevant hints, focus, reconnect recovery, a 15-second retry while a read is failed and visible, or (for the session list) local midnight; header work attempts at most one timed verification read per 45 seconds; and none of these status, list, total or work reads polls in a background tab.

#### Scenario: Slot limit saved in another tab

- **GIVEN** a slot meter, or a Start fresh choice, visible in one tab on a healthy channel that then carries no frames, or only complete `status` frames
- **WHEN** the agent settings are saved in another tab
- **THEN** a foreground settings verification read is attempted within 45 seconds. When it sees a new settings revision, the meter's limit updates and the session list and Processing reads that carry Start fresh eligibility are refetched. If that read fails or its newest successful read is over 60 seconds old, the limit and any settings-dependent Start fresh decision show as updating or unavailable; decisions that did not consult settings are unaffected.

#### Scenario: Lane occupancy outside the subscription

- **GIVEN** a healthy channel and a slot held by the actor's session in another target context
- **WHEN** that slot is released
- **THEN** neither the header nor the scoped session totals change, because neither read counts another target context's session.

#### Scenario: No frame for thirty seconds

- **GIVEN** a live client whose last frame arrived over thirty seconds ago, with its periodic check delayed, as in a background tab
- **WHEN** the operator returns to the tab, presses a command gated on a post-hint read or a live-confirmed proof, or a late frame such as a heartbeat arrives
- **THEN** the client treats coverage as lost at once: it ignores the late frame, marks relevant reads not current, starts fallback polling and retires the socket, without waiting for the socket to close, and restores live mode only on a replacement socket's valid `ready`.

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

### Requirement: Writes without a history identity are refused

Once the server reports a history identity, it SHALL allow a missing `X-Intake-History` header on an Intake API write only far enough for legacy chat exact-receipt replay (refusing any other missing-history write as update-required with no mutation), and SHALL always refuse an explicitly mismatched `X-Intake-History` before receipt replay.

#### Scenario: Old tab writes before its socket closes

- **GIVEN** an open tab from before history identities, whose `1002` close is held and which has obtained a valid write token
- **WHEN** it sends a write with no history identity
- **THEN** the server refuses it with update-required and changes nothing; a legacy chat retry matching a committed receipt still returns that receipt, whereas any explicit mismatched `X-Intake-History` header is refused before replay.

### Requirement: Writes from an outdated client are refused

Every Intake API request SHALL carry the client's API level. The server SHALL refuse a write whose level it doesn't support (missing, older or newer) with update-required and no mutation, except exact replay of a committed chat receipt. A server whose write contract changes SHALL change the levels it supports. When a refusal carries only the update-required signal (or matches the client's history), the client SHALL treat it as update-required and keep its drafts; if the response also carries a different qualified history identity, that history takes precedence and puts the client into the restored-history boundary instead.

#### Scenario: Tab left open across a deploy

- **GIVEN** an open tab whose client level the deployed or rolled-back server doesn't support, holding a valid write token and a draft, with no `1002` close
- **WHEN** it sends a write
- **THEN** the server refuses it with update-required and changes nothing, the tab enters update-required and keeps the draft, and an exact replay of a committed chat receipt is still served.

### Requirement: Stream removal sends a replacement ready

When a tracked stream leaves a subscription that remains authorized, the server SHALL send one replacement `ready` frame, even if no stream is added and truncation is unchanged. The client SHALL replace its cursor set with the frame's, and clear cached-read proofs for the affected scope before refetching.

#### Scenario: Stream removed while another advances

- **GIVEN** a connection subscribed to streams A and B
- **WHEN** B leaves the subscription in the same projection pass in which A advances
- **THEN** the client receives one replacement `ready` covering A at its new head, drops B's cursor, and clears proofs for the affected scope before refetching; no `changed` frame repeats A's head.

### Requirement: Restored history boundary

The server SHALL report the database's history identity in bootstrap, in every `ready` frame and on every HTTP response, and a restore SHALL give the database a new one. When the client sees a different history identity, it SHALL treat the whole scope as a restored-history boundary. Earlier reads lose their proof, queued writes and waiters from before the boundary are abandoned, and drafts are kept for comparison. The server SHALL refuse a command naming an earlier history identity.

#### Scenario: Server running without a database

- **GIVEN** a configured web API started without a database
- **WHEN** a tab loads its bootstrap
- **THEN** the bootstrap response carries an explicit no-database marker instead of an identity, leaving the bootstrap body unchanged for older tabs, and the tab stays read-only without an update-required prompt; a bootstrap from a configured server with neither an identity nor that state still enters update-required before adopting its write token.

#### Scenario: Restore with unchanged or higher heads

- **GIVEN** a tab open across a restore whose streams come back at equal or higher heads, or missing
- **WHEN** it reconnects and sees the new history identity
- **THEN** it treats the scope as a restored-history boundary, and a command it had prepared before is refused by the server.

#### Scenario: Unconfirmed settings save across a restore

- **GIVEN** an Agent Settings save whose outcome is unknown, which only the operator's Try again sends again
- **WHEN** a restored-history boundary is detected
- **THEN** the save is never sent to the restored history, and the draft is kept until the operator discards it.

### Requirement: Targeted live reconciliation

Per `ready` or `changed` frame the browser SHALL mark relevant cached reads not current and refetch active or awaited ones, in order:

1. Effectful queries: left alone; each keeps its own screen's cadence.
2. `ready`, reset: all reconcilable reads, open briefs too.
3. Unclassified: marked; refetched only if read-only.
4. Covered `status`-only: transcript, Recent activity, unusable status readers. Uncovered: `sessions`.
5. Otherwise: the batch's reads for its topics, plus scope summaries.

#### Scenario: Frame names the wrong batch for its stream

- **GIVEN** a `ready` frame that bound stream B to batch B
- **WHEN** a `changed` frame for stream B names batch A
- **THEN** the client rejects it before advancing any cursor, stamping any read or publishing any progress, and handles it as any invalid frame: it retires the socket, clears cached proofs and buffered progress, enters update-required without reconnecting, blocks writes and keeps reading by fallback polling.

#### Scenario: Session change on an open batch

- **GIVEN** a page with one batch's Capture, Review and Processing reads, the header and the session list mounted
- **WHEN** a frame for that batch names only the `sessions` topic
- **THEN** the Processing, session list and header work reads are refetched, and the Capture, media, records and review reads are not.

#### Scenario: Status-only frame

- **GIVEN** the same page, with the session drawer's transcript open and every mounted reader of that batch's sessions healthy
- **WHEN** a frame for that batch names only `status`, with `status_covered: true`, a positive `progress_count` equal to the frames the browser published, and no frame for that stream rejected
- **THEN** only the drawer's transcript and the batch's Recent activity read, if mounted, are refetched.

#### Scenario: Mixed window with a status line

- **GIVEN** a page with one batch's reads mounted
- **WHEN** a window names `review` and `status`
- **THEN** the `status` part is judged as in a `status`-only frame (as `sessions` if progress isn't complete), alongside the `review` refetches.

#### Scenario: Count matches but a session was left out

- **GIVEN** two sessions in the batch that both wrote status in a window, and a server that could build a frame for only one
- **WHEN** the `changed` frame arrives with `progress_count: 1`, `status_covered: false`, and the browser published that one frame
- **THEN** the frame is handled as `sessions` for display, the omitted session's old line isn't shown as current, and no command cutoff moves.

#### Scenario: Status-only frame without usable progress

- **GIVEN** a browser that can't show that the window's progress is complete: a `progress_count` of zero or different from the frames it published, or progress for that stream discarded since its previous `changed` frame
- **WHEN** that window's `status`-only frame arrives
- **THEN** it is handled as a `sessions` frame for refetching and display freshness, so Capture's Processing status read, Processing and the session lists still update; because its kinds are all status, it doesn't move command cutoffs, so Pause all and Resume stay available.

#### Scenario: Stale display before the refetch

- **GIVEN** the header showing "No agents working", Capture showing a status line and Recent activity showing an agent note
- **WHEN** a relevant hint arrives, and before its re-read lands or after that read fails
- **THEN** each shows its value as updating or unavailable, not as current.

#### Scenario: Hint for another batch

- **GIVEN** a page showing batch A
- **WHEN** a non-status frame for batch B arrives
- **THEN** no batch-local read of A is refetched, and the batch list, agent session lists and every header work read, including the one ordered for A, are. If B's frame names `review`, the target-catalogue reads (catalogue candidates for A and for Settings, and existing-record lookups) are refetched too, because a run can create target records.

#### Scenario: Pause in another batch and Resume

- **GIVEN** the header on batch A, with Resume available for paused batch C
- **WHEN** a frame for batch B reports a pause or slot change
- **THEN** the header work read is marked not current at once, Resume for C waits, and both update when the refetch settles.

#### Scenario: Scope-only read

- **GIVEN** the provider status, model catalog, Intake connection and readiness reads are mounted
- **WHEN** a non-reset `changed` frame arrives
- **THEN** none of them is refetched.

#### Scenario: Effectful poll excluded

- **GIVEN** a Codex sign-in pending, whose status poll can change the signed-in account; a provider status read, which can start a Codex account check on a cache miss; or Intake contact recovery pending, whose connection query would send a forced check
- **WHEN** a `ready` frame, reset or reconnect arrives
- **THEN** reconciliation dispatches no command: the sign-in poll and provider status keep only their UI's cadence, and the connection is reread by GET only. An audited read-only lookup, such as Records' existing-record lookup, is still refetched.

#### Scenario: Unclassified read

- **GIVEN** a new query-key family that is not in the client's classification
- **WHEN** any `ready` or `changed` frame arrives
- **THEN** that read loses its command proof, and its freshness too unless its own stream cursor already covers the frame, and is refetched automatically only if its fetcher is registered as read-only; passing a family that is missing from the client's typed list to `serverQueryKey` doesn't compile, so this is the fallback for a key of the page's scope built without it.

#### Scenario: Revisionless command and an unrelated hint

- **GIVEN** batch A's Pause, which sends no revision, available after a settled read
- **WHEN** a non-status frame for batch B, or a `status`-only frame for batch A, arrives
- **THEN** Pause stays available, because neither frame is relevant to the read that gates it. If the `status`-only frame falls back to `sessions` for display, the Processing read is refetched, but Pause keeps its command-qualifying snapshot and stays available while that refresh is in flight; it becomes unavailable only if the shared read fails or pauses, until a read succeeds.

#### Scenario: Start fresh waits like a revisionless command

- **GIVEN** a verified Processing workspace offering Start fresh and an ordinary revision-checked command
- **WHEN** a relevant hint arrives
- **THEN** Start fresh waits for a read started after the hint settles, while the other command stays available during the refresh.

#### Scenario: Revisionless command and a relevant hint

- **GIVEN** the same Pause
- **WHEN** a `processing` frame for batch A arrives
- **THEN** Pause waits from that moment, before the debounced refetch runs, until a read started after the frame settles, and that read is made automatically. A read that started before the frame and completes during the debounce does not end the wait.

### Requirement: Unusable status readers recover

A `status`-only frame SHALL also refetch any enabled, mounted status reader that is failed or paused and whose response covers the frame's batch, whether batch-keyed or scope-wide, and SHALL mark it not current.

#### Scenario: Unusable reader during status-only frames

- **GIVEN** Capture's Processing status read, failed or paused offline, on a healthy channel
- **WHEN** only complete `status`-only frames for that batch follow
- **THEN** the failed read is refetched after the next one, and Capture's line returns once that read succeeds. The same holds for a failed global Agents list or header work read, which cover every batch.

### Requirement: Live display-only agent progress

Before a window's `changed` frame the server SHALL send one `progress` frame per session with new status lines in a subscribed stream, except as "Progress not delivered" allows. It names the batch, stream, session and covering sequence, and carries the session's newest status line with its outbox sequence and time. Content SHALL come from the named outbox rows, read in the heads' transaction. Other transcript entries are not pushed: their events are hints, and the history read supplies them.

#### Scenario: Agent status line

- **GIVEN** a subscribed client and a running session in an already tracked subscribed stream, with no `ready` due
- **WHEN** the session publishes one status line, delivered as progress, and no other event commits in that window
- **THEN** the client receives a `progress` frame with that line and its outbox sequence, then a `changed` frame naming only `status` with `progress_count` 1, the number of `progress` frames sent for that window.

#### Scenario: Many status lines in one window

- **GIVEN** a session in an already tracked subscribed stream, with no `ready` due, that publishes twelve status lines between two server reads
- **WHEN** the frames are sent
- **THEN** one `progress` frame carries its newest line, and the `changed` frame has `status_covered: true`.

#### Scenario: Progress not delivered

- **GIVEN** a window on an already tracked subscribed stream with no `ready` due where a status line the window announced can't be found, or a session's newest line is not sent, on an open socket
- **WHEN** the frames are sent
- **THEN** that content is left out, and the `changed` frame keeps its committed topics with `status_covered: false`. If a send fails at the transport instead, the server sends nothing more on that socket, and the client reconciles through its disconnect handling.

### Requirement: Pushed progress stays display-only

Published progress SHALL live in an overlay kept apart from retained reads. Its content MUST NOT enable, disable or verify any command, and MUST NOT be written into a retained read. Incomplete delivery widens display relevance only; command and cached-proof relevance follow committed topics and coverage boundaries. The overlay SHALL follow its read's display rules, yield to any read with the same or a newer status sequence, and show a line over a stale read only as updating.

#### Scenario: Status line without a summary read

- **GIVEN** a healthy, untruncated channel, with Processing, the session list and the header showing a running, still-eligible attempt from healthy reads
- **WHEN** the session publishes "Checking the datasheet pinout", the covering frame is `status`-only and the browser has its complete progress
- **THEN** all three show that line, the header with its time, after the covering `changed` frame, and the hint triggers no Processing, session list or header read (independent verification timers are unaffected).

#### Scenario: Older read lands after a pushed line

- **GIVEN** a pushed status line with outbox sequence 41 for the current, eligible attempt
- **WHEN** a fresh read whose latest status for that attempt has sequence 40 lands
- **THEN** the pushed line stays shown, and a read with sequence 41 or later replaces it. If the owning read is being read again, the line stays and shows as updating. If that read failed or paused, or its display leaves the session's line out, the line is hidden regardless of sequence.

#### Scenario: Owning read fails or the session ends

- **GIVEN** a pushed status line shown in Capture
- **WHEN** the Processing read fails or pauses offline, or the session stops running or is replaced
- **THEN** the pushed line is no longer shown, matching what the read alone would show.

#### Scenario: Status line then cancellation in one window

- **GIVEN** a window with a status line and the session's cancellation
- **WHEN** the frames arrive
- **THEN** the line is not shown as current while the post-hint read is pending. It stays hidden as current activity when that read shows the lot cancelled, gone from its session's group or kept only as the session's history, even if that session still reports `running`, or when that read fails. A lot that reads as superseded only because its input changed, while its session goes on, keeps showing the session's line.

#### Scenario: Failed refresh of a full page without progress

- **GIVEN** a session page holding exactly one full newest page and no older page
- **WHEN** a relevant frame arrives with no usable progress for the transcript, and the newest-page refresh fails
- **THEN** the page still offers Check older history, and the drawer links to the full page for it, with no entry ID or cursor needed.

#### Scenario: Transcript under a steady stream of status

- **GIVEN** a transcript receiving a complete status window every second, with each successful history read taking 1.2 s
- **WHEN** each response lands after the next window's hint
- **THEN** its entries show as it lands, and status lines alone mark the session's state neither as updating nor as unavailable. A failed read still says so.

#### Scenario: Progress never verifies a command

- **GIVEN** batch Pause waiting for a read started after a relevant hint
- **WHEN** only `progress` frames and `status`-only frames arrive
- **THEN** Pause still waits for that read.

#### Scenario: Oversized or invalid progress frame

- **GIVEN** a live client
- **WHEN** a `progress` frame has a status line over 120 characters, or a sequence not ahead of the client's cursor for its stream
- **THEN** the client treats it as an invalid frame and reports that an application update is required.

### Requirement: Pushed progress lifetime

The browser SHALL publish a `progress` frame only when a non-reset `changed` frame with the same batch, stream and exact sequence arrives for a known stream. Unmatched, reset-covered or excess buffered frames SHALL be discarded. A reset, a `ready` frame, a reconnect, a fall-back to polling or a scope change SHALL clear the overlay.

#### Scenario: Mismatched or orphaned progress

- **GIVEN** a buffered `progress` frame
- **WHEN** the next `changed` frame for its stream has a different sequence or batch, or is a reset
- **THEN** the progress is discarded and never shown.

#### Scenario: Interrupted pair

- **GIVEN** a received `progress` frame
- **WHEN** the socket closes, or an invalid frame arrives, before its covering `changed` frame
- **THEN** the progress is never shown.

#### Scenario: Channel lost

- **GIVEN** pushed lines are shown
- **WHEN** the socket closes and the client falls back to polling
- **THEN** the overlay is cleared, and each view's status line comes from its own read, marked as updating until a read made after the loss lands.
