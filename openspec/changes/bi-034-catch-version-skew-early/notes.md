# Implementation notes

PR-A is implemented. Planned, not yet implemented: PR-B to PR-D as the [task map](tasks.md#pr-delivery-map) sets out. PR-E is no longer needed; see [Changes to the plan](#changes-to-the-plan).

## Changes to the plan

- **2026-12-21, PR-E no longer needed.** Mitch decided to move every agent profile to `/7` stage inputs ([`bi-077-move-agent-profiles-to-stage-inputs`](../archive/2026-12-24-bi-077-move-agent-profiles-to-stage-inputs/)), after which [`bi-011-remove-unused-legacy-code`](../archive/2027-01-02-bi-011-remove-unused-legacy-code/) removes the `/6` pipeline. Neither the default configuration (`synthetic-session/1`, local route) nor `shared-vm-agent/4` seals `/6`, so #386 is reachable only through the opt-in host, VM-without-tool-worker and synthetic bridge profiles, or through `/6` state retained from them (a `/6` lead's successors, queued `/6` attempts and resumable `/6` sessions), until BI-077 merges and the development databases are wiped. BI-011's removal of `/6` is now the planned fix for #386. When this plan is next revised, drop PR-E, task 8, the spec requirement "A `/6` proposal with a superseded source is stored stale" in `specs/processing-agent-sessions/spec.md`, the proposal's and design's PR-E text, and PR-E in `.openspec.yaml`'s planning fields, so the requirement is never synced and the backlog stops listing it.

- **2026-12-24, BI-077 has merged.** [`bi-077-move-agent-profiles-to-stage-inputs`](../archive/2026-12-24-bi-077-move-agent-profiles-to-stage-inputs/) retired the synthetic VM route, so a guest refuses a `synthetic-session/1` input. Leave synthetic manifests out of the frozen guest corpus. That needs no new schema identifier, because no coordinator sends one (AGENTS.md, Database contents).

- **2026-12-23, the claim design follows BI-040.** [`bi-040-save-agent-settings-together`](../archive/2026-12-23-bi-040-save-agent-settings-together/) synced first (Mitch's choice), and each guest is now started for one waiter that alone may use it.
  - The MODIFIED "Relays start guests only on demand" is rebased onto that text, keeping this change's rule that a turn uses only a guest that can read its manifest.
  - A turn no longer chooses between idle connections, so the mixed-pool scenario, the eviction of incompatible idle connections, and tasks 6.2.3 and 6.2.4 are removed. Rule 3 below now covers the claim and the timeout classification only.
  - A guest that can read the manifest but was started for another waiter counts as busy: the turn goes back to the queue instead of failing with `agent_vm_outdated`.
  - The design's claim steps are replaced with the rules they must keep. Two archive review rounds found the edited steps contradicting the merged code, so the detailed design is now the first part of task 6.1. Nothing is implemented yet.

- **2026-12-29T17:30+11:00, PR-A built against today's `main`.** The plan had aged, so its documents are corrected where they differ.
  - The ledger starts at level 7, not 2. The levels before it have no entry, because nothing recorded their contracts.
  - The test sits beside `client-level.ts`, as `contracts/TESTING.md` now asks, and the projection is a support module so the guest manifest digest can share its walker.
  - Components refer to each other since #1277, so the projection writes references out at every depth. It walks schemas with `mapSubschemas`, which the generator uses to write those references, and fails on one it can't resolve.
  - The history check reads the base from the merge commit's first parent, as the test obligation checks do, rather than fetching it.
  - A frozen schema is compared with its annotations left out, so rewording a comment on the inbox request is allowed.

- **2027-01-02, spec wording follows [BI-011](../archive/2027-01-02-bi-011-remove-unused-legacy-code/).** That change removed `/6` and the plain route, and edited this change's deltas as it was archived, so that syncing them can't bring the old wording back.
  - The `/6` currentness requirement, its decision and task 8 (PR-E) are gone from every planning file.
  - A turn waits 45 s whatever it runs, and a route with no connection fails only with `agent_vm_unavailable`.
  - The manifest revisions are described without `/6`. Their schemas have to be chosen again from `/7` before PR-C1: the design's revision table, the `21e8eb19` fixtures and tasks 2.2, 5.5.3, 6.2.1 and 6.2.11 still name `/6` and the plain route.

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

- **2026-12-29T17:30+11:00, PR-A review scope and bar:**
  - **Scope.** A change to any browser write's parameters, body, media limits or 2xx answers, or to `ErrorDto`, against `CLIENT_LEVEL` and the ledger. An edit, removal or reorder of a merged ledger entry or frozen inbox schema in a pull request. Two branches taking the same level. The failure text telling its reader exactly what to do.
  - **Non-goals.** Changes of meaning the document doesn't show, error codes, response headers, reads, `READ_LEVEL`, the guest manifest ledger (task 5) and direct pushes to `main`.
  - **Blocking bar.** A write-contract change a contributor would really make that passes with no new level, a merged entry that can be edited with CI green, a check that fails a correct change, or a failure message that leads to a wrong fix. Test and CI only, so style and unlikely schema keywords don't block.

- **2026-12-29T17:30+11:00, PR-A pass before review.**
  - **Past commits.** The digest was computed for `main` before and after #1451, which raised the level to 7: it moved, and only for `POST /api/v1/batches/{id}/processing`. #1520 left the writes alone and didn't move it. #1512 added a field to the batch that four writes answer with and raised `READ_LEVEL` only, so it would now need a client level too, as the design decides. The heads of #1559, #1548 and BI-011's branch all give the level 7 digest.
  - **Projection.** Tried: a field named `title`, a component reached through two others, an operation parameter over a path one, a dropped write, a reference inlined, keys reordered, a missing component and a reference under a keyword the walk doesn't know. The last would have hidden a change, so an unresolved reference is now an error.
  - **Ledger.** Tried: a repeated level after two branches took it, a skipped level, a level behind the ledger, a raised level with no entry, and a branch changing its write again after adding its entry. The message covers each. Appending means adding a comma to the line above, so two different entries for one level conflict in Git.
  - **History check.** Tried: an edited, removed, prepended or widened entry, a deleted ledger, invalid JSON, a renamed corpus file, and a base without the file. An unreadable base fails rather than passes.
  - **Readers.** `rg -n "CLIENT_LEVEL\b"`: `client-policy.ts`, the server's `api/client-level.ts` and test support read the constant, which doesn't change. The packages job's checkout is now two commits deep; no other step there reads history.
  - **Limit.** Two branches that raise the level without changing the document could each append the same line, which merges cleanly as one level. The comment on `CLIENT_LEVEL`, which both would edit, conflicts instead.

- **2026-12-29T17:55+11:00, PR-A review round 1 (7d91ff580, Codex gpt-6.3-astra):** four blocking findings, all introduced here, verified and fixed.
  - Two controls in the contracts test would fail a correct change: one annotated a field that a registered schema turns into a reference, the other took a path's `summary` for a method.
  - The history check read any failed `git show` as "not on the base yet". It now lists the base's tree first, and a listed file it can't read is an error.
  - Its message told someone who had overwritten the current entry to append theirs, which repeats the level. It now says to raise `CLIENT_LEVEL` too.
  - **Impact check.** `fileAt` has one caller in the script now, `textAt`, used by the ledger and frozen checks alike. The other controls were searched for the same faults (`rg -n "properties\\.|parameters!" client-level.contract.test.ts`): each replaces a field or parameter whole rather than editing inside it, so a reference there does no harm. Both printed messages were followed by hand from an overwritten entry and end with a passing test and check.

- **2026-12-29T18:15+11:00, PR-A review round 2 (ac74ff715, Codex gpt-6.3-astra):** two blocking findings, both a class round 1 had found, and one below the bar. All fixed.
  - **Shared cause 1, controls tied to the real document.** A third control broke when a schema it edits was registered. The projection's controls now run on a small document of their own. Only three cases read the real one: the ledger, the list of writes and the frozen inbox shapes, and each reads it through the projection.
  - **Shared cause 2, a message that leads to another failure.** After two branches took one level, the advice to renumber left the branch's old digest in place. The rule is that following a message once passes, so the test now works out the mended level and entries, prints them, and checks that each state's repair passes.
  - **Below the bar, pre-existing.** The design still asked for this to land before BI-028's first bump.
  - **Impact check.** Every state the ledger can be in (empty, a gap or repeat, a level behind, one ahead or further, a moved digest) reaches one repair, and all are in the table of cases. The history check's message defers to the contracts test for the entry, so it can't go stale.

- **2026-12-29T18:40+11:00, PR-A review round 3 (eb62f8879, Codex gpt-6.3-astra):** three blocking findings, verified and fixed. None is reached by today's generator.
  - **Shared cause, parts of a write the projection dropped.** A referenced parameter lost its schema without an error, as the unknown schema keyword had. The projection now lists what it reads and what it ignores for each part of a write, and anything else is an error that says where to add it.
  - A description beside a `$ref` was refused as a constraint. Annotations are now removed first.
  - A level two ahead with an unchanged document was told to go back. A level ahead is always a meant bump, so its repair is the next level.
  - **Impact check.** The ledger's level 7 digest changed, because the media limit has a new name in the projection; no entry is merged yet, so the first one is replaced. `rg -n "CLIENT_LEVEL|level [<>=]" contracts/tests/support` shows the three level comparisons, each with a case below, at and above the last entry.

- **2026-12-29T19:00+11:00, PR-A review round 4 (d2b38c438, Codex gpt-6.3-astra):** one blocking finding and one below the bar, both fixed.
  - An entry with no digest passed when a good one followed it, and could never be corrected once merged. Every entry is now checked, and the repair starts at the first bad one.
  - Below the bar: a reference to another part of the document with a prefix of the same length would have resolved to a component. The prefix is now checked.
  - **Impact check.** `ledgerRepair` is the only reader of entries in contracts, and all its branches now start from the good ones. The history check compares whole entries, so it needs no shape of its own.

- **2026-12-29T19:20+11:00, PR-A review round 5 (2f94e6313, Codex gpt-6.3-astra):** two blocking findings, both fixed.
  - A path with no write was held to the list of known members. Only paths with a write are now.
  - Pre-existing (#1350): the design and proposal left out the sign-in and sign-out writes, which the server also exempts from the level. Both now name them. `contracts/TESTING.md` says that a new level doesn't protect exempt routes.
  - **Impact check.** The other member checks run only inside a write already. `rg -n "SESSION_ROUTES|readsOnly|replaysReceipts" intake-server/src/api` gives the three exemptions the documents now list. A `$ref` on a path hides its methods from both the digest and the list of writes; the generator needs each method inline, so it can't emit one.

- **2026-12-29T19:45+11:00, PR-A review round 6 (f173d4e6c, Codex gpt-6.3-astra):** one blocking finding and one below the bar, both fixed.
  - Moving the controls to their own document in round 2 lost two that tasks 1.4.6 and 1.4.8 name: a field added to an answer, and a changed inbox shape. Both are back.
  - Below the bar: the replay case sent only a message for no session, while the browser always names one. It now also replays a message sent to a session, and refuses the same message for another session or for none.
  - **Impact check.** Each item of task 1.4 was matched to a control: 1.4.1 a request field, 1.4.2 a path parameter, 1.4.3 whether a body is required, 1.4.4 a media constraint, 1.4.5 the fields named title and description, 1.4.6 a field added to an answer, 1.4.7 the shared error, 1.4.8 the two inbox cases and the PostgreSQL case.

- **2026-12-29T20:05+11:00, PR-A review round 7 (1b38f4cde, Codex gpt-6.3-astra):** one blocking finding, fixed. The replay case never changed the key alone, so a receipt matched by session and text would have passed. The rule is that each part the receipt is matched on is changed alone: session, key and text now are, from tabs of every level, with no row or event added.

- **2026-12-29T20:30+11:00, PR-A review round 8 (6652543e8, Codex gpt-6.3-astra):** one blocking finding, fixed. The history check read the base from Git and the head from disk, so a link to the same content passed and then failed every later pull request.
  - **Rule.** Both sides are read the same way, from Git: frozen files by blob ID, as the plan first said, and ledgers by text. This also ends the class round 1 found in the same check, where the two sides had different ideas of "missing".
  - **Impact check.** The script no longer reads the working tree at all (`rg -n "readFile|existsSync" tooling/ci`: no match). A change must be committed before a local run sees it, which its header says; CI always checks a commit.

- **2026-12-29T21:00+11:00, PR-A review round 9 (3d0b96303, Codex gpt-6.3-astra):** two blocking findings, both fixed.
  - With the ledger emptied in a conflict, the steps gave an entry that CI then refuses. The test can't see what `main` holds, so the same could follow from any lost entry. Every repair now starts by comparing the ledger with `main` and running the test again if one is missing.
  - Task 1's risk still said the base is fetched when the run starts. It is the merge commit's first parent, as the design says.
  - **Impact check.** `rg -n -i "fetched|fetches"` over task 1, PR-A's rows, the design section and the proposal's CI lines found no other statement of the old comparison.

- **2026-12-29T21:20+11:00, PR-A review round 10 (4a54273ae, Codex gpt-6.3-astra):** one blocking finding and one below the bar, both fixed.
  - Restoring `main`'s entries without its schemas gave a digest that `main` would then refuse. Rounds 2, 9 and 10 share one cause: the test knows only this branch, while the right entry depends on `main`. The first step is now to bring the branch up to date and regenerate, after which everything the other steps use is in the branch.
  - Below the bar, pre-existing: a stale line number for the server's level check in the design.

- **2026-12-29T21:40+11:00, PR-A review round 11 (8b93f4e7f, Codex gpt-6.3-astra):** one blocking finding, fixed. The history check's message told its reader to append an entry they might already have. Two places gave repair advice, so one could contradict the other. The history check now says only to put the base's entries back and run the contracts test, which alone works out the rest.
  - **Impact check.** `rg -n "append|CLIENT_LEVEL" tooling/ci` finds no repair advice left in the script. After the base's entries are back, every ledger state the test can meet is in its table of repairs.

- **2026-12-29T22:00+11:00, PR-A review round 12 (d48cd1ab2, Codex gpt-6.3-astra):** one blocking finding, fixed. The history check's tests used the developer's own Git settings, so commit signing or a hook's index would fail them. They now set those aside for the whole file, as `docs-check.test.mjs` does for its own calls. The contracts test runs no Git.

- **2026-12-29T22:20+11:00, PR-A review round 13 (720e8df53, Codex gpt-6.3-astra):** one blocking finding, fixed. The design and task 1 said two branches on one level always conflict; identical entries, from bumps that change no document, merge cleanly. As this was the third stale claim, the whole design section, task 1, PR-A's rows, the proposal's lines and `contracts/TESTING.md` were read again against the code. That also corrected what a replayed receipt is matched on, which includes the session, and where the negative controls run.

- **2026-12-29T22:45+11:00, PR-A review round 14 (e6f670d19, Codex gpt-6.3-astra):** one blocking finding, fixed. The choice for a branch changing its own unmerged level came last, after steps it contradicts. It is now worked out as a state of its own, checked like the main repair, and offered as step 2, ending with "stop here".
  - **Impact check.** `repairSteps` now has two paths, and each is one state the test proves passes. The steps of the other path never depend on the first having been followed. The alternative is left out where the digest didn't move, since a raised level is then the change itself.

- **2026-12-30, PR-A review round 15 (fadd02ac0, after merging `main` twice, Codex gpt-6.3-astra):** one blocking finding, fixed. A changed inbox shape failed two tests whose advice conflicted: raise the level, and undo the change.
  - **Shared cause.** Rounds 2, 9, 10, 11, 14 and 15 are all advice that another check contradicts. The contracts test now has one `diagnosis`, which gives a single next action: the frozen inbox first, and the ledger only once that holds. The history check defers to it. No other check of this change tells its reader what to edit.
  - **Impact check.** `rg -n "Undo the change|CLIENT_LEVEL in|append|Put the base" contracts/src/client-level.contract.test.ts contracts/tests/support tooling/ci` lists every line of advice: the diagnosis, the steps it prints and the history check's deferral.
  - The merges left level 7 and its digest as they were.

- **2026-12-30, PR-A review round 16 (89486406f, Codex gpt-6.3-astra):** one blocking finding, fixed. Round 15's controls changed copies of the real document, so a correct change to batches or the inbox would have failed them: round 2's class again. They now run on the test's own document with the frozen inbox added.
  - **Impact check.** `rg -n "\bdocument\b|\bledger\b|CLIENT_LEVEL\b" contracts/src/client-level.contract.test.ts` finds the real document, ledger and level used only in the two cases that check them.

- **2026-12-30, PR-A redesign of the repair advice.** Rounds 2, 9, 10, 11, 14 and 15 each found advice in a failure message that led to another failure. The cause was the design: a test that sees one branch was working out a repair that depends on `main`.
  - **Decision.** Failures now say what differs, expected and actual, and point to one procedure, "Changing a browser write" in `contracts/TESTING.md`. The repair code, its steps and the tests of them are deleted. Every check that decides pass or fail stays. This replaces the round 15 and 16 fixes.
  - **Bar from round 17.** A finding blocks if a real contract change passes unnoticed, a harmless one fails, or the documented procedure doesn't work. Message wording alone doesn't block. This replaces the last two parts of the earlier bar.
  - **Pass before review.** The procedure was followed as written in a scratch clone from each state the old advice got wrong: a changed write, a branch's own entry out of date, a change undone after its entry was added, a level `main` had taken, and a changed inbox receipt. Each ended with the contracts test passing, and the history check passed after the three that appended an entry. The first reading found no stop for a change that was undone, now added.

- **2026-12-30, PR-A first CI run (9eab430f8):** `Changed paths` failed. The step's condition on `github.event_name` is one its model of the workflows doesn't read. The step now runs on pushes too, as the test obligations check does with the same comparison, so it needs no condition.
  - **Impact check.** `rg -n "check-ledgers|first-parent" .github tooling` shows no other caller. On a push to `main` the first parent is the previous tip, and the checkout holds it. The `.github/scripts` tests pass.

- **2026-12-30, PR-A merge of `main` at level 8.** #1579 raised `CLIENT_LEVEL` to 8 and changed what three capture writes answer with. The ledger isn't on `main` yet, so its first entry is now level 8 with that digest, and the entry for level 7 is gone. Before the entry changed, the merged tree failed the test, naming both levels and digests. The frozen inbox still matches.

## Open items

- **Deferred, the lead's unreconciled uncertain writes (Low, fixture agent).** The lead's guard treats an uncertain write that committed as final, leaving an extra observation, an unused lot or an unfollowed proposal in Review. Only server-side dedupe by operation ID closes it (#388's follow-up); rounds 3 to 8 showed lead-side reconciliation cannot, so the fix is out of proportion here. Task 7.6 registers it when PR-D merges.
- [#434](https://github.com/MitchReyno/InvenTree-Importer/issues/434) (Low), in today's code: the local `/7` synthetic driver loses a committed fetch when its photo release fails.
- [#388](https://github.com/MitchReyno/InvenTree-Importer/issues/388): operation IDs, descoped from this change; older lead images and lost checkpoints can still resend.
- [#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386): no longer fixed here; BI-011's removal of `/6`, after BI-077, is its planned fix (see [Changes to the plan](#changes-to-the-plan)).
