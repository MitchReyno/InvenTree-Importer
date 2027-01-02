# Frontend architecture

**Purpose** — Trace an operator action from a React control to confirmed server state.

**Include** — Read freshness, command authority, unsaved work and ownership across Capture, Processing, Review and Changes.

**Exclude** — Use [component guidelines](CODE_GUIDELINES.md) for UI conventions and [server architecture](../intake-server/ARCHITECTURE.md) for durable effects.

## Current application

The built app and intake API share an origin. The [local launcher](../docs/development.md) proxies HTTP and WebSocket traffic. Use the validated generated client. The browser never chooses a target, holds an inventory writer credential or launches a provider.

Follow the [API access contract](../openspec/specs/frontend-api-access/spec.md). [`sendToIntake`](src/lifecycle/write-gate.ts) owns the only fetch. It refuses targets outside the page origin’s `/api/v1` before sending and never follows redirects.
[LiveUpdates](src/components/operations/LiveUpdates.tsx) alone opens the live socket under the same origin and path constraint. Never bypass these owners with XMLHttpRequest, sendBeacon or EventSource. The [request policy test](src/lifecycle/request-targets.policy.test.ts) checks the source.

Bootstrap establishes scope and supplies the ephemeral CSRF token. Treat a missing feature client as unavailable. Distinguish API availability, stream coverage, inventory reachability and provider readiness. Success in one says nothing about the others.

In sign-in mode, [`page-access.ts`](src/access/page-access.ts) alone decides whether the page shows its workspace, pauses it or covers it, from bootstrap answers and sign-outs heard from other tabs. Only an allowed answer to a request sent after the last sign-out brings it back.
While access is lost the write gate refuses writes and holds reads until it returns, so content stays as last seen. A covered workspace stays mounted for its unsaved edits but nothing of it is drawn. No command is sent again by itself.
Clearing it drops the edits, stored reads and every client bound to it.

Before changing layout read the [design system](../openspec/specs/ui-design-system/spec.md) and [frontend guide](README.md).
Preserve the approved palette, keyboard and touch alternatives, safety notices and draft guards at narrow widths.

## Batch navigation and attention

Batch and subject identifiers belong in the URL. Resolve them against the scoped read. An inbox count, cached thumbnail, header observation or attention badge can guide navigation but cannot authorise a command. Preserve drafts when changing tabs or refreshing observations.
See [connection freshness](../openspec/specs/header-connection-status/spec.md) and [work observations](../openspec/specs/header-workflow-status/spec.md) before changing expiry, retry or partial displays.

## Retained read coordination

Pinned TanStack Query coordinates bootstrap, batch reads, manual workspace and activity. The generated AJV-validated client façades remain the transport boundary.
`queries/client.ts` explicitly disables retries and focus/reconnect refetch; manual/activity observers poll every two seconds.
Loopback reads attempt even when browser connectivity reports offline. Existing client deadlines still bound requests; cache cancellation does not claim physical cancellation of non-abortable ports.

`components/query/ServerStateProvider.tsx` owns an in-memory cache. [`useBootstrapLifecycle`](src/lifecycle/useBootstrapLifecycle.ts) reads bootstrap outside the private cache. App keys that cache's lifetime by origin, actor, target and target-context IDs.
Scope replacement cancels and clears the previous private cache and drops that scope's waiting snapshot writes; the next scope deletes its stored snapshots (below).
`useServerScope()` and `serverQueryKey(scope, ...resourceIds)` provide the shared seam for additional readers.

Cache data is an observation, never edit or command authority. Capture retains its accepted loaded snapshot until a confirmed save or explicit reload.
React Hook Form drafts, dirty navigation, pinned preparation identity, review selection, last preview and payload-bound delivery intents remain outside the cache.
Repeated reads cannot reset them. A cached manual preview stays disabled until the mounted observer verifies a read; failed or paused reads retain history while disabling freshness-sensitive commands.
Confirmed commands and subsequent failed status reads have separate outcomes.

Use [fresh reads](src/queries/README.md) before changing a query, command gate or receipt writer. Revisioned commands require `commandsReady`. Unrevisioned sends based on Processing require `settledAfterHint`. Recheck immediately before dispatch. Restored snapshots are display only.
Never overwrite an accepted draft on refetch. After a conflict retain input until explicit reload or discard. Keep owners mounted when a background read fails.

