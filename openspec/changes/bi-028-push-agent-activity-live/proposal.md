# Change proposal

## Problem and intended outcome

While agents are working, the browser makes many more HTTP reads than the changes it sees warrant. Mitch noticed the polling and asked whether more app updates should reach the frontend over the WebSocket.

Today, the live channel at `/api/v1/live` already sends hints (individual `changed` frames, or a replacement `ready`) for tracked streams whose committed changes publish an event, and most agent work already publishes one; the gaps are listed below. The traffic comes from two client-side habits:

- every hint refetches every mounted read in the server scope;
- several agent and header reads keep polling even while the channel is healthy.

So a single status line from one agent refetches the open batch's capture, media, records and review reads. It also refetches the header work read and every session list. Meanwhile the session list, the Settings session totals, the header work read and the Processing status lines poll on their own timers anyway.

**Outcome sought:** while the live channel is healthy and covers every batch in scope:

1. Agent, session, pause and header changes reach the page as scoped hints. Processing status lines, the session list and Settings session totals stop polling. Header work, whose actor-wide processing lane includes a foreign-scope contribution that no subscribed stream carries (in-scope lane changes arrive as batch hints), drops from 30 s to one verification read every 45 s.
2. Each hint marks stale only the cached reads its batch and change type can affect, and moves only their command cutoffs, so unrelated hints never make a command wait. Of those, only reads on screen or awaited are fetched again at once.
3. An agent's newest status line, and a short tail of its new transcript entries, are pushed to the page directly. For healthy readers with complete progress, a status line then needs no Processing, list or header read, and new transcript entries show before the history read lands.

When the channel is down or truncated, polling falls back at today's retained intervals (2 s and 15 s).

Authoritative state (Capture, Review, Approval, Records, the full session history) still arrives only through HTTP reads. Pushed progress is display-only: it never gates or enables a command, never enters the HTTP read cache, and an HTTP read with the same or a newer status sequence replaces it.

## Change identity and linked items

- Change: `bi-028-push-agent-activity-live`. Subjects use `type(bi-028-push-agent-activity-live): …`.
- **BI-028** (legacy reference).
- Related: BI-021 (`bi-021-trust-live-confirmed-reads`) builds a per-query currency proof on "the newest hint relevant to that query". This change defines that relevance and uses it for command cutoffs. The design ("One relevance rule…") sets how whichever change lands second adopts the other's rule. Neither blocks the other.

## Current behavior and evidence

**Hints already cover most agent activity.** These agent writes append a batch-stream event in their own transaction:

| Write               | Event                                    | Evidence                                                 |
| ------------------- | ---------------------------------------- | -------------------------------------------------------- |
| Status lines        | `session_changed`                        | `intake-server/src/agents/tools/handlers.ts:2908–2925`   |
| Session state       | `session_changed`                        | `intake-server/src/agents/session/session-runner.ts:298` |
| Session state       | `processing_changed`                     | `intake-server/src/agents/session/sessions.ts:671`       |
| Pause and Pause all | `processing_changed`, per affected batch | `intake-server/src/agents/pause.ts:47`                   |
| Inbox items         | `session_inbox_changed`                  | `intake-server/src/agents/instructions.ts:81, 325`       |

Gaps:

- Agent settings saves (`intake-server/src/agents/settings.ts`) append no event; they are actor/target/context state with no batch stream.
- Slot release has no event of its own (`intake-server/src/agents/held-capacity.ts:170–200`). Its running-session recovery path can already publish an interruption event, but before the slot update.
- Header work shows the actor-wide processing lane, to which a foreign target/context contributes a busy flag (`intake-server/src/processing/read.ts:532–546`). The session list and Settings totals count only scoped sessions (`intake-server/src/agents/session/sessions.ts:104–113`).
- Outbox writes such as proposals emit events that don't name their outbox row (outbox write at `handlers.ts:2730–2733`, event at `:2988`).

**Every hint invalidates the whole scope.** `frontend/src/components/operations/LiveUpdates.tsx:86–98` cancels and invalidates `serverQueryKey(scope)` on every `changed` or `ready` frame. It ignores the frame's `batch_id`, though the frame already carries one (`contracts/src/live.ts`).

**Reads that poll while the channel is live:**

| Read                             | Interval while live           | Evidence                                                 |
| -------------------------------- | ----------------------------- | -------------------------------------------------------- |
| Processing status lines          | 15 s, also in background tabs | `frontend/src/processing/session-status.ts:42–44`        |
| Agent session list               | 10 s                          | `frontend/src/components/agents/AgentSessions.tsx:163`   |
| Settings › Agents session totals | 10 s                          | `frontend/src/components/settings/AgentsSection.tsx:118` |
| Header work                      | 30 s                          | `frontend/src/header/useHeaderObservations.ts:101`       |

