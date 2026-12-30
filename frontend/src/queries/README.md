# Verifying server reads

**Purpose** — Decide when a query result can enable an action or only populate the screen.

**Include** — Request ordering, verification, replacement reads, invalidation and snapshot lifetime.

**Exclude** — For [history changes](../lifecycle/README.md) and [workflow decisions](../../ARCHITECTURE.md) follow the owning guides.

## Fresh reads

`useFreshRead` binds freshness to this observer and query client. A cached result can paint the page immediately. Only the newest eligible network request started after mount can establish proof.
A manual cache write, failure, pause, removal or scope change loses proof. Even an equal receipt written through `setQueryData` requires another read. A failed or paused read leaves the unavailable indicator until a request started after the failure succeeds.

- Use `commandsReady` for revisioned changes. A background refresh alone need not block them.
- Pause, resume, instruction delivery and session sends without a revision require `settledAfterHint`. Wait for a read started after the last hint with no newer request in flight. Recheck through the corresponding Now function before sending.
- Record hints before reconciliation. Cancel through `cancelVerified` to prevent late verification while preserving the last adopted result. When awaiting a read, use `readReplacingCancels` to wait for the replacement. Cancellation alone proves neither failure nor success.
- Keep pending instruction delivery above Processing, which other tabs unmount. Request its own read even off-page and send once after the required fresh result. Preserve the saved instruction when delivery fails.

### Session snapshots

`snapshots.ts` keeps display-only snapshots of four reads in the tab's `sessionStorage`, through the projections in `snapshot-projections.ts`: Processing, the Review workspace, the batch (for the header and the tabs) and Records.
Each projection is still a valid contract DTO and is validated on write and on read; it leaves out Capture's settings, reference drafts and context, agent session IDs, attempt and message IDs (replaced by a fixed placeholder), proposals that relied on a session inbox message, and Changes' preparations and runs.
Nothing else is stored: no bootstrap or CSRF token, credentials, the Agents list, media, drafts or commands.

- **Writing:** after each verified read, at most once per resource per second. A projection over 1 MB is not stored; a full storage clears every snapshot and is reported only in the debug panel.
- **Reading:** a page reads its own snapshot once when it mounts, only for the scope bootstrap confirmed, and passes it to `useFreshRead` as `restored`. It is never put into the query cache, so it can't verify a command.
- **Lifetime:** entries expire after 12 hours or with another build (`build.ts`, from the Vite `define` of the commit and build time). `ServerStateProvider` deletes other scopes', expired and malformed entries when a scope starts, and drops that scope's waiting writes when it ends.
- **After a reload:** until Capture's fresh read lands, `Batch` shows the batch header and the open Processing, Review › Lots or Records tab from their snapshots inside `DisplayOnly`, an inert wrapper, with `displayOnly` set so every command and edit stays closed.
  The live workspace replaces it once Capture is read. On a return within the tab, Capture's cached read (never stored) shows any tab the same way, Capture, the Map and Changes included; with neither, the open tab's skeleton shows.
- **Operator review:** while the operator review isn't at the shown batch's revision, Review fences its commands quietly ("Updating…") with no banner. "Current operator review is unavailable or changed" shows once that read fails or pauses, or the page holds a newer batch back.
- **Failed batch reads:** `useFailedReadRetry`, used once by `Batch`, reads again every failed read of that batch on screen, because live updates only read again after a change. It waits 5 s, then up to 60 s, starts over once a read works, and asks nothing while the page is hidden or offline. It leaves alone a refusal that asking again can't change, a read already polled, and one with `liveReconcile` meta, which its owner refreshes.
- **Which batch shows:** [`batchStanding`](../capture/batch-standing.ts) alone decides when the page takes, shows or holds back a newer batch. Don't compare revisions elsewhere to say who changed it: reads and a save's reply land in any order. Send batch commands through `useTrackCommand`, so the page isn't replaced under one.

`ServerState.test.tsx` verifies scope isolation and late prior responses. App/manual component tests cover deduplication, periodic recovery, paused reads, accepted revisions, retained drafts, pinned preparation identity and lost acknowledgement.
