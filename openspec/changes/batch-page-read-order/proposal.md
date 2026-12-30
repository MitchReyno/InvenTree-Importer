# Show the newest batch in whatever order its reads land

## Problem and intended outcome

The batch page reads a batch in several parts: Capture, the operator review and the manual workspace. Each carries the batch's revision, and they land in any order. The page treats a revision that differs from the one it holds as a change by someone else. Some differences are only a read still on its way, and one tab never catches up at all:

- [#1527](https://github.com/MitchReyno/InvenTree-Importer/issues/1527): with Processing open, the first lot Examine forms leaves the page on the batch it opened with. It shows 0 lots and "Current operator review is unavailable or changed" until a reload.
- [#1558](https://github.com/MitchReyno/InvenTree-Importer/issues/1558): Review says another client changed the capture, when the change is the operator's own save.
- [#1561](https://github.com/MitchReyno/InvenTree-Importer/issues/1561): Changes calls the round just approved unavailable, when the page is reloaded under the approval.
- [#1413](https://github.com/MitchReyno/InvenTree-Importer/issues/1413): Capture counts 0 lots for a photo of a split lot until the review is read.

After this change the page shows the newest batch it has read, keeps what the operator typed, and says a change is held back only when it is.

## Change identity and linked items

- Canonical change name: `batch-page-read-order`.
- Related: [#1307](https://github.com/MitchReyno/InvenTree-Importer/issues/1307) (a correction refused as out of date) stays separate. `Batch.tsx` is split by BI-081, so this change adds no restructuring there.

## Current behavior and evidence

Paths are under `frontend/src/`. Read at `3da994a48`. Each cause has a test that fails there.

- **Processing never follows.** `Batch.tsx` takes a newer Capture read only on Capture and Review. No unlucky order is needed for #1527: every read can land promptly.
- **The banners compare for difference, not for newer, and don't know a save is unanswered.** A live hint can bring the reads of a save before the save's own reply.
- **A read that recovers remounts the page**, whatever command is unanswered (`retrySavedValues`). The new page's list can be from before the approval.
- **Retired lots are removed before Capture gets the batch**, so `EvidenceGroupPanel` can't tell a photo of one from a photo of none.
- **A late reply can put an older batch over a newer one** in the query cache.
- **Capture isn't polled while live updates are down**, though the review and workspace are.

## Scope and non-goals

In scope: when the batch page takes a newer batch, what it says while it can't, and the forms and commands that relied on a remount for each revision.

Out of scope: what happens to a save the server refuses as out of date (#1307), the server, how Review and Changes offer a reload, and Capture's instructions ([#1676](https://github.com/MitchReyno/InvenTree-Importer/issues/1676)).

## Reuse and dependency assessment

No package fits: this is one rule over revisions the page already has. TanStack Query and the fresh-read registry stay as they are.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `live-updates`: adds when the batch page takes a newer batch, when it says one is held back, and when it reads a failed one again.
- `processing-workspace`: an answer no longer remounts Processing.

## Impact and dependencies

`frontend` only. No route, contract, stored data or migration.

One read is added: Capture is read again when another read shows a revision it hasn't, once for each such revision. With live updates connected, hints already bring it. It matters when they are down. A failed read is also tried again, with growing waits, until it works.

## Open decisions and assumptions

None.