## Live server updates

A socket frame invalidates the reads [it affects](src/queries/README.md#which-reads-a-hint-affects). Only a verified HTTP response can restore freshness. Agents' status lines are the one thing a frame carries to show. [`live-progress.ts`](src/processing/live-progress.ts) keeps them apart from every read, puts one over a read's older line, and lets no command use it. Show a session's line through `withPushedLine` or `usePushedSnapshot`. Retire coverage on disconnect or silence, poll while disconnected and reconcile on ready. A protocol mismatch blocks writes. No frame marks an answer that changes only with time, so its read sets its own `refetchInterval`, as [`answer-due.ts`](src/changes/answer-due.ts) does.
A history boundary stops requests and late results. Preserve unsaved work for comparison and explicit discard. Never send it into restored history. Read [handoff rules](src/lifecycle/README.md) before changing bootstrap, transport, navigation or resend handling.

## Capture grouped workspace

Keep the loaded revision with the form. An edit can change several settings atomically. Preserve the difference between inherited, cleared, unknown and explicitly chosen values.
Saving context cannot create inventory. Uploading an original and assigning it to a group require separate acknowledgements.
A pinned evidence reference includes its source, version and page. Keep a missing selection unavailable until explicitly replaced. See [grouped evidence](../openspec/specs/capture-grouped-evidence/spec.md) and [capture settings](../openspec/specs/capture-batch-settings/spec.md).

[Application availability](src/capture/useApplicationAvailable.ts) requires an online browser and a fresh scoped connection or batch read since recovery. Neither read may be failing. Synchronously guard dirty edits across navigation, archive and unload. A clean panel may adopt newer values without sending. Never reset a dirty one.

The settings form keeps the saved value each setting was taken from beside the one it shows. Each save names both, and the server refuses it when that value has changed since.
Every change to either goes through [`settings-merge.ts`](src/capture/settings-merge.ts). Never move a base to a newer value while the operator's own edit stays, unless they chose **Keep my edits** over that value. That choice ends when they change the draft again.

[SaveQueue](src/capture/save-queue.ts) serialises batch settings, instructions and logo uploads per batch. Freeze payload, revision and key for each send. Each names what it replaces, so a retry repeats that too. Keep newer drafts while waiting. Do not dispatch during IME composition or after disposal.
Acknowledge before advancing the revision. On conflict require explicit reconciliation. The batch page holds its batch while settings are unsaved, so the panel reads the newer one itself.
**Keep my edits** takes a supplier, location or purchase order whole. [`keep-question.ts`](src/capture/keep-question.ts) names each detail that replaces, and a press that finds any other asks again.
A logo replaces nothing, so it goes during a conflict too. It is checked against the media revision, which its first send reads, and leaves the batch's as it is. After that read it is sent only if access held and the form is still there. Refused for other media, it sends itself again, three times at most.
**Keep my edits** waits while a logo is on its way, because the logo would change the draft it allows. Anything that holds a logo back must let the operator drop it.
Retry an uncertain send only with its original identity. Reconnect and read current state before releasing writes or retries.

[CaptureWorkspace](src/components/capture/CaptureWorkspace.tsx) prevents settings, evidence media and evidence note commands from overlapping while unacknowledged. After evidence changes, only the newest refresh may release settings when it adopts the new revision.
A failed read leaves settings paused and offers explicit refresh. Discarding unsent drafts offline cannot resolve a sent request.

## Who owns an edit

An edit to a saved value belongs to the page's store, [`createEdits`](src/edits/edits.ts), and not to the form that draws it. `useBatchStores` makes one for each batch, above every remount.
An edit holds the value chosen and the saved value it replaces. Whether the saved value changed since is worked out from those and the newest read, and never kept. One rule in the store, `settle`, says when an edit is still unsaved. No form reports or keeps that itself.
The store compares with the newest read and not with the batch the page shows, which can be behind: Lots and Processing keep an older one while something is unsaved.

To move a form, describe its value in `src/edits/` ([`SavedValue`](src/edits/saved-value.ts)): where it is read, how typed text is parsed, and the change that saves it. Draw it with `useSavedValue`, or `SavedField` where it has its own button. Set its kind to `held` in [`kinds.ts`](src/edits/kinds.ts), which then stops a form sending its own edit of it, and take its file out of [the list of old ways](src/edits/old-ways.policy.test.ts).

One save is on its way at a time. A save over a value that changed is refused and asked about. A save without an answer is only sent again as it was, or settled by a later read.
Before dropping unsaved work, wait for `settled`, and drop nothing if it gives false. Part name, tags and description have moved. The rest follow in [`edit-saved-values-one-way`](../openspec/changes/edit-saved-values-one-way/design.md).

## Retained media and crop state

Bootstrap exposes optional media capability only for an initialized, explicitly configured
private store. `useFeatureClients` supplies the generated media client only when that capability is true.
Media components keep original bytes, request keys/revisions and crop identities outside the
observation cache. Failed, paused or unfetched-this-mount reads disable new media commands
without resetting pending input. Capture and media dirtiness remain separate.

RHF coordinates group and frame/aspect forms. Moveable controls only the crop overlay;
the normalized source image stays fixed. Exact rational source dimensions correct CSS
rounding before server validation. Prepared output is gated by the submitted derivation ID
and exact recipe. An uncertain request retains its identity; explicit new-crop selection
creates a new intent using the current successfully read revision.

The crop dialog renders through `ModalFrame`, which portals to the document body, so responsive hiding of Capture context cannot hide an open modal.
Esc never discards a crop. A backdrop click closes an unsent or confirmed view through the parent, while a sending or unconfirmed request keeps the editor open with its exact intent and reachable retry/discard controls.

Desktop follows the crop editor/result hierarchy; narrow screens stack them. The light/neutral/blue palette remains unchanged.

Ready to add lists each attachment under its stock item or Part and binds the frozen plan digest; Added shows each attachment's identity, verification and recovery. Neither chooses a current/latest replacement implicitly.

A round's provenance files are told apart from its steps, as one line and one disclosure ([`provenance-files.ts`](src/changes/provenance-files.ts)). An order's zip of the batch's photos and documents has its own line there ([`evidence-archive.ts`](src/changes/evidence-archive.ts)). None of them count in the strip, the round's state or what needs somebody. [Its server guide](../intake-server/src/execution/record-files.md) says when they are sent.
Write a sentence about what preparing again, a round or the runner will do in [`promises.ts`](src/changes/promises.ts) alone. Its key is in `contracts/src/round-promises.ts`, and a PostgreSQL test keeps it for each state that shows it.
Each attached file moves the round's revision, so **Stop** refused with a conflict is asked again once with the revision read since. Other commands on a round are never repeated.

## Operator review workspace

Review Lots, Map and Records present different views of retained evidence and proposals. Use stable lot and shared Part identities. A group selection or visible row does not expand the selected dependency closure. Keep warning dismissals tied to the reviewed facts.
Before changing edits, check [Review](../openspec/specs/review-workspace/spec.md) and [Records](../openspec/specs/review-records/spec.md).

`operator/useRetainedCommand.ts` binds one payload to one idempotency key. An uncertain outcome, including a typed server 5xx, keeps the exact payload and key for retry; a definite refusal or a revision conflict releases them.
A conflict keeps local form input and requires explicit reload. Operator forms report native changes synchronously and aggregate dirty state by source, so closing a clean sibling cannot release another form's guard.
Dirty drafts block internal lot/view navigation, editor closing and sibling commands that would remount them; explicit discard is available.
A record form whose subject goes stays shown, disabled, only while it holds unsaved work. Draw it in [`KeptForm`](src/components/review/records/KeptForm.tsx) and report through the `reportFor` it gives. A record the batch no longer has gives its forms nothing to edit.
Rows of a list, such as a Part's parameters, stay the same way through [`useLastShown`](src/records/useLastShown.ts).
A matching accepted operator projection keeps draft owners mounted if polling fails or discovers a different revision. New commands are fenced while it is unavailable, but pinned uncertain retries remain usable.
Shared-Part comparison stays open after a resolved refusal and closes through the confirmed revision remount or explicit discard.
What agents flagged on a lot has its own read under the batch's Processing key, so live updates reach it. [`LotFlags`](src/components/operator/LotFlags.tsx) shows it on the lot and on its stock item. Settling a flag sends no revision, so it waits for a read made after the last live hint, and moves no batch revision.
A link with `settle` (`settleHash`) opens the lot and focuses what holds its approval once. Review follows a lot link while it is open, unless something is unsaved.
Pending previews freeze their fields and discard late results after a form-generation change; later edits invalidate the preview.

## Changes

Preparation, approval and dispatch are separate commands. Bind review to the exact selected lots, fingerprint, plan digest and target revision. Never infer approval from a preview or dispatch from a successful save.
Show results from the original run journal. Preserve unknown outcomes and original identities across cancellation and recovery. Reconcile the original before creating new work. See [Changes](../openspec/specs/changes-commit/spec.md).

## Processing workspace

The [Processing workspace](../openspec/specs/processing-workspace/spec.md) reads retained jobs and questions. Match is an application step.
Session activity and answers may arrive while editing. Pin the question and capture revision, retain failed input and distinguish a saved answer from delivery or acknowledgement.
Read the [session contract](../openspec/specs/processing-agent-sessions/spec.md) before changing chat, replacement, pause or instruction delivery. A cancelled attempt can still occupy capacity.

Keep [question standing](src/processing/question-standing.ts) with the mounted draft. Preserve a draft answered elsewhere but block submission. Keep confirmed answers above remounts until the read catches up. Block sibling saves that would reload another unsaved answer or instruction.
For [image selection](src/processing/images-review.ts), use the reviewed media revision. Never substitute a newer poll. On conflict preserve choices for review. Retry uncertain delivery exactly and never replace newer data with an older replayed receipt.

## Agent settings and sessions

Keep edits on the page until Save or Discard. A check or device sign-in can create a temporary hold. Only the whole-page save activates the selected credentials. Never persist raw input in snapshots, URLs or logs.
Before changing checks, conflicts or retries, read [settings boundaries](src/components/settings/README.md) and the [server contract](../intake-server/src/agents/credentials.md).

## Native session replacement

Processing's session chat offers an explicit fresh-conversation action when a session cannot resume, failed, was interrupted or needs login, as well as after cancellation.
It submits the exact job/attempt and capture/job revisions through the validated replacement API for both Examine lead and lot sessions.
History and queued input stay on the same lineage; messages the old session wasn't given, sent through that lot, move to the new one, and both histories say so.
Unconfirmed sends are held by session (`processing/pending-sends.ts`), so any lot of a group finds them; each keeps the lot it went through for its retry. A lot's message box also answers for the lot's own sends to its other sessions, so a replaced session never hides one. Opening the session or refreshing retained state never triggers replacement; unavailable reads, an outstanding send or a busy/unavailable runner disable the action.
The server remains authoritative for revision, scope and physical-slot checks.

Every Start fresh, in a batch or on the Agents page, asks `processing/fresh-eligibility.ts` whether the server's decision still counts: its read must be current and, where the decision used the agent settings, the page must hold the same revision. Pressing it also needs reads started after the last live hint. History is never a source of eligibility.

Both session views use one message box (`session/SessionComposer.tsx`), mounted whatever the history read does. A verified Processing read alone names the session a message goes to, and says by `chat_eligible` whether it would be taken; the history only places messages.
Each session of a lot has its own chat draft, and the box writes to one session: the one on screen, or the lot's current one once the operator turns it there while the page's history lags. Text typed before a session changed stays in the box, unsendable, until the operator gives it to the new session. The lot's other drafts, a refused message among them, are listed beside the box and never put in it unasked.

Every message to an agent (both chat surfaces, Tell Examine, a sharper photo, Records Ask, Images redo) follows `processing/agent-requests.ts`. It names its session, and its request is kept whole (job, attempt, text, key, and an Ask's record and revision), so Retry repeats it whatever the page shows by then.
An unconfirmed request keeps Retry and Discard even once its form has no session to send to. Where the page couldn't send a new message, Retry asks only for the receipt, so it queues nothing. A refusal that proves nothing was queued is never shown as unconfirmed. Its outcome is kept with it (`processing/pending-messages.ts`) until a form has told it, and discarding edits never drops a sent message.
