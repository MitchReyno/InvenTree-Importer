# bi-082-release-held-stock-photos

Let an operator release a stock photo that the executor held because its lot was found changed, missing or unverifiable. Brief only; not started, and no proposal yet.

## Intended outcome

Under BI-042's D4, a `stock_attachment` waits for its stock line and link to pass any inspection. While the latest inspection is `missing_or_changed` or `unavailable`, `dependencyReady` (`intake-server/src/execution/effects/effects-state.service.ts`) holds the photo, and only a later inspection that matches releases it. A lot someone used keeps verifying as changed, so the photo is never sent and the line settles `settled_incomplete`. The stock item and its key are still right.

With this change, the operator confirms the stock item is the right one and releases the photo, which apply then sends once. Today the only remedy is attaching the photo by hand in InvenTree.

## Where this came from

BI-042 task 8 recommended capturing this rather than building it before external writes, and Mitch agreed on 2026-12-22: "Agree with both, add the backlog item and raise #632". See BI-042's [notes](../archive/2026-12-23-bi-042-write-to-real-inventree/notes.md) (open items) and [design](../archive/2026-12-23-bi-042-write-to-real-inventree/design.md) ("Risks and open decisions", "A stock photo held by a changed lot").

## Limits

- Only stock attachments held by an inspection. The executor's other guarantees stay: one committed intent per request, at most one send, and unknown outcomes stay unknown.
- The release is the operator's decision, made in the app, per photo.

## Open questions

- What the operator sees before releasing: the item's current read, its key, or both.
- Whether an `unavailable` hold, which clears once a later inspection matches, needs the release at all, or only `missing_or_changed` does.
- Whether apply re-reads the item before sending, and what stops the release if the item is gone or keyed by someone else.
