# Verifying server reads

**Purpose** — Decide when a query result can enable an action or only populate the screen.

**Include** — Request ordering, verification, replacement reads, invalidation and snapshot lifetime.

**Exclude** — For [history changes](../lifecycle/README.md) and [workflow decisions](../../ARCHITECTURE.md) follow the owning guides.

## Fresh reads

`useFreshRead` binds freshness to this observer and query client. A cached result can paint the page immediately. Only the newest eligible network request started after mount can establish proof.
A manual cache write, failure, pause, removal or scope change loses proof. Even an equal receipt written through `setQueryData` requires another read. A failed or paused read leaves the unavailable indicator until a request started after the failure succeeds.

- Use `commandsReady` for revisioned changes. A background refresh alone need not block them.
- Pause, resume, instruction delivery and session sends without a revision require `settledAfterHint`. Wait for a read started after the last hint relevant to that read's commands. A refresh no such hint asked for doesn't hold them. Recheck through the corresponding Now function before sending.
- Record hints before reconciliation. Cancel through `cancelVerified` to prevent late verification while preserving the last adopted result. When awaiting a read, use `readReplacingCancels` to wait for the replacement. Cancellation alone proves neither failure nor success.
- Keep pending instruction delivery above Processing remounts. Request its own read even off-page and send once after the required fresh result. Preserve the saved instruction when delivery fails.

## How a shown value stands

A display says how current its value is through [`standing.ts`](standing.ts). Commands don't use it: they have the gates above.

- A read's `standing` is `unavailable` once it failed, paused or ran out of time, `current` while its non-status fields are, and otherwise `updating`.
- A value from several reads has the worst of their standings. For reads of one batch use `batchStanding`. The newest Capture revision any of them names is the batch now, so a value shown from an older one is at best updating.
- Show the newest read's values. The page's own batch can be older, because a draft pins it.
- Show the standing once for a group of values from the same reads, with `StandingNote` beside the group's heading. It covers every state pill and count in the group, "Not started" and zero included, so they stay as last read.
- Where text says that something is absent, such as "Not searched yet" or "No work yet", leave it out or say the standing instead unless it is current.

## Which reads a hint affects

[`live-relevance.ts`](live-relevance.ts) classifies every query family. Add a new family there, or its key doesn't typecheck. Each frame gives a read two answers:

- **Command relevance** moves the cutoff commands wait on, and stops a read already out from verifying.
- **Display relevance** marks what is shown as updating. Status lines are display-only, so agent progress never holds a command.
  A frame whose lines were all pushed (`processing/live-progress.ts`) leaves the reads that show them alone, except one that failed or paused.

A `ready`, a reset, lost coverage or saved agent settings affect every read except those whose request has a server-side effect. A read whose stream cursor covers a hint is current for display, never for commands.
A shown read that no qualifying read replaces within 10 seconds becomes unavailable and retries every 15 seconds. Each awaited reload has its own 10-second limit.

### Session snapshots

`snapshots.ts` keeps display-only snapshots of four reads in the tab's `sessionStorage`, through the projections in `snapshot-projections.ts`: Processing, the Review workspace, the batch (for the header and the tabs) and Records.
Each projection is still a valid contract DTO and is validated on write and on read; it leaves out Capture's settings, reference drafts and context, agent session IDs, attempt and message IDs (replaced by a fixed placeholder), proposals that relied on a session inbox message, and Changes' preparations and runs.
Nothing else is stored: no bootstrap or CSRF token, credentials, the Agents list, media, drafts or commands.

- **Writing:** after each verified read, at most once per resource per second. A projection over 1 MB is not stored; a full storage clears every snapshot and is reported only in the debug panel.
- **Reading:** a page reads its own snapshot once when it mounts, only for the scope bootstrap confirmed, and passes it to `useFreshRead` as `restored`. It is never put into the query cache, so it can't verify a command.
- **Lifetime:** entries expire after 12 hours or with another build (`build.ts`, from the Vite `define` of the commit and build time). `ServerStateProvider` deletes other scopes', expired and malformed entries when a scope starts, and drops that scope's waiting writes when it ends.
- **After a reload:** until Capture's fresh read lands, `Batch` shows the batch header and the open Processing, Review › Lots or Records tab from their snapshots inside `DisplayOnly`, an inert wrapper, with `displayOnly` set so every command and edit stays closed.
  The live workspace replaces it once Capture is read. On a return within the tab, Capture's cached read (never stored) shows any tab the same way, Capture, the Map and Changes included; with neither, the open tab's skeleton shows.
- **Operator review:** while `Batch`'s operator review read for the batch's revision is under way, Review fences its commands quietly ("Updating…") with no banner. One shows once that read fails, pauses or settles at another revision. With a newer batch held back by a draft it asks for a save or discard.

`ServerState.test.tsx` verifies scope isolation and late prior responses. App/manual component tests cover deduplication, periodic recovery, paused reads, accepted revisions, retained drafts, pinned preparation identity and lost acknowledgement.
