# Implementation notes

Planned, not yet implemented: PR-A to PR-E as the [task map](tasks.md#pr-delivery-map) sets out.

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-07T19:42+11:00, review scope and bar:** agreed before the next plan review round, after 13 earlier rounds.
  - **Scope.**
    - Old and new coordinators and guests in every pairing, with the capability sent flat, in the map or both.
    - Plain and tool-worker routes given manifests at each revision.
    - A claim wait with busy, idle, stale and newly greeting peers, under the 30 s unclaimed timer and the 45 s tool-worker wait.
    - Any change to a write's effective request or 2xx response against `CLIENT_LEVEL` and the append-only ledgers.
    - For every session, each write's outcome: rolled back, commit unknown, or committed with a later step failed, including durable effects of reads.
    - The synthetic lead not republishing an uncertain lot proposal while its checkpoint is reused.
    - `/6` publication against each of the six reliance checks, including #386's Undo case.
  - **Non-goals.** As the proposal lists: operation IDs and any lead-side reconciliation of uncertain writes (#388), a new protocol identifier, per-field capabilities, a second browser version, semantic write changes the document does not show, and automatic retries.
  - **Blocking bar.** A plan defect that, implemented as written, gives a defect a real user or caller reaches in normal use on the deployed path. Also blocking: a defect that leaves a required test unable to pass, or unable to tell the right implementation from a plausible wrong one. Size the bar to the stakes: the synthetic lead is a fixture agent, and it and other undeployed code get a lower bar. Findings below the bar go to the register, not into the loop.
  - **Rules for the classes earlier rounds kept hitting.** The plan states each rule once; a new case of one is fixed at the rule, not patched alone.
    1. A write reports rollback only on affirmative evidence; anything else after `COMMIT` is uncertain ([design](design.md#write-tools-report-what-is-known-about-their-outcome)).
    2. Every durable effect a tool commits is enumerated and reported, receipts and retained views included; none is described as "changed nothing" (task 7.1).
    3. One `eligible(connection, turn)` rule governs claim, demand, eviction and timeout classification ([design](design.md#claiming-a-compatible-guest)).
    4. One cumulative revision, from frozen per-revision schemas, is used by the guest, the tool worker and the coordinator ([design](design.md#a-cumulative-manifest-revision)).
    5. No client-side reconciliation of uncertain writes; only server-side dedupe closes it (#388, [design](design.md#operation-ids-move-to-a-follow-up)).
    6. Every `file:line` citation is checked against the current head after a merge or rebase.
    7. A required test reaches its behaviour through the real caller's request, on a route that can take the path; unreachable paths are named, not tested ([design](design.md#verification-strategy)). Added after scoped round 1.
- **2026-12-07T19:53+11:00, scoped review round 1 (844aac78):** four blocking findings, all verified against the code and fixed; three below the bar, fixed.
  - **Rule 7, findings 1 and 2.** The lead's `/6` estimate cites only notes and the set (`synthetic-lead.ts:1538-1546`), so check 1 never saw the stale identity after Remove and Undo; it now cites the identity, and task 8.2 drives the real lead. Task 8.3's estimate and render assertions could not fail on `/6`: `leadEstimate` needs `examine-identity/1` and renders need `propose_images`, both `/7`-only. They became successor and Review stage-plan assertions, and the two paths are named unreachable.
  - **Rule 2, finding 3.** `preview_not_ready`, for a pending render and an expired preview (`handlers.ts:2414-2427`), now also reports the stored render requests and that no question was created.
  - **Rule 4, finding 4.** Revision 2 accepts every plain manifest revision 1 does, so task 5.5.3 and its spec scenario use a narrowed test-only copy of revision 2.
  - **Below the bar.** #422's impact (an identical retry reuses the stored render), #386's direction, the PR count, the CI tier claims, a stale lead citation and trailing whitespace. A PR-Z row and task 9 (sync and archive) were added.
  - **Impact check.** The estimate's new `proposal` source is read by `requireCurrentReliance` (check 1, `/6` only after PR-E) and Review's stage plan. A stale estimate answers with the usual notice, which the lead already handles. Search `rg -n "relies_on" synthetic-lead.ts synthetic-turn.ts`: `synthetic-lead.ts:339` is the `/7` identity, which carries its own estimate (not applicable); `:1466` is the `/6` identity the estimate cites (not applicable); `:1545` is fixed. `synthetic-turn.ts:216`, `:346` and `:565` already cite pinned identity proposals, the same rule. Search `rg -n "'preview_not_ready'" intake-server/src`: two matches, `handlers.ts:2416` and `:2425`, both covered. Nothing moved order; the gate still runs before `queueSuccessors`.
  - **Sweep against rule 7.** All regression tasks were checked: 1.4.8 (real HTTP route), 2.2, 3.1 to 3.3, 6.2.x (real bridge, fake guests on the routes the coordinator dispatches), 7.2.x and 7.3 (real tool calls and lead), 8.2 and 8.3. Changed: 7.2.5 now names the lead identity, the only publish that queues successors. 8.2 and 8.3 were rewritten as above. The moved-Match fixture was flagged here and removed in round 2.
  - **Sweep against rules 2 and 4.** Rule 2: every `notOk` after `ask`'s commit is now covered (`handlers.ts:2414-2477`). Rule 4: no other test premise needs a manifest only revision 1 accepts. Task 6.2.1's and 6.2.11's manifests are accepted by both revisions or need revision 2, as intended.
- **2026-12-07T20:02+11:00, scoped review round 2 (316d7ccc):** three blocking findings, verified and fixed; one Low below the bar, registered.
  - **Rule 7, finding 1.** No current path lets a `/6` session cite a proposal recorded under Match (`handlers.ts:1251`, `2980`, `1697`; `stage-policy.ts:101`; `session-replacement.ts:220`). The `/6` fixture is dropped. Check 2 is qualified through real `/7` publication, and its `/6` case is named unreachable until a supported cutover.
  - **Rules 2 and 7, finding 2.** `previewOutput` returns `finishImageTool`'s refusal directly (`still.output`, `handlers.ts:2470-2473`) when the photo is removed after a ready render was read. The earlier removal test polls a different branch. Every failure after the enqueue now carries the committed render requests, and a host MCP regression plus a spec scenario cover that branch. Rule 2 sweep, `rg -n "still.output" handlers.ts`: `:2472` is fixed. `:2716` is in `renderAndDeliver`, where no write precedes it, so it does not apply.
  - **Rules 4 and 7, finding 3.** The worker validates only the latest schema (`tool-worker.ts:28-39`), and the agreement test used a manifest the latest schema accepts. Task 5.5.3 and its scenario now give both readers a newer narrowed schema that refuses the revision-2 `/3` manifest.
  - **Below the bar.** #434 (Low): the local `/7` synthetic driver loses a committed fetch when its photo release fails.
  - **Impact check.** The changes are to the plan's tests and text only. The `/6` gate still reuses all six checks, so dropping the fixture changes no behaviour.
- **2026-12-07T20:16+11:00, register only merged defects:** the register now holds defects in merged code, one file per entry. The branch's entries were reassigned. Old #422 (the guest drops the host's outcome on a staging failure) is fixed in the plan: PR-D's guest proxy passes the host's structured result through a staging failure without the images, and answers `outcome_uncertain` when no host reply arrived. Old #421 (the lead leaves an uncertain write unreconciled) is deferred, because only the #388 operation-ID follow-up closes it; task 7.6 registers it when PR-D merges. Old #430 describes today's code and is registered as #434. #386's entry is marked Planned. Earlier entries in this file use the old IDs.
- **2026-12-07T21:38+11:00, scoped review round 3 (18ddeab9):** two Important findings, verified and fixed; Mitch agreed to merge without another round.
  - **Rules 2 and 7, finding 1.** The successful preview reply carries only preview metadata (`handlers.ts:2480-2495`), so the guest had no render IDs to pass on, and the existing proxy test injects its own host reply. The host's successful preview reply now carries the committed render request IDs and the no-question outcome. Task 7.2.8 drives a real `ask` through the real host handler and guest proxy, and compares the result with the stored rows.
  - **Rule 7, finding 2.** On a failed host fetch or body read, the coordinator throws and destroys the paired socket (`coordinator.ts:978-1000`, `1031-1034`), so the proxy alone could not answer. While the channel is live, the coordinator now sends a typed indeterminate reply, which the proxy and the isolated tool worker answer as `outcome_uncertain`, tested through both. When the channel is gone, the spec promises nothing and today's interruption handling stands.
  - **Below the bar, fixed.** The `tech-debt.md` line is now the pre-refresh limit. #413 is Fixed, so the PR-E prerequisite is met. #420 collided with trunk and was moved to #434, the ID reserved for this branch.
  - **Impact check.** Readers of the successful preview reply are the agent, the guest proxy's `stagePreview` (which rewrites `structuredContent`) and the host-route tests; the new fields are additive, so the `/7` brief-route MCP contract needs only an optional field. Readers of an MCP reply frame: search `rg -n "frames.read\(\)|request\(\{ mcp" intake-server/src/agents/shared-vm` gives nine matches. The `request` relays apply: `guest-turn.ts:188` and `tool-worker.ts:45` pass the frame to `mcp-proxy.ts:45`, which answers the indeterminate reply as `outcome_uncertain`. The rest do not apply. `coordinator.ts:245` and `:1220` read the greeting and the terminal outcome. `coordinator.ts:890` is the loop where the fix goes. `guest-turn.ts:86`, `:235` and `:251` read the packet, an acknowledgement and synthetic tool replies. `tool-worker.ts:29` reads the manifest. `tool-client.ts:22` reads worker outcomes and already turns a lost channel into an interruption. Nothing moves order. The indeterminate reply is sent in the same place the reply frame was, and only while the socket is live.

## Open items

- **Deferred, the lead's unreconciled uncertain writes (Low, fixture agent).** The lead's guard treats an uncertain write that committed as final, leaving an extra observation, an unused lot or an unfollowed proposal in Review. Only server-side dedupe by operation ID closes it (#388's follow-up); rounds 3 to 8 showed lead-side reconciliation cannot, so the fix is out of proportion here. Task 7.6 registers it when PR-D merges.
- [#434](https://github.com/MitchReyno/InvenTree-Importer/issues/434) (Low), in today's code: the local `/7` synthetic driver loses a committed fetch when its photo release fails.
- [#388](https://github.com/MitchReyno/InvenTree-Importer/issues/388): operation IDs, descoped from this change; older lead images and lost checkpoints can still resend.
- PR-E closes [#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386); its prerequisite [#413](https://github.com/MitchReyno/InvenTree-Importer/issues/413) is already Fixed.
