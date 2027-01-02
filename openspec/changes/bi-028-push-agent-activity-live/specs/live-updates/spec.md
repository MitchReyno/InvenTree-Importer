## MODIFIED Requirements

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
- **THEN** it sends a replacement `ready` with the new cursor set, each cursor naming its batch, rather than a lower `changed`. The client treats it as a scope-wide restored-history boundary: it clears pushed progress and status floors, stops counting earlier reads as proof for commands, adopts the restored snapshot in clean workspaces even at an equal or lower revision, keeps drafts visible so the operator can copy them before explicitly discarding and loading the restored state (old drafts cannot be resubmitted in place), and reconciles every reconcilable read in scope.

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
- session status lines and other history-visible outbox items, each with an event naming its outbox session and sequence, appended last in the transaction (outbox items that history excludes, such as photo releases, are exempt);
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

## ADDED Requirements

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

1. Effectful queries: marked, not refetched.
2. `ready`, reset: all reconcilable reads, open briefs too.
3. Unclassified: marked; refetched only if read-only.
4. Covered `status`-only: transcript, Recent activity, unusable status readers, older pages within `min_sort`. Uncovered: `sessions`.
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
- **THEN** only the drawer's transcript and the batch's Recent activity read, if mounted, are refetched, with no loaded older page within the frame's `min_sort` reach.

#### Scenario: Complete status frame with a late row below the newest page

- **GIVEN** a session page with an older history page loaded and a Load older request in flight
- **WHEN** a complete `status`-only frame arrives whose `min_sort` falls below the newest page's boundary, because a status row committed late
- **THEN** the older entries show as updating and are reread with every page above them, in one read; an in-flight Load older read still lands, and its entries show as updating until that reread.

#### Scenario: Mixed window with a late status row

- **GIVEN** a session page with an older history page loaded
- **WHEN** a window names `review` and `status`, and its status row committed below the newest page's boundary
- **THEN** the `status` part is judged as in a `status`-only frame (by `min_sort` if progress is complete, otherwise as `sessions`), so the older entries show as updating and are reread, alongside the `review` refetches.

#### Scenario: Count matches but a session was left out

- **GIVEN** two sessions in the batch that both wrote status in a window, and a server that could build a frame for only one
- **WHEN** the `changed` frame arrives with `progress_count: 1`, `status_covered: false`, and the browser published that one frame
- **THEN** the frame is handled as `sessions` for display, the omitted session's old line isn't shown as current, and no command cutoff moves.

#### Scenario: Status-only frame without usable progress

- **GIVEN** a browser that can't show that the window's progress is complete: a PR-B3 to PR-B5 tab (PR-B1 and PR-B2 tabs still reconcile every read), a `progress_count` of zero or different from the frames it published, or progress for that stream discarded since its previous `changed` frame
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
- **THEN** that read loses its freshness and command proof, and is refetched automatically only if its fetcher is registered as read-only; passing a family that is missing from the client's typed list to `serverQueryKey` doesn't compile, so this is the fallback for a key of the page's scope built without it.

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

Before a window's `changed` frame the server SHALL send one `progress` frame per session with new status lines or new transcript entries in a subscribed stream, except as "Progress not delivered" allows. It carries only IDs, the covering sequence, the newest status line (sequence, time), the lowest status sort position when status rows are covered, and up to eight entry summaries. Content SHALL come from the named outbox rows, read in the heads' transaction.

#### Scenario: Agent status line

- **GIVEN** a subscribed client and a running session in an already tracked subscribed stream, with no `ready` due
- **WHEN** the session publishes one status line, delivered as progress, and no other event commits in that window
- **THEN** the client receives a `progress` frame with that line and its outbox sequence, then a `changed` frame naming only `status` with `progress_count` 1, the number of `progress` frames sent for that window.

#### Scenario: Transcript entries beyond the bound

- **GIVEN** agents in an already tracked subscribed stream, with no `ready` due, that record twelve non-status transcript entries between two server reads
- **WHEN** the frames are sent
- **THEN** the `progress` frames carry the newest eight summaries in total, and the window's committed non-status kinds already make the browser reread the transcript in full. A window of twelve status rows alone keeps `status_covered: true` when each session's newest line and full sort coverage are delivered, even though its status summaries are capped.

#### Scenario: Progress not delivered

- **GIVEN** a window on an already tracked subscribed stream with no `ready` due whose summaries cannot be produced, or where a session's newest status line (or the sort coverage of its other status rows) is not sent, on an open socket
- **WHEN** the frames are sent
- **THEN** that content is left out, and the `changed` frame keeps its committed topics with `status_covered: false`. If a send fails at the transport instead, the server sends nothing more on that socket, and the client reconciles through its disconnect handling.

### Requirement: Pushed progress stays display-only

Published progress SHALL live in an overlay kept apart from retained reads. Its content MUST NOT enable, disable or verify any command, and MUST NOT be written into a retained read. Incomplete delivery widens display relevance only; command and cached-proof relevance follow committed topics and coverage boundaries. The overlay SHALL follow its read's display rules, yield to any read with the same or a newer status sequence, and show a line over a stale read only as updating.

#### Scenario: Status line without a summary read

