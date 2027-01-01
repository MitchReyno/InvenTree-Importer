# Session tool exchanges

**Purpose** — Protect session messages and answers during retries, interruptions and review edits.

**Include** — Capability scope, inbox acknowledgement, question replacement, evidence checks and publication order.

**Exclude** — Read [runtime authority](../ARCHITECTURE.md) for cancellation and [stage contracts](../stages.md) for typed outputs.

- **Tool server** (`tools/server.ts`): one MCP endpoint per worker on `127.0.0.1` with an ephemeral port and the SDK's localhost `Host` guard.
  Each provider run gets a fresh 256-bit capability; only its SHA-256 is stored, and it resolves only for a running session.
  Check the selected profile and [tool server](server.ts) for the allowed names. Validate arguments independently. Responses report pending inbox work.
  A `Bearer` value not shaped like a minted capability is refused 401 unread; a shaped one is registered for redaction before its lookup.
  Each request gets an ID and one `info` record, which a raised minimum drops: `tool_request_completed` with the status the client saw, or `tool_request_aborted`, with no status, when the client goes before the answer; a failure before the MCP transport takes the request (the lookup, the server's connect) writes `tool_request_failed` with the error and answers 500 `tool_request_failed`, and a failing tool call writes `session_tool_failed` with the error.
  The web process never hosts it.
- **Outbox and inbox** (`tools/outbox.service.ts`, `tools/inbox.service.ts`): outbox items are append-only with gap-free sequences per session.
  A `photo_view` item (migration `0036`) records each image `fetch_evidence` prepared for its response: evidence, version, page, any region, and the delivered size, media type and SHA-256, never the bytes.
  Inbox items (answers, chat, new evidence, revisions) belong to the session lineage, which is the Processing job. Delivery is at least once: `read_inbox` acknowledges up to its cursor ([a lot group's](../stages.md) acknowledges by `read_token`) and returns the next unacknowledged items with stable IDs.
  Operator chat (`POST /api/v1/batches/:id/processing/:jobId/inbox`) names its session (`attempt_id`) and is refused as `session_not_reading` unless that session reads the lot now: it is the job's current attempt, neither cancelled, superseded nor cancelling, and, for a lot group, the lot's membership is active and Match doesn't hold the lot. A request that names none comes from an older tab: it can only replay its receipt, else `update_required`.
  Two query options go beside the frozen body. `receipt_only=true` returns the receipt or `message_not_committed` and never inserts. `record_key` with `capture_revision` names the record a Records Ask was written about; the insert is refused as `ask_source_changed` unless the batch is still at that revision and the record leads to the job's lot or Part.
- **Messages that name a session** (`tools/handover.service.ts`): only the named session is given the message (`inbox_item_reads`, which every reader of pending items asks). Start fresh moves the ones the replaced session was never given to its replacement (`agent_session_inbox_handover`), under the batch lock deliveries share.
  A lot has no replacement until its queue entry is claimed, so the claim names it. Any other ending leaves the message in its session's history as `undelivered`. `namedDelivery` decides what a history shows, from the acknowledging session (`agent_session_ack.attempt_id`), not the lot's cursor alone.
  A receipt already given is replayed before any of these checks, but only when the retry names the same session and Ask source as the saved item, or neither names one; otherwise the key conflicts.

## Handler modules

`sessionTools` in [the registry](handlers.service.ts) keeps each tool's checks, locks and writes in order. Its helpers sit in layers, and each module imports only from the layers below it, never a sibling or the registry:

1. [`session-tool-context.ts`](session-tool-context.ts) holds the shared types and image limits, and [`search-words.ts`](search-words.ts) checks a search of InvenTree.
2. [`evidence-scope.service.ts`](evidence-scope.service.ts) decides what a session may see and whether it is still there.
3. [`session-envelope.service.ts`](session-envelope.service.ts) owns the transaction wrappers and refusal results. [`session-messages.service.ts`](session-messages.service.ts) owns retained messages.
4. [`image-delivery.service.ts`](image-delivery.service.ts) hands images over within a run's budget.
5. [`vocabulary-tool.service.ts`](vocabulary-tool.service.ts) answers `read_vocabulary` in two transactions, with its [InvenTree lookup](../catalogue-lookup/) between them. [`tags-tool.service.ts`](tags-tool.service.ts) answers `read_tags` the same way.
6. [`image-stage-tools.service.ts`](image-stage-tools.service.ts) runs the decoder-backed image tools.

Put a helper used by two modules in the lowest layer below both. Reach worker-wide state only through the `context` argument.

## Suggested tags

When a batch's Auto tags is on, Research may suggest up to eight tags for each new Part (`tags` of `research/1`). Nothing applies one: Review offers each beside the Part, and the operator adds it.

- **Only with Auto on.** A session sealed with Auto off has no `read_tags`, no guidance and no `tags` field in `propose`. One sealed with it on is refused both once the operator turns Auto off. Check both the sealed note (`automationRequested`) and the batch's settings now (`autoTagsOn`). A lot whose Research ended before Auto was turned on needs Start fresh.
- **Existing tags first.** `read_tags` lists up to 100 of InvenTree's tags by name, or those a search finds, through the same lookup and under the same limit as `read_vocabulary`. It saves nothing to the batch.
- **The server says what is new.** Publishing stores one mark per tag in `processing_proposal.tag_checks`, from the session's own answered tag lookups. The agent's word is never taken.
- **One tag, one spelling.** InvenTree matches tags in any case and splits lists at commas. The contract refuses a comma, and `suggestedTagsRefusal` refuses one tag in two cases.

## Questions and deliveries

Validate the entire question against the runtime contract and PostgreSQL text limits before publication. A preview queues bounded renders without storing a question. A replacement must belong to this job and still be open. Never answer a superseded question.
A session closes only a question its current attempt asked, and may do so while its lot is held. Closing it again returns the first closure.
Check `blocks_approval` after the subject's own checks and before the preview, and mark a matched question only while it is open.
A `flag` either raises (`kind`, `lot_id`, `fields` and `text` together) or withdraws; the schema can't say so, so [`flag-call.ts`](flag-call.ts) does. Look for the same flag before counting toward a limit, so a repeat is never refused for a full lot.
`open_flags` is read live beside the sealed brief. Never seal it: it would name flags settled since.
Check exact evidence versions and delivered pages before accepting figures. Keep view identity and crop parameters bound to the attempt. Recheck removal on every read.
Commit answer effects, the note, the inbox entry and events in one transaction under the capture lock. Reject an oversized or malformed answer without partial effects. Record cursor advances and acknowledgement ranges together. A delivered answer is distinct from an acknowledged one.
When shaping a bounded read, preserve required question identity and state before including optional answer detail. A missing detail cannot justify sending an answer again.