The session list's comment gives the reason it polls: global history can include batches beyond the bounded subscription. The server caps a subscription at 100 streams and says so with `truncated` in the `ready` frame (`intake-server/src/live/projection.ts`).

Header work observations expire after 60 s, and Resume re-checks that at dispatch (`frontend/src/header/observations.ts:5`, `frontend/src/components/masthead/ResumeBatch.tsx:48–56`).

**One global command cutoff.** Commands without a revision wait for a read started after the newest hint of any kind (`frontend/src/queries/fresh-reads.ts:138–150, 219`).

The header's Intake contact check (`header-connection`: 30 s normally, 4 s during recovery or failure, `frontend/src/header/useHeaderObservations.ts:71–84`) observes reachability, not stored state. Hints can't replace it, and it is excluded from the savings counted here.

**Server sampling.** `intake-server/src/live/routes.ts` re-reads stream heads about once a second per socket. A frame can therefore cover several events. The server already reads the replay window of `ui_event` rows between the client cursor and the head to detect gaps, so the event kinds in that window are available at no extra query.

## Scope and non-goals

In scope:

- **Topics on hints.** Each `changed` frame names the coarse topics its events touch (`capture`, `media`, `processing`, `review`, `sessions`, `status`), mapped from typed event kinds on the server. A reset, an unlistable window or an unknown kind reports every topic. The protocol first moves to `bench-intake-live/2` with the full frame union, including `progress`, and then to `bench-intake-live/3` when `batch_id` is dropped from `LiveSubscribe` so one socket stays open across navigation. A `/1` or `/2` tab is closed with 1002, shows "Application update required" and stops reconnecting.
- **Targeted reconciliation with matching command cutoffs.** One classification per frame marks every relevant cached read not current at once, with display freshness and command readiness tracked separately (status-only windows never move command cutoffs; a failed shared read still disables its commands), and refetches only the relevant reads that are on screen or awaited. Only the frequent topics are narrowed: for healthy readers, a `status`-only frame whose covered progress (`status_covered`, a positive `progress_count` equal to the frames published, and no rejection) refetches only its batch's mounted transcript and Recent activity reads, plus any failed or paused status reader covering the batch and any loaded older history page a late status row may fall in. Only unusable progress falls back to `sessions`. A `sessions` frame skips that batch's capture, media, records and review reads. Other topics refetch all of the batch's reads as today. Scope summaries are refetched for any non-status frame; scope-only reads (connection, model catalog, readiness) are only on `ready` and reset, and effectful queries (provider status checks, Codex sign-in, the forced connection check) never are. Agent settings, whose limit the slot meters show, is a scope summary with a 45 s verification read while a slot meter or Start fresh choice is visible, since a save emits no event; a new settings revision refetches the reads that carry Start fresh eligibility. `ready`, reset, reconnect and foreground refetch every reconcilable read, and an unclassified family loses freshness on every frame and is refetched only if its fetcher is registered read-only.
- **Less agent polling while live.** Processing status lines, the session list and Settings session totals use the retained interval (paused while live) and stop polling in background tabs. In-scope slot release gains a hint. Header work attempts a 45 s verification read while live. When those reads succeed, it stays inside its 60 s freshness limit on a quiet channel and picks up the foreign-scope lane; when they fail, it expires as today.
- **Display-only agent progress frames.** A new `progress` frame carries a session's newest status line (at most 120 characters, with its time) and the `id`, `at` and 300-character `summary` of up to eight new agent transcript entries. The server reads them from the committed outbox in the same repeatable-read transaction as the heads.
  - Every history-visible outbox write's event names its outbox row, so the server knows exactly which rows are new.
  - The client publishes a `progress` frame only once its covering `changed` frame arrives. It keeps the frame in an overlay keyed by session, which the status displays (Capture, Processing, session lists, header) and the transcript tail read from.
  - Ordering uses the outbox sequence, which `latest_status` gains in HTTP reads; HTTP wins a tie. The overlay follows the read's display rules (hidden on a failed read or ended session).
  - For healthy readers, a complete `status`-only window refetches only the batch's mounted transcript and Recent activity reads, since both show status lines, plus any failed or paused status reader that covers the batch, and any loaded older history page that a late status row (by `min_sort`) may fall in.
  - A browser that can't use a window's progress (PR-B3 to PR-B5, or a discarded frame; PR-B1 and PR-B2 still reconcile every read) treats `status` as `sessions` for refetching and freshness, in every window, including mixed ones.
  - Screens that show these reads label or hide stale data from the moment a relevant hint arrives until the post-hint read lands.
  - The overlay is cleared on reset, reconnect, scope change or fallback to polling.