- **GIVEN** a healthy, untruncated channel, with Processing, the session list and the header showing a running, still-eligible attempt from healthy reads
- **WHEN** the session publishes "Checking the datasheet pinout", the covering frame is `status`-only and the browser has its complete progress
- **THEN** all three show that line and its time after the covering `changed` frame, and the hint triggers no Processing, session list or header read (independent verification timers are unaffected).

#### Scenario: Transcript tail on the session page

- **GIVEN** the session page for a job in an already tracked subscribed stream, showing its newest history page
- **WHEN** the agent records a proposal that falls within the newest page's range and its summary is delivered in a `progress` frame before the covering `changed` frame (with no replacement `ready` due)
- **THEN** its summary appears at the end of the transcript as a pending entry, and is replaced by the full entry with its links and details when the history read lands.

#### Scenario: Transcript tail when a replacement ready takes precedence

- **GIVEN** the session page for a job in a subscribed stream, showing its newest history page
- **WHEN** the agent records a proposal within the newest page's range in the same projection pass as a stream-set change, so a replacement `ready` is sent instead of its `progress` and `changed` frames
- **THEN** no pending entry appears for it, and the retained history read that the replacement `ready` triggers supplies the full entry.

#### Scenario: Older read lands after a pushed line

- **GIVEN** a pushed status line with outbox sequence 41 for the current, eligible attempt
- **WHEN** a fresh read whose latest status for that attempt has sequence 40 lands
- **THEN** the pushed line stays shown, and a read with sequence 41 or later replaces it. If the owning read is being read again, the line stays and shows as updating. If that read failed or paused, or its display leaves the session's line out, the line is hidden regardless of sequence.

#### Scenario: Owning read fails or the session ends

- **GIVEN** a pushed status line shown in Capture
- **WHEN** the Processing read fails or pauses offline, or the session stops running or is replaced
- **THEN** the pushed line is no longer shown, matching what the read alone would show.

#### Scenario: Transcript closed during a burst

- **GIVEN** no transcript of a session is mounted
- **WHEN** entries for it arrive and the transcript is opened later
- **THEN** no pushed entries from before it opened are shown; the history read supplies them.

#### Scenario: Status line then cancellation in one window

- **GIVEN** a window with a status line and the session's cancellation
- **WHEN** the frames arrive
- **THEN** the line is not shown as current while the post-hint read is pending. It stays hidden as current activity when that read shows the lot cancelled, gone from its session's group or kept only as the session's history, even if that session still reports `running`, or when that read fails. A lot that reads as superseded only because its input changed, while its session goes on, keeps showing the session's line.

#### Scenario: Late row with no pushed summary

- **GIVEN** a session page holding exactly one full newest page and no older page, and a complete `status` frame whose `min_sort` falls below that page's boundary but whose summaries omit the late row
- **WHEN** the newest-page read first fails, then succeeds
- **THEN** a range recovery marker offers Load older on the full page, or the drawer link, for the range below the boundary, with no pending entry needed; on success, a newly returned `before` is adopted when no older range is held, and the late row is reachable.

#### Scenario: Failed refresh of a full page without progress

- **GIVEN** a session page holding exactly one full newest page and no older page
- **WHEN** a relevant frame arrives with no usable progress for the transcript (for example a late reply whose summary was omitted), and the newest-page refresh fails
- **THEN** the page still offers Check older history, and the drawer links to the full page for it, with no entry ID or cursor needed.

#### Scenario: Snapshot trails a steady stream of status

- **GIVEN** a transcript receiving a complete status window every second, with each successful history read taking its snapshot early and returning 1.2 s later
- **WHEN** each response's stream cursor trails the newest hint
- **THEN** the transcript shows as confirmed through its last check, with newer activity marked pending, distinct from a failed refresh; it isn't labelled fully current and verifies no command.

#### Scenario: Snapshot between two commits of one window

- **GIVEN** a window covering commits `n` and `n + 1`, whose summaries are pending, and a newest-page GET whose snapshot was taken between them
- **WHEN** that GET returns after the frame, with cursor `n`
- **THEN** the full entry from `n` replaces its pending summary by ID and is shown once, with the snapshot's label; the summary from `n + 1` stays pending, and no coverage fence is bypassed.

#### Scenario: Pending transcript entries settle

- **GIVEN** pending transcript entries from a frame
- **WHEN** the owning transcript's first newest-page read that started after that frame, or whose same-history stream cursor covers it, succeeds or fails
- **THEN** on success, the pending entries the page's range covers are removed, whether or not that page includes them; on failure, no range is confirmed. An entry sorting below the page's returned boundary isn't confirmed by it: it stays as a non-current entry, with a bounded Load older on the full page or a link to the full page from the drawer. Its pushed text expires after 60 seconds, but a history-scoped recovery marker keeps that action available until a qualifying older-page response replaces the entry by ID. A reread of an older page never clears an entry it doesn't contain.

#### Scenario: Progress never verifies a command

- **GIVEN** batch Pause waiting for a read started after a relevant hint
- **WHEN** only `progress` frames and `status`-only frames arrive
- **THEN** Pause still waits for that read.

#### Scenario: Oversized or invalid progress frame

- **GIVEN** a live client
- **WHEN** a `progress` frame has a status line over 120 characters, more than eight entries, or a sequence not ahead of the client's cursor for its stream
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
- **THEN** the overlay is cleared, and each view's status line comes from its own polled read again once that read reaches the newest sequence the overlay showed. Until then, that view shows its older line as updating, not as current.