- **Chat attempt fence.** Every operator chat send names the attempt it was written against, and that attempt joins its receipt identity. The inbox replays a committed receipt, then refuses a new insert for an attempt that is no longer current, cancelled, superseded, cancelling or archived. Retries keep their original attempt, and recovering an unconfirmed send stays possible after the recipient is gone. Before its 1002 latch, a tab loaded before PR-B1 can only replay an existing receipt, and a new send from it gets update-required. Its unsaved work and unconfirmed sends stay on screen to copy or discard before reloading.
- **Restored-history boundary.** The database gains a `history_id` that a restore replaces. It is reported in bootstrap, `ready` and every HTTP response. A changed id fences earlier reads, queued writes and waiters, and keeps drafts for comparison. Commands naming an old id, or none, are refused, except that a legacy chat retry without an id may still replay an existing receipt. PR-A only decodes the field. PR-A tabs make no Intake API writes after PR-B1's protocol bump (direct runner requests stay possible until their latch trips, as documented) and keep unsaved work on screen until reload, and drafts are stamped with the id they were created under.
- **Hint coverage audit.** Tests assert that every in-scope write behind these reads appends a batch-stream event, last in the same transaction: session state, slot release, history-visible outbox items (photo releases are exempt), pause and inbox. A table-level audit compares what `sessions`-topic writers change with what the skipped reads use; any overlap moves that kind to `processing`.

Non-goals:

- Pushing any authoritative or command-gating state: proposals, questions, answers, session state, capture, review or records. Only status lines and transcript summaries are pushed.
- Pushing full transcript entries (details and links). They need capture-snapshot resolution, so they stay with the history read.
- Replacing the one-second server sampling with PostgreSQL `LISTEN/NOTIFY`. It lowers hint latency, not browser traffic, and is independent of this change.
- A live stream for actor/target state such as agent settings. A save emits no event; settings-derived state (slot limits, Start fresh eligibility) uses a bounded verification read instead.
- The header's Intake contact check, provider sign-in polling and model catalog refreshes.
- BI-021's currency proof (cached reads enabling commands on return visits). This change only makes the existing post-hint cutoff relevance-scoped.
- Removing the 45 s header read. That needs an actor-scope stream; it can be revisited after measurement.

## Reuse and dependency assessment

| Option and relevant version                                                                                      | Goal fit and strengths                                                                                                                                                                                                 | Limitations, risks and total adoption cost                                                                                                                     | Primary evidence and date checked                                                                                                                                                                                                   | Unknowns / proof of fit                                                                                              |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Extend the existing hint channel** (`@fastify/websocket` 11.3.6, `ws` 8.22.1, `@tanstack/react-query` 5.105.1) | Keeps the reviewed hint-only, commit-ordered model and its gap/reset handling. TanStack Query's `invalidateQueries`/`cancelQueries` accept a `predicate`, which is all targeted invalidation needs. No new dependency. | Needs a server-side kind→topic table and a client-side family table, both kept exhaustive by tests. Protocol bump.                                             | Repository manifests and `frontend/src/components/operations/LiveUpdates.tsx`, `intake-server/src/live/*`, checked 2026-12-01; TanStack Query v5 [query filters](https://tanstack.com/query/v5/docs/framework/react/guides/filters) | The coverage audit; the foreign-scope lane stays on a 45 s header read.                                              |
| Push domain state into the HTTP cache over the socket (`setQueryData` from frames)                               | Fewest reads overall.                                                                                                                                                                                                  | Splits authorization, revision fencing and snapshot consistency between HTTP and WS. Conflicts with BI-020/BI-021's rule that only HTTP reads verify commands. | `openspec/specs/live-updates/spec.md` "Live commit-ordered cursor hints", "Live projection only"                                                                                                                                    | Rejected. The chosen design pushes only display-only progress into a separate overlay, which keeps that rule intact. |
| Adopt a sync engine (for example ElectricSQL, Replicache or Zero)                                                | Pushes Postgres changes to the client generically.                                                                                                                                                                     | Replaces the cache, the authorization model and the command freshness rules wholesale. A new runtime service and lock-in, far beyond the problem.              | Not investigated past the scope comparison: the problem is over-broad invalidation, not a missing transport.                                                                                                                        | —                                                                                                                    |
| Server-Sent Events instead of WebSocket                                                                          | Simpler one-way transport.                                                                                                                                                                                             | No traffic gain: the WebSocket already exists and is one-way in practice. Migration cost only.                                                                 | `intake-server/src/live/routes.ts`                                                                                                                                                                                                  | —                                                                                                                    |

**Recommendation:** extend the existing channel. Most of the traffic comes from what the client does with hints, not from the transport. The one frequent change worth pushing is display-only progress. Carrying it in its own frame type, kept out of the read cache, adds that push without weakening any reviewed guarantee for authoritative state.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `live-updates`:
  - "Live authorized channel" moves to `bench-intake-live/2` (PR-B1) and `bench-intake-live/3` (dropping `LiveSubscribe.batch_id`).
  - "Live scope and stream limit" removes `LiveSubscribe.batch_id` prioritization and `live_batch_unavailable`.
  - "Live commit-ordered cursor hints" gains topics.
  - "Live reset on gaps": a cursor ahead of the head gets a replacement `ready` (a restored-history boundary) instead of a reset hint.
  - "Live connection bounds": each projection pass gets a deadline; an overdue pass stops its database work, releases its connection and closes the socket.
  - "Live events committed with domain changes" lists the agent writes that must append a stream event, including slot release and outbox references.
  - "Live client reconciliation and polling fallback" sets the agent and occupancy read intervals.
  - New requirements: "Writes without a history identity are refused" (an ID-less write is refused once identities exist, except matching legacy chat replay), "Stream removal sends a replacement ready" (a tracked stream leaving the subscription produces one replacement `ready`), "Targeted live reconciliation" (which reads a hint refetches and whose cutoff it moves), "Unusable status readers recover", "Restored history boundary", "Live display-only agent progress" (the frame), "Pushed progress stays display-only" (the overlay) and "Pushed progress lifetime".
- `processing-agent-sessions`: "Queued inbox in every session state" requires operator chat to name its attempt. After the authorization and identity checks, a committed receipt is replayed. A new insert is refused when the attempt is no longer current, the attempt is cancelled or superseded, its session is cancelling, or its batch is archived. A receipt-only mode recovers a send without ever inserting. Finished sessions stay sendable; answers and server notices are unchanged.
- `capture-media`: new requirement "Delete confirms a current removal impact". A delete carries the impact it was confirmed against, and the server refuses it if that impact has changed.
- `processing-lot-forming`: new requirement "Accepting a suggestion names its source". Applying an estimated quantity or suggested tags names its proposal, attempt and originating subject (a lot or a Part). It is refused if the proposal no longer counts for its subject (stale, or replaced by a newer one of its kind, whichever attempt published it; the rule is `show-outputs-that-still-count`'s), or the edit targets the wrong subject.
- `header-workflow-status`: "Active-agent occupancy and scoped freshness" sets the work read's live refresh and its 45 s verification read.

## Impact and dependencies

- **Contracts:** `contracts/src/live.ts` (topics, `progress`, `bench-intake-live/2`, then `bench-intake-live/3` without `LiveSubscribe.batch_id`), and `seq` on `latest_status` in the agents, header and processing DTOs; `paused` on the agent session list's summary batch entries; the agent settings revision used for Start fresh eligibility on session list and Processing responses; and the inbox chat request DTO's attempt and receipt-only mode; all new response fields are added as optional decoders in PR-A first, while the inbox request fields (attempt, receipt-only mode) arrive in PR-B4.
- **Intake server:** the inbox attempt fence and nullable `source_record_id` and `source_capture_revision` columns on `agent_session_inbox` (server-only receipt metadata; `expected_attempt_id` came earlier, in `0094`); a `history_id` table written by migration and replaced by restore; typed kinds and topics, the projection and route, outbox references on events, a slot-release hint, and a context-free history summarizer.
- **Frontend:** `LiveUpdates.tsx`, relevance-scoped cutoffs in `queries/fresh-reads.ts`, a family classification, the four polling call sites, the progress overlay and its renderers.
- **Overlap:** `bi-020-polish-ui-styling-and-loading` adds `live-updates` requirements but modifies none of the ones changed here. `bi-021-trust-live-confirmed-reads` builds on the same hint relevance and changes `ready` frames. The design sets the adoption order, and the second to land runs both features' freshness tests together. Run `pnpm openspec:overlap --change bi-028-push-agent-activity-live` before sync.
- **Prerequisites:** none.

## Open decisions and assumptions

- **Decision (Mitch, 2026-12-01):** all three points are in scope, including the progress push.
- **Decision (after review, 2026-12-01):** header work keeps a 45 s verification read while live, rather than relying on hints alone. Recorded so it can be revisited.
- **Assumption:** the transcript tail is pushed for each subscribed stream window (up to eight entries per window; the browser drops entries for unmounted transcripts), which bounds the work. Status lines are pushed for every subscribed stream.
- **Assumption:** a non-status hint for a batch the page isn't showing still refetches scope-wide summary reads (lists, header). That is the intended trade-off: summaries stay current without polling.
