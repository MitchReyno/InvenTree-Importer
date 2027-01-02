# Notes: notify sessions of overrides

Task 1 (PR-A, the contract additions) is implemented; the other tasks have not started. This file holds Mitch's decisions, what planning and implementation found in the code, and the adversarial passes before review.

## Decisions

Mitch answered NS-1 to NS-7 on 2026-12-21 and added NS-8, which he revised the same day. Each is recorded here in substance, with the option chosen, and is folded into the proposal, design, specs and tasks.

### NS-1. Which values get per-value reliance: B (2026-12-21)

Value reliance covers quantity, packaging, date code and condition. MPN and manufacturer stay on the identity revision pin. Design D4, D5.

### NS-2. Whether a notice wakes a finished session: C (2026-12-21)

An idle session is woken by `override` and `value` notices alone once the newest is a minute old, or the oldest five minutes old. Any other item wakes it at once and carries them along. Design D7. Mitch added in-turn delivery the same day; it is recorded as NS-8.

### NS-3. Which observation edits make the identity stale: interim B (2026-12-21)

Count and same-item corrections no longer make the identity stale: they reach the facts, and the lead is told to publish the facts again. Reading and region corrections still make the identity stale and release the lot, as today. Joining or leaving the lot, evidence removal and retirement are unchanged.

This is an interim. Mitch's intent for a reading or region change is not release: the existing Research or Images session should be told that the lot went stale and why, and decide on a full or partial redo, either marking its earlier output valid for the new revision or publishing a revised one. That belongs to a new change, [`revalidate-stale-lots-in-session`](../2027-01-02-revalidate-stale-lots-in-session/), not this one. Design D6.

### NS-4. Whether the originator is told of every override: A (2026-12-21)

The session that gave the value is told only when the operator's value differs from the agent's. Keep, Confirm and accepting an estimate tell nothing. Design D1, D2.

### NS-5. Which overridden values tell the session that gave them: A (2026-12-21)

The six fields that ask: MPN, manufacturer, quantity, packaging, date code and condition. Research's Part values (option B) stay a follow-up, under "Open items". Design D2.

### NS-6. Whether a changed value stales the outputs that used it: B, with responses (2026-12-21)

A changed value makes the outputs that named it stale and tells their session; the lot is not released. Mitch added that the told session, and the originator of an overridden value, must be able to respond: ask a question that blocks approval, suggest other changes, or flag a problem the value change causes elsewhere in the lot. A flagged problem blocks approval until it is resolved. The notice text tells the session it may do these things. Design D3, D12.

What exists, checked on 2026-12-21: `ask` (`agents/tools/handlers.service.ts`) posts a question that never blocks ("Questions do not block: the attempt keeps running on the stated assumption"); a released lot supersedes its open questions (`supersedeJobAttempts`). Nothing blocks approval on an agent's question: BI-071 adds blocking issues only for asked fields (`field_unanswered`) and provisional values (`value_unconfirmed`). Review's deterministic warnings (`no_supporting_evidence`, `possible_duplicate_part`, `review/model.ts`) need a fix or a reasoned dismissal, but they are derived from facts, not raised by a session. No session can raise anything that blocks approval today. The plan reuses `ask` with an approval flag, reuses Review's blocking-issue list and the reasoned-dismissal pattern, and adds one table for flags.

### NS-7. Whether an unchanged identity republish still releases the lot: deferred (2026-12-21)

Deferred to [`revalidate-stale-lots-in-session`](../2027-01-02-revalidate-stale-lots-in-session/).

### NS-8. In-turn delivery: B, keep today's steering (2026-12-21)

No new delivery path. Override and value notices reach a running turn through today's steering (Claude's stdin stream, Codex `turn/steer`, polled every 500 ms), the `pending_inbox` count with `read_inbox`, and resume under NS-2's quiet period. The live VM task verifies that a real agent acts on a steered notice mid-turn, and finds whether an item the Claude CLI accepts as the turn ends is lost; a fix follows only if it is (task 13). Design D11.

History: Mitch first asked for the waiting items to be carried in app tool results, as a Settings › Agents setting on by default. On learning that steering already gives the text mid-turn, he chose to keep steering and add the live check instead ("Keep steering + live check").

### NS-9. Whether a stale Research note holds its lot in Match: no (2026-12-23)

A noted `research/1` going stale no longer holds the lot. Its search keys stand until the lot's identity revision or Capture binding changes. (As decided, they also ended when Research published again; NS-10 changed that.) The output still goes stale and its session is still told. Mitch chose this over re-checking the evidence behind each key, knowing that a key read from evidence corrected later can stand for a while. An amendment says what the lot is, so it still holds the lot when stale and can't rely on the quantity. Design D13.

### NS-10. What republishing does to earlier keys: it only adds (2026-12-24)

A lot's match note keys stay until its identity revision or Capture binding changes, whatever a later `research/1` leaves out. Mitch first chose to keep a note's keys only while they had found something, then changed to adding only, after seeing that the first choice could drop a useful name that wasn't repeated and lead to a duplicate Part. Mitch accepts that a wrong name can't be withdrawn by leaving it out, and may cause one extra match question. Design D15; the evidence is under "Implementation (Match hold)".

### NS-11. When a same-item mark tells the other agents: once, after the recount (2026-12-24)

A same-item mark or count correction withdraws an agent lot's quantity from `lotFields` until the lead publishes facts again. The notices don't follow that gap: Examine's last quantity stays the value in force for them, and the other sessions are told once, when the new facts change it. If the recount gives the same quantity, nobody is told. Outputs resting on the corrected observation still go stale at once, and their sessions are told that by PR-B. Rejected: telling them twice, first that there is no quantity and then the new one, since a session may start again with no number to use. Applies to tasks 5 and 9; closes the open item from task 1.1.

## Planning

### What the plan found in the code (2026-12-21)

- Notices are per lineage, not per attempt, so a lot's notice waits for whichever session holds the lot next (`selectLineageLive`). The originating "session" is therefore the job lineage of the proposal.
- `appendSessionInbox` treats a repeated key with a different payload as a conflict, so a notice sent from two places with different brief revisions would fail. The plan uses one key per write and dedupes by the `pair` inside the changes, as `selectOutcomeSessions` already dedupes `match` changes.
- The operator's packaging, date code and condition are not in any session's brief (`BriefLotEditEntry` carries quantity, Part link and exclusion only), so a Research session cannot see them today. The `values` entry fixes that for Research.
- Capture runs its notices before taking the stream head ("Notices take job locks, so they come before the revision takes the stream head", `capture/capture.service.ts:1353`), so `valueNotices` must run there, not in `publish()`.
- `groupPendingInbox` feeds both the wake decision and the `pending_inbox` count in tool results (`handlers.service.ts:931`), so the quiet period cannot go in it.
- A Match decision tells only Research and Images (`selectOutcomeSessions`); the lead never hears that the operator chose a Part with another MPN.
- Found while planning, outside this change: session history words every revision as "The app told the session about your correction to …" (`frontend/src/components/processing/history/HistoryEntryDetails.tsx:77`), though Match and Examine also send revisions. This change adds more revisions not made by the operator. Filed as known issue #1129 (High under the rubric: visible in normal use; Effort S), with a TODO at the site. Related: #1129.

### Adversarial pass before review round 1 (2026-12-21)

What the plan does: derive overrides and broken reliance from BI-071's field model after each write; tell the originator once per pair; stale and tell the users of a changed value once per write; refuse a publish citing a changed value; stale an identity only on a reading change; hold quiet notices from waking an idle session for a minute.

Tried against it, and what was folded in:

- **A batch default overriding many lots.** One item per lot would flood the lead. Now one item per lineage and write, split into parts like any long revision (D2).
- **A Match decision.** It has no value of its own. Now its value is the linked Part's MPN and manufacturer, and a new-Part decision is no override (D1).
- **Keep and Confirm of a structured value.** The agent's packaging object and the operator's record form could differ in shape, making a confirmation an override and changing the reference. Both now compare in the record's form, mapped as BI-071's Keep option maps it (D1).
- **An identity override staled in the same write.** `tellPartChoice` stales Examine's identity before a later call could see the agent's MPN, so the override would be missed. The writer now calls the rule after applying its change and before its own stale rows (D8, task 5 regression).
- **The value a session read.** A reference cannot be turned back into a value, so the `value` change names only the new value and reference (D3, specs).
- **An operator editing without pause.** A pure quiet period could keep a session asleep indefinitely. A five-minute longest wait was added (D7, spec scenario).
- **The tool-result count.** Applying the quiet period inside `groupPendingInbox` would have hidden items from a running session's `pending_inbox`. The rule now applies only to wake decisions (D7, task 6).
- **A loop of republishes.** The lead republishing the same value after its notice forms the same pair and is not told again (D2, spec scenario, sequence invariant).
- **An override between a read and a publish.** Caught by the publish check under the capture lock, which every operator write also takes (D4, spec scenario).
- **A `/6` lineage.** `notifyRevision` drops the changes for earlier inputs. The rule now runs only for `/7` lots (D1).
- **The asker as originator.** It gets the `answer` and the override; recorded as intended (D2).

Not resolved by the plan, and left to implementation with a task: which lock the currentness entry points reached from media edits hold (task 5.1), whether preparation's first locked step holds the capture lock (task 9.1), the grants of the agent writer role for stale rows and inbox items on the facts publish path (task 5.1), and the model's cost per write (task 5.5).

### Adversarial pass after Mitch's decisions (2026-12-21)

What changed: NS-3 became an interim (reading and region still stale and release; count and same-item do not); NS-7 moved to `revalidate-stale-lots-in-session`; blocking questions and flags (D12); and, after NS-8 was revised, no new delivery path (D11) but a live check of steering with a conditional fix. The in-result delivery design drafted earlier that day was removed with its setting, columns, requirements and tasks; its pass is not kept, since none of it remains.

Tried against delivery by steering, and what was folded in:

- **An override arriving while a turn runs.** `deliveryLoop` polls every 500 ms and steers the item; Claude shows it after the next tool result, Codex at the next provider request (archived `bi-006-simplify-intake-entry`, "In-turn delivery"). Whether the agent acts on it was never checked on a real session: the live check's (a).
- **An item accepted as the turn ends.** Claude's CLI may accept a stdin message after the last tool result and then end the turn; settlement acknowledges the whole accepted prefix (`session-runner.service.ts:1471-1490`), so such an item could be lost. The live check's (b) finds out; task 13 keeps such items pending if so. A requirement states the intended behaviour now, which today's code meets if (b) shows the item is shown.
- **The end-of-turn quiet check against steered items.** Steered and accepted items are acknowledged just before the settle step's pending check, so that check never sees them and the quiet rule cannot delay them. Only items the turn never took are judged by it. If task 13 leaves accepted-but-unseen items pending, the quiet rule then applies to them, which is intended (D7).
- **A notice landing after the last tool call but not accepted.** It stays pending; the settle step applies the quiet rule; the sweep resumes the session after the period, and the opening tells it to call `read_inbox` (D7, spec scenario).
- **Double delivery between steering and resume.** Unchanged from today: an item steered in a turn that then fails is not acknowledged and is given again on resume, which is at-least-once as designed; agents are told to ignore item IDs already seen.
- **A group session.** Steering already gives each lane's items in order (`nextGroupDelivery`) and acknowledges per lane; task 13's fix, if needed, keeps that per-lane bookkeeping (`groupDelivery.accept`, `acknowledged()`).

Tried against responses (D12):

- **A flag raised by a group session, then the lot moves.** Flags are stored on the lot's own job lineage, so the lot's next session can withdraw them, not the group's lineage, which the lot leaves.
- **A flag after preparation.** Approval reads flags and blocking questions in its locked step and refuses a stale preparation (D12; task 3.1 confirms the lock).
- **An agent repeating a flag after each notice.** Deduped by lot, kind, fields and text against open and resolved flags; at most 8 open per lot.
- **A released lot with a blocking question.** The question is superseded with the attempt and stops blocking, as questions do today; the next session can ask again. A flag is not superseded.

Not resolved by the plan, left to implementation with a task: whether approval's locked step holds the capture lock a flag takes (task 3.1), and which signal marks a tool call as coming after an accepted steered item (task 13.1, only if needed).

### Coordinator's adversarial pass before review round 1 (2026-12-21)

Done by the coordinating session over the committed plan.

- **What the plan does.** It derives overrides and broken reliance from BI-071's field model after each write (D1 to D3), relies per value for the four facts (D4, D5), and makes count and same-item corrections leave the identity (D6). Notices settle before they wake an idle session (D7), are called from every writer with two backstops (D8), and are delivered by today's steering (D11). Told sessions can respond with blocking questions and flags (D12).
- **Event orders tried:**
  - an operator edit between a Research read and its publish: refused by D4 under the capture lock;
  - a lead republishing the overridden value, and then a different value: D9's pair rule;
  - a quiet item landing after a turn's last tool call: D7's settle check;
  - a steered item accepted as the turn ends: D11 and task 13;
  - a reading correction releasing a lot that has a blocking question: the question closes and stops blocking, while flags survive. Added as a design risk.
- **Found and fixed:**
  - Two leftovers of the removed in-result setting ("the new setting column", "follows BI-071's settings migration") are gone from design.md.
  - The BI-075 number is gone. `docs/openspec.md` now says never to allocate BI numbers (#1120), so the new change is named only by `revalidate-stale-lots-in-session`.

### Review round 1 (Opus subagent on `0024f747e`)

Scope and bar as the coordinator set them for this plan. Seven blocking findings and ten non-blocking; all were fixed in the plan.

| ID  | Finding                                                                                                                                            | Fix                                                                                                                                                                                                                                                                                                                          |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `value` items carry `proposal` changes, so "all changes are `override` or `value`" woke on every value item, and parts made it worse               | D7 decides the quiet class by key prefix `override:` / `value:`, parts included; task 6's table and the sequence invariant cover a value item with proposal changes and a proposal-only part; spec scenario "A value notice naming stale outputs"                                                                            |
| 2a  | `valueInForce` over current outputs dropped every value to none when a count correction staled the facts, then restored them on the same republish | D1: the value in force reads `lotFields` over the lot's latest outputs; BI-071's used value stays on current outputs, so a stale value is never used; risk added; task 9 case and the invariant "a reference changes only when its importable value does"; stage-pipeline scenario "A count correction, then the same facts" |
| 2b  | A second `valueNotices` call in one write reused `value:<write key>:<lineage>` and the append-once helper dropped its notice                       | Keys gain a per-transaction call ordinal (`<prefix>:<write key>:<call>:<lineage>`), within the 128-character key limit; D8's currentness rows removed, since staleness no longer changes a value in force                                                                                                                    |
| 3   | The lead could not flag or ask a blocking question                                                                                                 | D12: the lead may flag and block any live lot of its batch, as its `ask` already names any live lot; flags keep their raising lineage; `flag` is in the set of tools every `/7` session has; task 3 lead cases; spec requirements and "A suggestion" scenario fixed, "The lead blocks a lot" added                           |
| 4   | PR-C's BI-071 dependencies were missing; PR-A claimed issue codes "beside BI-071's"                                                                | PR-C needs BI-071 PR-B and PR-C (or draws its own flag rows); tasks 3 and 4 say why; the second pack migration starts from the other's text and digests; task 1 says the codes are plain strings (`ManualIssue.code`), added in task 3                                                                                       |
| 5   | D8 missed Research publishes and the amendment merge                                                                                               | D8 rows for Research's `publish` and `applyIdentityWork` / `applyAmendment`; task 5 RED cases and generator events                                                                                                                                                                                                           |
| 6   | The sealed brief's `values` entry had no state row                                                                                                 | Row added                                                                                                                                                                                                                                                                                                                    |
| 7   | proposal.md still said BI-068 reuses items in tool results                                                                                         | Clause deleted                                                                                                                                                                                                                                                                                                               |
| N1  | "At most one item per write" conflicted with parts, two kinds and the asker                                                                        | Spec and invariant reworded: one override item and one value item per lineage per call, apart from parts                                                                                                                                                                                                                     |
| N2  | A count correction woke every lot session                                                                                                          | D6: for a correction with no reading or region change, lot sessions are told only where their work went stale, with fields `['quantity']` and count wording; task 2 cases; stage-pipeline sentence and scenario                                                                                                              |
| N3  | The `fieldsSuperseded` skip covered any proposal naming the lot                                                                                    | Skips only proposals whose values name every changed field; callers that cannot say skip nothing; task 9 cases                                                                                                                                                                                                               |
| N4  | One cap for both flag kinds                                                                                                                        | 8 open suggestions and 8 open problems per lot; spec scenario; task 3 case                                                                                                                                                                                                                                                   |
| N5  | The backstop had no requirement                                                                                                                    | approval-preparation requirement "Preparation catches a value change no notice covered"                                                                                                                                                                                                                                      |
| N6  | Core flows missed review and capture edits                                                                                                         | `capture-edit-lots` and `review-lots-records` rows (their evidence files checked in the flow register)                                                                                                                                                                                                                       |
| N7  | 500→480→500→480 tells the lead only once                                                                                                           | Recorded as intended in D9                                                                                                                                                                                                                                                                                                   |
| N8  | The append-once helper missed part keys                                                                                                            | It looks for the key and `<key>:part1` (D2, task 5)                                                                                                                                                                                                                                                                          |
| N9  | The brief's Legacy ID line and `group-turn.service.ts` path                                                                                        | Line removed; path is `agents/session/group/group-turn.service.ts`                                                                                                                                                                                                                                                           |
| N10 | The estimate said seven PRs                                                                                                                        | Now "seven delivery PRs plus the archive PR (A to G, and Z)"                                                                                                                                                                                                                                                                 |

Pre-review impact check of the fixes:

- **Quiet class by key (1).** Readers of the wake rule, found by `grep -rn 'selectPendingLineages\|selectPendingGroups\|resumeOwed(\|groupNeedsWake(\|resumeWithdrawn(' intake-server/src --include='*.ts'` (tests excluded): `lot-delivery.service.ts:85,110,118,130` (the rule's home, applies); `session-runner.service.ts:569,981` (wake and withdrawal, apply); `session-execution.service.ts:84,165,175` (the sweep, applies); `session-reads.repository.ts:355,470` (sweep reads, apply); `continuation.service.ts:454,457,504,510` (the continuation view, newly found: it would have shown a settling session as owing nothing, so D7 and task 6 add a `notices_settling` wait, which task 1 adds to `SESSION_CONTINUATION_WAITS`). Pending counts, by `grep -rn 'pendingSessionInbox(\|groupPendingInbox('`: `handlers.service.ts:931-932` (tool results, does not apply), `lot-delivery.service.ts:90,119,147` (inside the wake functions, apply through them), `session-runner.service.ts:859-860` (`turnPending`, the first prompt's count, does not apply, now said in D7), `:1498-1499` (settle check, applies). The predicate reads `idempotency_key`, confirmed as `agent_session_inbox.idempotency_key` (`migrations/0018_agent_session_runtime.sql:94`, unique per lineage, at most 128 characters).
- **Value in force over latest outputs (2a).** Readers: `valueNotices` (both halves), the `values` brief entry (sealed and current), D4's publish check. BI-071's `lotFields` and `valueOutcome` are not built yet (`grep -rn 'lotFields\|valueOutcome' intake-server/src contracts/src frontend/src` finds nothing), so the split is stated in D1 for BI-071's implementation to keep: used values over current outputs, references over latest. Before: a stale write could change a reference; after: only a newer output or the operator can, so D8's "where in the write" ordering is no longer load-bearing and the currentness rows were removed (task 5.1 confirms no currentness entry point writes an output or capture value).
- **Call ordinal in keys (2b).** Sibling key builders, `grep -rn 'notifyRevision(' intake-server/src` and `currentness.service.ts:179` (parts as `<key>:part<n>`): the ordinal goes before the lineage, so parts still append after it; the append-once helper checks `<key>` and `<key>:part1` (N8). A retried write rolls back and repeats its calls in order, so it forms the same keys.
- **Lead flags (3).** `offered` in `agents/tools/server.ts:156-176`: `LEAD_ONLY`, `STAGE_LOT_ONLY`, `STAGE_ONLY`, `STAGE_RESEARCH_ONLY` and the image sets; `flag` goes in the set every `/7` session has (`STAGE_ONLY`), so the lead gets it; `ask`'s subject rule (`handlers.service.ts:3360-3369`) already lets the lead name any live lot, and `blocks_approval` follows it, refusing a Part or the batch. Withdrawal now reads the raising lineage, not the lot's job lineage.
- **PR-C dependencies (4).** Readers of the new issues: Review's material (`issue` in `review/model.ts:111`), preparation and approval; BI-071 PR-B adds the stale-preparation refusal they reuse. The pack rows: BI-071 PR-B and task 4 both replace Examine's; task 4 now says the later migration starts from the earlier's text and digests.
- **Research and merge writers (5).** Sites by `grep -rn 'applyIdentityWork(\|applyPendingIdentityWork('`: `identity-work.service.ts:562` (definition, applies), `:735,764` (the pending sweep calls `applyIdentityWork`, so it is covered), `session-worker-main.ts:590` (calls the sweep, covered). Research's `publish` shares the handler with Examine's.
- **Count correction notices (N2).** Callers of `observationCorrected`, by `grep -rn 'observationCorrected('`: `evidence-observations.service.ts:313,1011,1098`; all pass the reading, region, count and same-item fields D6 keys on, which task 2.1 confirms per caller.
- **The skip (N3).** Callers of `fieldsSuperseded`, by `grep -rn 'fieldsSuperseded('`: `evidence-observations.service.ts:966`, `capture.service.ts:1434,1487,1654`, `session-answers.service.ts:216,233`. Those that know the changed stock field (the capture edits and answers) pass it; any that cannot skip nothing, which is the conservative default.

What now runs before or after: the quiet rule still runs only in wake decisions, after the settle step's acknowledgement of steered items; `valueNotices` runs where today's notices run, before the stream head; the flag tool takes the capture lock through `withSession` with `capture: true` before the job lock, as `ask` does (`handlers.service.ts:3357`); the draft named `lockCaptureForAgentWrite`, which `ask` does not use, and this round corrected it.

### Coordinator's adversarial pass before review round 2 (2026-12-21)

Done by the coordinating session over the round 1 fixes.

- **Lead offered `flag`.** Confirmed in the code: `STAGE_ONLY` in `agents/tools/server.ts` is the set every `/7` session gets, and it already gives `read_guide` to the Examine lead. So adding `flag` there reaches the lead.
- **"Latest" outputs need an order.** Proposal IDs are random UUIDs, and `processing_message.sequence` is unique only within an attempt. D1 now orders by attempt number, then message sequence, as `proposals.repository.ts:151` does today. Each kind of a lot comes from one job, so the order is total. Fixed in D1.
- **Retries under per-call keys.** A retried write reruns the same calls in the same order. Its overrides are found by the told-pair read, and its value notices by the stale rows, so it appends nothing. Distinct per-call keys do not weaken that.
- **Stale records holding references.** Tried evidence removal and a regroup that stale the facts with no republish. The reference holds, BI-071 does not use the value, and nothing is imported from it. The design records this as a risk.

### Review round 2 (Opus subagent on `e6267d01e`)

The reviewer verified every round 1 fix. It found 1 blocking and 5 non-blocking findings, all fixed by the coordinator.

- **B1. "Latest outputs" is not ordered across Research's group attempts.**
  - **Cause:** a group attempt belongs to its anchor lot's job, and attempt numbers are unique only per job. The "latest" read also had no identity-revision bound. A lot released and claimed into a group with another anchor could keep an older manufacturer as the agent's value, losing an override notice or telling a wrong pair.
  - **Fix:** "latest" now applies only to the four facts fields, which come only from the lead's job. MPN and manufacturer are read over current outputs, before the write's own stale rows (D1, D8). Task 5 adds the re-anchored group case.
- **N1:** BI-068's reuse note now says the wake rule decides by key prefix.
- **N2:** the write key is a fresh UUID per transaction, so a Research publish and the later merge of its amendment never share keys. Task 5 adds that case.
- **N3:**
  - The flag invariant now covers open and resolved rows.
  - A resolved problem raised again stays resolved.
  - A withdrawn one raised again adds a row.
- **N4:** added the scenario "Processing shows a session waiting for notices to settle".
- **N5:**
  - Risk wording fixed: 8 flags of each kind.
  - The lead's blocking question survives a release.

**Impact check of the fixes:**

- **Search:** `grep -n "latest" design.md tasks.md specs/*/spec.md`.
  - D1, D8, task 5's outcome and RED list, and the stale-record risk were updated.
  - The D9 "count correction, then the same republish" bullet concerns facts only, so it still holds.
  - The invariant "a reference changes only when its importable value in force does" concerns facts, so it still holds.
- **Currentness entry points:** removing an agent MPN or manufacturer by staleness never creates an override and changes no reference (NS-1). So those entry points still need no call (D8).
- **Order in the write:** `valueNotices` now runs before the writer's own stale rows, which is the order round 0 had. Facts are not affected by the order.

### Review round 3 (Opus subagent on `3a788449b`)

The reviewer verified every round 2 fix. It found 2 blocking and 2 non-blocking findings.

- **B1. Staleness can expose a lower-precedence agent value.**
  - **How:** once Research's catalogue manufacturer goes stale after the operator's Match decision, the lead's manufacturer is in force and differs from the operator's. Nothing tells the lead, which breaks D8's claim and the sequence invariant.
  - **Same class as round 2's B1:** which agent value is in force as staleness changes outputs. Following the review-loop rule, the plan now states one rule instead of patching the case (D8, "The rule for overrides"):
    - Overrides are judged only at writer calls and at preparation, against the value in force before that write's own stale rows.
    - Staleness never sends one.
    - An exposed override is told at the lot's next writer call or at preparation, always before approval.
  - The invariant is restated to hold after every writer call and preparation. The late telling is a deferred limit, recorded in risks, here and in the PR body.
  - The preparation backstop's override half moves to task 5 (PR-D), and a scenario is added.
- **B2. The override requirement made "keeps its currentness" universal.** It is now scoped:
  - the four facts keep their currentness;
  - an MPN or manufacturer edit stales Examine's identity as before;
  - a Match decision leaves it current.
- **N1. Match batch answers.** D8's Match row now names `applyAnswers`, reached by single and batch answers. Match commits with `tell: false`, so the call sits after the bindings. Task 5 adds a batch case.
- **N2. Backstop override half.** It now has a scenario ("An override no writer told") and ships with task 5.

**Impact check:**

- **Search:** `grep -n "backstop\|override half\|keep its currentness" design.md tasks.md specs/*/spec.md`.
  - D8's backstop bullet, task 5.3 and task 9.3 were checked. Task 9.3 still builds the reliance half, and the override half is now task 5's.
  - The approval-preparation requirement and scenarios were updated.
  - The processing-agent-sessions requirement was scoped.
- **Ordering inside `valueNotices`:** the override half runs first, then the stale rows. This is consistent with "before the write's own stale rows".

### Review round 4 (Opus subagent on `322f8e353`)

The reviewer verified round 3's fixes, but found 1 blocking and 5 non-blocking findings.

- **B1. The invariant checked the state after a call; the rule judged before its stale rows.**
  - **How:** a write's own stale rows can expose a lower-precedence agent value within the same call. One example is a quantity edit staling Research's catalogue choice after a Match decision.
  - **Pattern:** this is the third round in this class. So the class is now closed by design, not by rewording. Each writer calls `valueNotices` before and after its own stale rows, and each call runs the override half before and after its reliance stale rows, into one item. An override the write hides and one it exposes are both told in the write.
  - **What remains:** only staleness from entry points no writer reaches (evidence removal, regroup, a removed observation) is told late, at the next writer or at preparation. The deferred limit is narrowed to that.
  - **Changed:** the invariant now holds in both states. The spec requirement is reworded, and a new scenario "A write exposes a manufacturer" is added.
- **N1:** task 5's and 9's Acceptance now cite the new requirements.
- **N2:** task 5 now names `applyAnswers` and the preparation call.
- **N3:** the proposal's caller list is corrected, and its cost measurement now points to task 5.4.
- **N4:** the Match call sits after `settleAnswer`'s records and before `scope.publish()`.
- **N5:** task 5.1 now confirms the told-pair read's lock for preparation and the amendment merge.

**Impact check:**

- **Search:** `grep -n "before that write's own stale rows\|told late\|at the next writer" design.md specs/*/spec.md tasks.md notes.md`. Updated in D8, risks, the spec requirement and its scenario, task 5's outcome and RED list, and open items.
- **"One override item per lineage per call":** still holds, because both passes of a call collect into one item. A writer now makes two calls, with distinct ordinals.

### Review round 5 (Opus subagent on `3be2d28f2`)

The reviewer found 2 blocking and 5 non-blocking findings, all fixed.

- **B1. Round 4's before-and-after rule never reached the implementation steps.** Task 5.3 now calls `valueNotices` twice per writer, with two override passes per call. Task 9.3 places the reliance half between the passes. Task 9 adds a RED case: a quantity edit staling a values-naming Research catalogue output after a Match decision, which tells the lead in that write.
  - **Why the round 4 impact check missed it:** it searched for the old wording, not for the steps that implement the rule. This round searched `grep -n "valueNotices" tasks.md`, and checked every match against D8.
- **B2. A same-item mark can move the operator's quantity.** It does so when the operator's quantity equalled the old count (`capture.service.ts:765-779`, confirmed). It is now an operator value change, judged in the write like any edit:
  - D3 tells the Research outputs that use the quantity;
  - the lead gets an override, which is accepted because D6 already asks it to republish.
  - Updated: D1, D9, the invariant, a stage-pipeline scenario, and RED cases in tasks 5 and 9.
- **N1:** Match's call after `settleAnswer` cannot tell an override of Research work the settlement ended. Research gets the `match` item instead. This is recorded as an exception in D8 and the invariant, and task 5.1 confirms it.
- **N2:** the deferred limit is narrowed. Operator observation edits run inside `edit`, and the second call tells their exposures. Only staleness that no writer call follows (evidence removal outside a capture command) is late. Task 5.1 confirms the scope and where evidence removal runs.
- **N3:** within a call, the second pass drops the first pass's pairs in memory.
- **N4:** D1's rejected alternative is reworded.
- **N5:** the proposal now states the before-and-after judging.

### Review round 6 (Opus subagent on `3482c4d6f`)

The reviewer found 1 blocking and 6 non-blocking findings, all fixed.

- **B1. Round 5's Match exception contradicted the spec and misread `queue.service.ts`.** It was not needed: `settleAnswer` records the decision (`answers.service.ts:443-453`, confirmed) before `settleOutcomeStages` (`:456`) ends or requeues work. Match now makes its first call between those two steps, and its second before `scope.publish()`. The exception is gone from D8 and the invariant. Task 5 adds a skip-or-requeue case.
- **N1:** the same-item scenario moved to "A changed value stales the outputs that used it", which task 9 (PR-E) accepts, so PR-B is no longer held to it.
- **N2:** the same-item branch calls `fieldsSuperseded` with the field `quantity` when it moves the quantity. Task 9 adds a case for it.
- **N3:** D8's scope now includes observation-set changes. The first call already sees observation edits' stale rows.
- **N4:** the deferred limit now reads "staleness from a command that is not a D8 writer (evidence removal)".
- **N5:** round 5's B2 siblings were searched with `grep -n "select(lotId, 'quantity'\|followItemCountEstimate" intake-server/src/capture`. The search found the same-item branch and `followItemCountEstimate`. Task 1.1 confirms which of them BI-071's accepted estimate reads.
- **N6:** the second call sits after Match's `afterEdit` and just before `locked.publish()`. (Round 7 corrected this: `afterEdit` does change field-model inputs, through `recordOperatorChoice` and the identity corrections, and the second call covers them.)

### Review round 7 (Opus subagent on `a4127da48`)

No blocking findings, so the review loop stops here. All 8 non-blocking findings are batch-fixed:

1. **A Match decision unpins a `research/1` manufacturer.** It does so through the outcome pin, before Match's first call. D8 now says so: Research learns of the decision from its `match` item. Task 5's case now uses an amendment's manufacturer, and adds a catalogue-choice case that tells the lead.
2. **Task 1.1** now confirms which estimate BI-071's accepted estimate reads.
3. **The N6 note is corrected.** `afterEdit` does change inputs, and D8's Match row names the operator's Part choice in `edit`.
4. **Match's second call** is unconditional: after the settle loop and before the `if (changed)` block.
5. **Write key and call ordinal** now live in the `transaction()` scope. Task 5 adds a pooled-client case.
6. **Task 9's scope and step 9.3** name the same-item branch's `fieldsSuperseded` call.
7. **D8 states that approval's refusal rolls back the backstop's writes,** and that the next preparation writes them again.
8. **The history wording issue** is filed as #1129.

## Implementation (PR-A)

### What task 1.1 found (2026-12-22)

- **`lotFields`** (`contracts/src/lot-fields.ts`) reads only current outputs: `lotOutput` and `currentOutput` keep entries with `current` set. D1's "latest `examine-facts/1`, current or stale" is therefore not something `lotFields` gives by itself. Whoever builds the model for `valueNotices` and the `values` entry (tasks 5 and 9) must pass a Processing read in which the lot's latest facts record counts as current. The contract function takes the field it is given and does not choose.
- **The selected agent value** for each of the six fields is the `LotField` whose `key` is the field's name. Research's catalogue choice, when Review does not choose it, is placed under `research_mpn` and `research_manufacturer` as shown-only and is not the selected value; `valueInForce` refuses a field under another key.
- **BI-071's operator-state input** is not a value. `LotField.operator` is a boolean worked out inside `lotFields` (`quantityGiven`, `decidedStockFact`, `operatorIdentity`). For MPN and manufacturer it is true on any Match decision, a new-Part decision included, while D1 says a new-Part decision leaves the agent's value in force. So `valueInForce` takes the operator's value as a separate input and does not read `LotField.operator`. `operatorFactValue` reads the four facts' operator values from Capture by BI-071's rule (`quantityGiven`, `decided`). The operator's MPN and manufacturer (a Part spec, a draft's name, a Match decision's Part) are left to task 5's caller, which has the catalogue and Match reads.
- **`canonicalRecord`** is in `contracts/src/json.ts`, which the contracts README keeps server-only, and `valueInForce` sits in the browser-safe barrel beside `lotFields`. `valueRef` and `overridePair` therefore use `keySortedJson` and `sha256Hex`, the encoding BI-071's `fieldBasis` uses. For these values (strings, plain objects, null, no numbers) the bytes are the same as `canonicalRecord`'s; the tests pin the bytes with Node's SHA-256 over hand-written JSON.
- **Exhaustive readers of `RevisionChange` and `BriefEntry`.**
  - `grep -rn "case 'lot_left'\|case 'facts'"` over `contracts/src`, `intake-server/src`, `intake-server/tests` and `frontend/src` found two matches. `intake-server/src/processing/brief/brief-removal.service.ts:79` (`deliverable`, a switch over `BriefEntry`) applies. `intake-server/tests/processing/facts-identity-sequence.integration.test.ts:249` does not: it switches over the test's own event kinds.
  - After the kinds were added, `pnpm typecheck` failed only in `brief-removal.service.ts` (TS2366, a missing return), and `pnpm lint:readability`, which runs the exhaustive-switch rule over `frontend/src`, `intake-server/src`, `contracts/src`, `media-decoder/src` and `test-kit/src`, found nothing else.
  - No exhaustive `switch` over `RevisionChange` exists. Its readers branch on single kinds and pass over the rest: `processing/currentness.service.ts:214,221`, `agents/session/synthetic-turn.ts:183,478` and `agents/session/synthetic-lead/synthetic-lead.ts:823,830`.
  - `frontend/src/processing/brief-view.ts` groups entries with `ofKind` and is not exhaustive, so it builds unchanged and leaves `values` entries out until task 9 lists them (D5).
- **The capture estimate after a same-item mark** (D9). BI-071's accepted estimate is the facts record's quantity, but only while it equals the capture estimate: `factFields` places an agent lot's quantity only when `estimateShown`, and `lotEstimate` (`contracts/src/records-proposed.ts:849`) gives `current` only when the current facts value equals `lot.estimated_quantity`. `followItemCountEstimate` (`intake-server/src/capture/evidence-observations.service.ts:1028`) moves `estimated_quantity` without a new facts record, so the facts quantity is then `withdrawn` and `lotFields` places no agent quantity. The two can't disagree: Review shows no estimate rather than a different one. But for an agent lot inheriting its estimate, a same-item mark that moves the estimate removes the agent quantity from the model until the lead republishes. Read through `lotFields`, the quantity in force would then fall to none and its reference would change, which D1's "latest facts" reading and D9's invariant ("a same-item correction that leaves the operator's quantity as it was leaves every reference as it was") rule out. This is an open item for tasks 5 and 9 (below); PR-A's function only takes the field it is given.

### Readings chosen where the design left a shape open

- **`valueInForce`'s input** is `{ field, agent, operator }`: the `lotFields` field for that key (or none), and the operator's value in the record's form with how it came (`edit`, `answer`, `match`). A new-Part Match decision is its own operator state (`{ via: 'match', decision: 'new_part' }`), so the agent's value stays in force (D1).
- **The record's form.** Quantity and MPN are their text. Packaging, date code and condition are what `stockFactConfirm` (Review's Keep) sets; when Keep is blocked, the agent's value as given. A manufacturer is the name the agent wrote, `{ name }`, or `{ company_pk }` for a company it chose. (PR-A resolved a name to an observed company; PR-D's review found that told an agent a name it never gave.) Companies compare by key only, so the operator choosing the same company through another observation is not an override. "Could not determine" is `{ unknown: true }`.
- **`operatorFactValue`** follows BI-071 exactly, including a lot quantity left `unset`, which `quantityGiven` counts as given; it is read as `{ cleared: true }`. Only a set stock default counts when inherited, as `decided` reads it.
- **`overridePair`** is the SHA-256 of `{ agent, operator }` with sorted keys. **`valueOverride`**, D1's override condition, is in the module beside `valueInForce`, so task 5 and the sequence test use one rule.
- **The field-to-coarse-field mapping** is `coarseField`. `LOT_VALUE_FIELDS` and `RELIED_VALUE_FIELDS` live in `processing.ts`, beside `ProcessingField`, so `sessions.ts` and `brief.ts` use them without an import cycle.
- **`flag`'s arguments are one object**, with `kind`, `lot_id`, `fields` and `text` to raise and `withdraw` to withdraw, all optional. A union at the top of a tool's input schema is refused by providers (Anthropic's tool `input_schema` must be an object without a top-level `anyOf`), and `contractSchema` (`agents/tools/server.ts`) hands the contract's schema to the agent as it is. The handler (task 3) refuses any other mix. The schema still refuses long or blank text, an empty `fields` list and other kinds.
- **`flag`'s result** is `flag` on `SessionToolResult`: the flag as it stands (`id`, `kind`, `lot_id`, `fields`, `text`, `state`), with `created` false when the call returned an existing flag or withdrew one.
- **`override` values** are display text, or null when there is none to show (cleared, or not determined). The server words them in task 5.
- **The `values` brief entry** is one entry per lot with exactly four values, in the order quantity, packaging, date code, condition (a `prefixItems` tuple, so each field is there once). Each has `field`, `value` (typed per field, `{ cleared }`, `{ unknown }` or null), `from` (`operator`, or `agent` with stage `examine` and its proposal, or null; the four facts come only from `examine-facts/1`), `used` (BI-071's `ValueUse`) and `ref`. Each slot is one of four branches that keep the three in step with BI-071's rule: nothing (`null`, `null`, `blank`); the operator's value in its Capture schema (`Quantity`, `StockPackaging`, `StockBatch`, `StockCondition`), cleared or unknown (always `accepted`); Examine's typed value (`accepted`, `provisional` or `held`, or `blank` when its record is stale or withdrawn, D1); Examine's undetermined `{ unknown }` (`held` or `blank`). Examine's packaging accepts an unread seal (`unknown`), its typed form when Keep can't confirm it. **Accepted looseness:** the schema takes `accepted` for an Examine value Keep can't confirm, though BI-071's rule makes that value `provisional` (`edit_refuses`) or `held`. The server derives `used` with `valueOutcome`, so the schema does not repeat the rule. The tuple is written as `prefixItems` rather than `Type.Tuple`, which emits draft-07's array `items` that strict 2020 AJV refuses. Its TypeScript type stays a list of the four value shapes: typed as a tuple, the frontend's `ProcessingClient` no longer accepted the client's brief type (`frontend/src/App.tsx:532`), while the generated client's tuple is assignable to the list. The generated client (`openapi-fetch`'s `Readable`) also drops a property whose only type is null, so in that type a blank slot's `value` and `from` are optional; the schema still requires both.
- **`relies_on.values`** holds one to four `{ lot_id, field, ref }`, with `uniqueItems`. D4's checks that each entry names the output's own lot and a current reference, with `uniqueItems`, already refuse two entries for one lot and field: two such entries either repeat each other or differ only in `ref`, and only one `ref` can be current. Task 9 needs no separate duplicate check.
- **`notices_settling`** reads "the notices of the operator's recent changes settle", with a straight apostrophe like its siblings, so a queued session says "The queued session continues once the notices of the operator's recent changes settle."
- **`blocks_approval` is a boolean**, with `false` the same as leaving it out. This departs from D12's literal `true`: models send `false` explicitly, and refusing it would cost a correctable retry for a question that never meant to block. Task 3 stores `false` as not blocking.
- **`brief-removal`** passes a `values` entry through unchanged, as the task's no-op. A values entry names a facts proposal, never evidence. D5 asks for it to be treated as the `facts` entry; task 9, which first builds the entry, decides whether that needs more than the whole-entry `namesRemoved` check that already runs.
- **The issue codes** `question_unanswered` and `agent_problem_open` need no contract change, as task 1 says; task 3 adds them.
- **No fixture builders.** `@invimport/contracts/testing` gains none for notices or the `values` entry (Mitch, 2026-12-23; see review round 4). Tasks 5 and 9 build theirs through the real `lotFields`.
- **Generated files.** `contracts/generated/openapi.json` and `api.d.ts` grow by about 13,800 lines, because brief entries and revision changes are inlined wherever they appear.

### Coordinator's adversarial pass before review (PR-A)

**What was tried:**

- Agent quantity text against the operator's quantity. Both are the canonical `Quantity` string, so confirming the agent's count is no override.
- The packaging and text limits in the brief against Examine's `packagingFound` and `stageText`. They match at 256 characters.
- `blocks_approval` on a `/2` ask, and `false` on a `/7` ask. Both are refused and tested. (superseded by round 1's N3)
- `valueRef` across reordered keys, and its independence from who gave the value.
- The inherited-default cases for each stock fact and for quantity.

**What was found and fixed:**

- **The "operator gave it" rule was written twice.** `value-in-force.ts` had its own selection reader beside `decided` in `records-stock.ts`, and its own quantity reader beside `quantityGiven` in `lot-fields.ts`. Both rules now live in `records-stock.ts`:
  - `heldSelection` is the decided selection, with cleared and unknown kept apart. `decided` is its text form.
  - `heldQuantity` is the operator's quantity. `quantityGiven` and `operatorFactValue` both read it.
- **Behaviour is unchanged.** `quantityGiven` was true for a non-inherit lot quantity, and for an inherit lot made by the operator whose default is neither unset nor inherit. `heldQuantity` gives a value in exactly those cases.
- **Gates re-run after the fold:** contracts tests, typecheck, `lint:readability`, `lint:unused`, `contracts:check`. All pass.

### Review round 1 (Opus subagent on `b3cb79b32`)

One blocking and seven non-blocking findings, all fixed in place.

| ID | Finding                                                                                                                                                                                                                      | Fix                                                                                                                                                                                                                                             |
| -- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 | `valueChange` and `overrideChange` in `contracts/src/testing/notices.ts` hashed display text, while D1 computes `ref` and `pair` over the record form; they differ for packaging, condition, manufacturer and a null display | Both take record values and derive the text from Review's wording; a case per field in `notices.test.ts` compares `ref` with `valueRef` of `valueInForce`'s value and `pair` with `valueOverride`'s. Reintroducing text hashing fails two cases |
| N1 | `BriefValuesEntry.values` let a field repeat or the order vary                                                                                                                                                               | A `prefixItems` tuple of `LOT_VALUE_SCHEMAS` in `RELIED_VALUE_FIELDS` order; refusals for a repeated field and for a wrong order, beside a valid control                                                                                        |
| N2 | `from.stage` allowed `research`, though the four facts come only from `examine-facts/1`                                                                                                                                      | `stage` is the literal `examine`; the Research-sourced case is now a refusal                                                                                                                                                                    |
| N3 | `blocks_approval: false` was refused, and models send it                                                                                                                                                                     | `Type.Boolean()`, false meaning absent; a departure from D12's literal `true`, recorded in the readings and in task 3                                                                                                                           |
| N4 | Task 9 had no refusal for `relies_on.values` outside `/7`                                                                                                                                                                    | Added to task 9's RED list                                                                                                                                                                                                                      |
| N5 | The notes didn't say whether task 9 needs a duplicate check                                                                                                                                                                  | The `relies_on.values` reading now says D4's own-lot and current-reference checks with `uniqueItems` already refuse duplicates                                                                                                                  |
| N6 | An explicitly `unset` operator lot quantity is the operator value `{ cleared: true }`, which an override would word as "(none)"                                                                                              | Open item for task 5                                                                                                                                                                                                                            |
| N7 | `notices_settling`'s words used a curly apostrophe                                                                                                                                                                           | Straight, like its siblings; the test follows                                                                                                                                                                                                   |

**Impact check of the fixes**, by `grep -rn` over `contracts/src`, `intake-server/src`, `intake-server/tests`, `frontend/src` and `e2e`:

- `overrideChange\|valueChange(` and `lotValues(`: only `contracts/src/testing/notices.ts`, its test `notices.test.ts`, the `testing/index.ts` export and the `ids.ts` comment. No other package uses the builders yet, so the signature change has no other caller.
- `BriefValuesEntry\|LOT_VALUE_SCHEMAS`: `contracts/src/brief.ts` and `contracts/src/testing/notices.ts` only. No server code builds a values entry yet; the generated files were regenerated.
- `blocks_approval`: `contracts/src/sessions.ts` and its contract test only. The ask handler reads no new field until task 3. (Wrong: the handler spreads the validated arguments into the sealed question, and the tool server publishes the whole schema. See round 5.)
- `notices_settling\|continuationWaitWords`: `contracts/src/session-continuation.ts`, its test, and `frontend/src/processing/continuation.ts:5,72`, which shows the words as given. No server sends the wait until task 6.
- Siblings of the apostrophe fix: the other `WAIT_WORDS` already use straight apostrophes.

### Review round 2 (Opus subagent on `4894a703b`)

Round 2 confirmed every round 1 fix and found three blocking and four non-blocking findings. The three blocking findings are the same class as round 1's B1: a builder or schema accepted a state no server produces. Two rounds in a row found that class, so it is fixed by design rather than case by case.

*Superseded for the builders by the decision in review round 4, which removed them; kept as history.*

**The rule.** The notice builders are derived from the rule functions the server will call; they take no free-form values. `overrideChange` takes a `ValueInput` and calls `valueOverride`, refusing by name when it returns null. `valueChange` takes a `ValueInput` and names `valueRef(lot, field, valueInForce(input).value)`. `lotValues` builds each slot from `valueInForce` plus a `used`. Every input passes one check, `checkedInput`: the agent side against Examine's schemas (and Review's Confirm for a stock fact, as `lotFields` places it), the operator side against Capture's, with `via: 'match'` only for MPN and manufacturer. So equal values, and a value in the wrong form for its field, cannot be built. The value forms come only from `agentValue` and Capture's readers.

| ID | Finding                                                                                                                                                                                        | Fix                                                                                                                                                                                    |
| -- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 | `overrideChange` built an override whose two values were equal                                                                                                                                 | Built only through `valueOverride`, so equal values are a named refusal; cases for quantity `480` on both sides and for packaging with reordered keys                                  |
| B2 | The builders took any `RecordValue` for any field, such as quantity `5,000`, seal `bogus`, an agent `{ cleared }`, `via: 'match'` for quantity, or `{ name }` as packaging (a raw `TypeError`) | `checkedInput` and the thin `agentField` and `operatorValue`; each case is a named refusal. `valueRef` takes only a `ReliedField`, since NS-1 gives MPN and manufacturer no references |
| B3 | A `BriefValuesEntry` slot accepted a `value`, `from` and `used` that disagree                                                                                                                  | Four branches per slot (see the values-entry reading); a test of each branch's control and of eight disagreeing slots                                                                  |
| N1 | `safePath` named no field inside a `prefixItems` slot                                                                                                                                          | It descends into the slot's own schema; new colocated `validation-issues.test.ts`, whose gap entry is removed. Reverting the descent fails it                                          |
| N2 | `displayText` worded any company observation, not only one mapped as a manufacturer                                                                                                            | It requires `mapping.manufacturer`, as `observedManufacturer` does; task 5 gains an item to replace `displayText` with the server's wording function, shared from contracts            |
| N3 | The PR-A adversarial pass still said `blocks_approval: false` is refused                                                                                                                       | Marked superseded by round 1's N3                                                                                                                                                      |
| N4 | `valueRef` took any `ValueField`                                                                                                                                                               | Covered by B2                                                                                                                                                                          |

**BI-071's `used`, checked before writing B3's branches** (`contracts/src/value-outcome.ts`, `contracts/src/lot-fields.ts`):

- An operator-given field is always `accepted`.
- `blank` is not only for no value. An undetermined Examine value whose field doesn't matter is `blank` from the agent, so the undetermined branch allows `held` or `blank`.
- `shown` arises only for `shownOnly` fields. `factFields` never marks the four facts `shownOnly`, so Examine's typed branch is `accepted`, `provisional` or `held`, narrower than the brief's `VALUE_USES`.
- A determined Examine value is never `blank` while its record is current; it is `blank` when the value in force comes from a stale or withdrawn record (D1). Round 3 corrected this line.

**Mutation checks.** Each was made on a backup copy, run, and restored from the backup:

- Skipping `checkedInput` fails the refusals test.
- Allowing `via: 'match'` for a stock fact fails it.
- Reverting `safePath`'s descent fails `validation-issues.test.ts`.

**Impact check**, by `grep -rn` over the repository outside `node_modules`:

- `valueRef(`: `value-in-force.ts`, its test (every call names a relied field) and `testing/notices.ts`. Narrowing it to `ReliedField` breaks no caller.
- `overrideChange\|valueChange(\|lotValues(\|agentField\|operatorValue(`: only `contracts/src/testing/notices.ts`, its test, the `testing/index.ts` export and the `ids.ts` comment. `lotValues` in `records-projection.ts:1518` is an unrelated local.
- `LOT_VALUE_SCHEMAS\|BriefValuesEntry`: `brief.ts` and `testing/notices.ts`. The generated files were regenerated, and the frontend build and typecheck pass.
- `safePath` and `copyValidationIssues`:
  - These are read by `validationIssues` in `index.ts` and by `checkedPart`.
  - The descent changes only paths under a schema with `prefixItems`. `BriefValuesEntry` is the only one, found by `grep -rn prefixItems contracts/src`.
  - Paths elsewhere are unchanged, as the deep validation-equivalence test confirms.
- Siblings of the class: `grep -rln RecordValue contracts/src/testing/` finds only `notices.ts`, so no other builder takes a record value. `grep -rn prefixItems contracts/src` finds only `brief.ts`, `validation-issues.ts` and `validation-schemas.ts`; the last already lists `prefixItems` among its schema keywords.

**Departures from the brief.**

- `overrideChange` takes `proposal_id` from the agent field and `via` from the operator value, rather than as separate options, so neither can disagree with the input.
- `valueChange` takes a `ValueInput`, not a `ValueInForce`, so its value passes the same check.
- Examine's typed branch is narrower than `VALUE_USES`, as found above.
- Task 5's new item is 5.4. The cost measurement is now 5.5 and verification is 5.6, and their references in the design, proposal and these notes are updated.

### Review round 3 (Opus subagent on `785e852e2`)

Round 3 confirmed round 2's fixes and found one blocking and six non-blocking findings.

*Superseded for the builders by the decision in review round 4, which removed them; kept as history.*

**The class rule, extended.** Every part of a built entry comes from a rule function, not only its values and references. A brief slot's `used` now comes from BI-071's `valueOutcome` under the batch's decision settings, or `blank` for Examine's value from a stale or withdrawn record (D1). The operator side is checked against `OperatorValue`'s closed union before anything else.

**The class across rounds.** Rounds 1, 2 and 3 each found the brief schema or the builders disagreeing with states the server produces:

- round 1: hashed text;
- round 2: free record values and loose slots;
- round 3: a slot schema stricter than D1, and a free `used`.

What closes it:

- the builders take no free value, reference or use;
- each part is worked out by `valueInForce`, `valueOverride`, `valueRef` or `valueOutcome`;
- each side passes one check against Examine's and Capture's schemas;
- the slot schema's branches are tested against those rule outputs, including the stale case.

| ID | Finding                                                                                                                                                                                                    | Fix                                                                                                                                                                                                                                                                                                                                                                             |
| -- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 | The Examine typed branch refused `used: 'blank'`, which D1 gives a value in force from a stale record (a count or same-item correction, D6) or an estimate `estimateShown` withdraws (`lot-fields.ts:767`) | `blank` allowed in that branch, `shown` still refused; the contract test's refusal is now a valid control citing D1; a `lotValues` stale case; the notes line on BI-071's `used` corrected                                                                                                                                                                                      |
| N1 | `checkedOperator` returned before checking when `decision` was present                                                                                                                                     | Checked first against the closed union `{ via, value }` or `{ via: 'match', decision: 'new_part' }`; refusals for `{ via: 'edit', value: '5,000', decision: 'new_part' }` on quantity and `{ via: 'edit', decision: 'new_part' }` on MPN                                                                                                                                        |
| N2 | A Match decision could give a drafted manufacturer name                                                                                                                                                    | Under `via: 'match'` the manufacturer must be `{ company_pk }`; refusal case added                                                                                                                                                                                                                                                                                              |
| N3 | `lotValues` took `used` as a free input                                                                                                                                                                    | The `used` option is removed. The builder takes `settings` (the defaults unless given) and a per-slot `stale` flag. `used` is `valueOutcome`'s for Examine's field, told whether the operator gave it. It is rule 1's `accepted` for the operator's value with no Examine field, and `blank` for no value or a stale Examine value. `stale` without an Examine value is refused |
| N4 | An override can show null on both sides (`{ unknown }` against `{ cleared }`)                                                                                                                              | Open item for task 5, beside the unset quantity                                                                                                                                                                                                                                                                                                                                 |
| N5 | The blank slot's TS type makes `value` and `from` optional                                                                                                                                                 | Task 9 builds each brief slot through the schema check                                                                                                                                                                                                                                                                                                                          |
| N6 | `LotValuesOptions` slot objects were open                                                                                                                                                                  | Closed with `additionalProperties: false`                                                                                                                                                                                                                                                                                                                                       |

**Mutation checks.** Each was made on a backup copy, run, and restored from the backup:

- Dropping the closed-union check fails the refusals test.
- Dropping the Match manufacturer check fails it.
- Ignoring `stale` fails the `lotValues` test.

**Impact check**, by `grep -rn` over the repository outside `node_modules`:

- `lotValues(`: only `contracts/src/testing/notices.ts` and its test, in `contracts`, `frontend` and `intake-server`.
- `used:` in the builders' tests is gone from every `lotValues` call, so no caller passes the removed option.
- `checkedOperator`: `checkedInput` and `operatorValue`, both in `notices.ts`.
- `LOT_VALUE_SCHEMAS\|BriefValuesEntry`: `brief.ts` and `testing/notices.ts`. The generated files were regenerated.
- `valueOutcome(`: `value-outcome.ts`, `value-outcome.test.ts`, `lot-fields.contract.test.ts`, `value-in-force.test.ts`, and now `testing/notices.ts`, which calls it without changing it.

### Review round 4 (Opus subagent on `108384c77`)

Two blocking and four non-blocking findings. Both blocking findings are the class of rounds 1 to 3 again, in the fixture builders:

- **B1:** `agentField` set `editable` from `determined` and left `notImportable` empty, where `lotFields` marks a value Keep can't confirm `edit_refuses`.
- **B2:** `stale` was given per slot, though staleness belongs to the whole facts record.

**Decision (Mitch, 2026-12-23): remove the builders from PR-A.** They copied by hand what `lotFields` builds, so each round found another difference. Tasks 5 and 9 build their fixtures by running the real `lotFields` on schema-checked Capture and Examine inputs (tasks 5.2 and 9.2).

**Removed:** `contracts/src/testing/notices.ts` and its test, their export in `testing/index.ts`, `TEST_IDS.proposal`, and two exports nothing else reads: `VALUE_USES` (`ValueUse` is a plain union again) and `LOT_VALUE_SCHEMAS` (now private to `brief.ts`).

**Moved to `value-in-force.test.ts`**, because no other test covered them. The first two run the real `lotFields` and `operatorFactValue`:

- an override of each of the four facts is compared in the record's form;
- a packaging with its keys in another order is no override, beside a different seal that is one;
- none, cleared and unknown give three references;
- a stock selection left `unset` gives nothing, even over a set default.

The other cases tested only the builders, or rules `value-in-force.test.ts` and the brief contract test already cover.

**The non-blocking findings:**

- **The operator branch of the `values` entry** took values Capture cannot hold. It now uses each field's own Capture schema. Refusals beside valid controls: a condition outside the list, a packaging kind of 51 characters, an operator seal of `unknown`, and a batch of 101 characters. `operatorFactValue` returns a Capture selection's value unchanged, so every value it can give passes; a test runs every condition, every seal, the longest texts, cleared and unknown through both.
- **The typed Examine branch** takes `accepted` for a value Keep can't confirm. Accepted looseness, recorded in the `values` entry reading above.
- **Two builder-only findings** (`checkedAgent` did not check the step; `agentField` always gave the Examine step) went away with the builders.

**Mutation checks**, each restored from a backup: comparing an override's values without sorting keys fails the key-order case, and giving the operator branch Examine's typed schema fails the new refusals.

**Impact check**, by `grep -rnE` over `contracts`, `frontend/src`, `intake-server/src`, `intake-server/tests`, `test-kit`, `tooling`, `e2e` and `docs`:

- `overrideChange|lotValues\(|valueChange\(|agentField|operatorValue\(|testing/notices|TEST_IDS\.proposal|VALUE_USES`: no match is left.
- `LOT_VALUE_SCHEMAS`: `brief.ts` only.
- `BriefValuesEntry`: `brief.ts` and the generated files, which were regenerated. No server code builds the entry until task 9.
- `StockPackaging|StockBatch|StockCondition` are read by the operator branch and otherwise unchanged, so Capture's own checks are unaffected.

### Coordinator's adversarial pass before review round 5 (PR-A)

- **Leftovers.** A search of contracts, intake-server, frontend, test-kit and tooling for the removed builders, their options and their constants finds nothing.
- **Schema compile time.** "every contract schema compiles under the strict validator" timed out once on a loaded machine. Three alternating runs against `main` took 18.7 to 22.8 s here and 18.2 to 18.5 s there, against a 60 s limit, so the larger schemas are not the cause.
- **The narrowed operator branch.** It takes Capture's own schemas, and `operatorFactValue` returns Capture's value unchanged, so it refuses nothing the server can hold.

### Review round 5 (Opus subagent on `beae2ce75`)

1 blocking and 3 non-blocking findings. The builder removal and the narrowed operator branch were verified, and the class of rounds 1 to 4 did not recur.

- **B1: `ask` with `blocks_approval` failed as `tool_failed`.** `SessionStageAskArgs` is the live schema of every `/7` session's `ask`, so agents would have been offered the field at merge. `askOf` (`agents/tools/handlers.service.ts`) spreads it into the question, and the envelope's closed `SessionAskArgsV2` then refuses it as an infrastructure fault.
- **N1: `relies_on.values` had the same cause.** It is part of the live `propose` arguments and would have been stored unchecked until task 9.
- **N2: the impact check for `blocks_approval` was wrong.** It searched for the field's name, which neither a spread nor a published schema shows. It is marked where it stands.
- **N3: D12 said `blocks_approval: true`.** It now says a boolean, `false` meaning absent.

**The rule:** a field on a live tool's input lands with the code that reads it. Both fields left PR-A: `blocks_approval` is task 3's and `relies_on.values` task 9's, each with its cases. The readings above still give their shapes.

**Impact check,** by schema, not field name. Of the schemas PR-A extends:

- `SessionStageAskArgs` and `ProcessingReliance` were live inputs, and match `main` again.
- `RevisionChange`, `BriefEntry` and `SessionToolResult` are written by the server.
- `SessionFlagArgs` belongs to a tool no session is offered until task 3.

### Review round 6 (Opus subagent on `62219141a`)

No blocking findings, so the loop stops. The reviewer compared all 21 published tool schemas with `main` and found them identical. Its 3 non-blocking findings were fixed in the plan:

- **Task 9 left out the field it now owns.** Its scope and 9.3 name `relies_on.values`.
- **Task 1 claimed shapes it no longer delivers.** Its map row, acceptance and 1.3 are corrected.
- **A blocking `ask` matched to an earlier, non-blocking question lost its mark** (D12, unbuilt). D12 now marks the open question as blocking, and task 3 has the cases.

### After review: the unit-test time budget (PR-A)

CI's speed report failed `value-in-force.test.ts` at 3.69 s against 2.6 s for a unit file. Eight of its tests build checked Examine and Capture inputs, which compiles the contract schemas, so they are contract tests. They moved unchanged to `value-in-force.contract.test.ts`. The same 28 tests run, and the budget is unchanged.

## Implementation (Match hold)

### Readers of a stale identity part (task 15.1)

Search: `grep -rnE "identitySources|pinsOf|pinnedIdentityCurrent\(|claimPinnedIdentity\(|notCurrent\(|brokenBases\(|notesCurrent|identity\.notes|reliesOnMovedOutcome\(|questionAmendmentCurrent|processing_proposal_stale|groupMemberPinFailuresSql" intake-server/src`. Blocked by a stale note before, and changed:

- `matchGate` (`match/gate.service.ts`): the claim, resume, Start, Start fresh, replacement and `propose`'s `refuseHeldLot` all go through it.
- `answerRefusal` (`match/answers.service.ts`), and through it the Match work list's answerable lots (`match/work.service.ts`).
- `matchIdentityCurrent` (`match/validation.service.ts`): preparation, approval's pin check, and the Match read's target, merged identity and label suggestion (`match/read.service.ts`).

The rule doesn't apply to the rest:

- Base and amendments only, never notes: `claimable` (`lot-claim.service.ts`), `startMatchedStages`, `stillBuildsOn` (`identity-work.service.ts`), `restartIdentity` with its Start fresh and replacement readers, and the sealed `pinned_proposal_ids` read by `propose`, `memberClaim`, `groupNeedsWake`, `claimGate`, `addPinned` and `groupMemberPinFailuresSql` (the SQL in `match/held.repository.ts`).
- `matchHolds` (`match/held.repository.ts`) reads no stale rows for the identity, so the queue scan passed a lot the claim then held. The two now agree on a stale note. They still differ on a stale amendment that isn't in the sealed pins, and when `notesCurrent` fails: the scan passes a lot that the gate refuses with `identity_changed`, which is part of [#1281](https://github.com/MitchReyno/InvenTree-Importer/issues/1281).
- `stillBuildsOn` also checks the pending work's own proposal. A note that goes stale before the writer loop applies it is still superseded: its session is told and publishes again. ([#1284](https://github.com/MitchReyno/InvenTree-Importer/issues/1284))
- `local-reads.repository.ts` checks Examine's base only.
- `questionAmendmentCurrent` reads the amendment that opened a question.
- `reliesOnMovedOutcome` in the gate reads amendments only. In `recordIdentityWork` and `stillBuildsOn` it reads what the new work itself cites.
- `requireCurrentReliance` refuses an output that cites a stale one, note or not. That is reliance, not the identity.
- `readBriefProposals` shows an output as stale, and blocks nothing.

### Readings chosen

- **The gate still asks about amendments alone.** Adding the base would hold the lot before the claim reached its repair of a broken basis (`claimPinnedIdentity`).
- **No requirement in the main `processing-match` spec says that a stale output holds the lot**, so the delta adds requirements and modifies none. "No outcome carries across identities" already states the rule that ends a note.
- **An existing test changed.** `identify.integration.test.ts` expected an answer to be refused once the noted output was stale. It now expects the answer to be taken.
- **No pack changes.** No pack, guide or tool description tells Research that an amendment relies on the quantity. The Research pack says not to propose one, and only Examine's facts are told to rely on it.
- **No sequence test change.** The gate reads the notes' validity afresh each time and stores nothing. Republishing (task 16) does depend on order.

### Existing test batches

A test batch with a merged amendment that already names `quantity` can still be held by a quantity edit, since the refusal applies only to new amendments. It needs a new Examine identity, or a new batch. Nothing is migrated.

### What else can stale an amendment

| What happens                                                                                                                                | Way out                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Examine publishes a new identity                                                                                                            | Yes: the new identity drops the amendments. Not when an operator's correction stands (below)                                                                                                                        |
| A reading or region correction, a regroup, or a member photo removed (a count or same-item correction too, until PR-B left both current)    | Yes: Examine's identity is stale too, and the lead is told to look again                                                                                                                                            |
| An answer or Part choice that changes `identity`                                                                                            | Yes on an Examine lot: its identity is stale too, and the lead is told                                                                                                                                              |
| **An answer to a question naming a field that the amendment relies on and Examine's identity doesn't** (`research`, `images` or `markings`) | **No.** Reproduced: the lot is held, the lead is not told, and a new amendment is superseded because it builds on the stale one                                                                                     |
| **Evidence that only the amendment cites is deleted**, such as a document                                                                   | **No.** From the code: Research and the lead are told to revise what relied on it, but Research's new amendment is superseded in the same way, and nobody is asked for the new Examine identity that would clear it |
| **Examine publishes again while an operator's correction stands on the lot**                                                                | **No.** Reproduced: the released session's amendment goes stale, and `correctedIdentity` keeps it because the keys are the same. No Research or Images work is left to act                                          |
| **On an operator's lot, a Part choice or answer about `identity` that leaves its keys the same**                                            | **None found.** From the code, not reproduced: there is no Examine identity to publish again                                                                                                                        |

### NS-10: what republishing would do (measured on `main`'s code)

Each case published a note whose key found a Part, let the operator decide, then removed the note's key and searched again.

| Decision before the key is dropped                                 | After the search                                                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| New Part, the dropped key's Part the only candidate                | The decision is kept, and the stages run                                                         |
| New Part, that Part beside one the identity's own keys find        | **Asked again**, about the Part the operator already declined; Research and Images are held      |
| Add stock, or fill what's missing, on the Part only that key found | **Asked again** as a lost target; the Part can no longer be chosen; Research and Images are held |

The second and third follow the existing settlement rule: a decision stands only while the search finds exactly what it covered. That rule was written for a changed inventory or identity. Here an agent that leaves out a note it already gave would reopen the operator's decision, and the Research pack doesn't tell it to repeat its notes.

Options:

- **A. Keep a note's keys while a decision that covered them is in force** (recommended). The new output's keys are added and the old note stays until the decision or identity changes. No decided question is asked again.
- **B. Drop the key and let the rule ask again.** The simplest, and the operator answers twice.
- **C. Drop the key, and treat a decision as covering any smaller set of candidates.** It changes settlement for every search, and still loses the target of an add stock decision.

The other interactions have a clear answer. A search in flight or an open question refuses the publish. Work recorded just before one is applied under the Match lock, and only the latest search settles. A lot has one Research job for life (`UNIQUE (batch_id, subject_id, stage)`), so every note on it comes from one lineage. (This paragraph first said that two sessions' notes had to be told apart, which can't arise.)

### Found, not fixed

**Choosing Add stock or Fill what's missing on a lot with a match note stops the lot.** Reproduced on `main`: the decision links the lot to the InvenTree Part, so the note's binding no longer matches, `notesCurrent` fails, and `matchGate` answers `identity_changed` for both stages. Check again keeps the decision and the notes, and doesn't clear it. New Part is not affected. It needs only a late alias that finds a Part and the operator accepting that Part. It is a separate defect from #1238, and bears on NS-10: once it is fixed, gaps-mode Research can republish and reach the third row above.

### Coordinator's adversarial pass before review (PR-H)

- **One rule in three places.** The gate, answers and validation read `identityPartsCurrent`. The gate leaves the base out, as before, so the claim can still repair a broken one.
- **`pinsOf` moved modules.** Every importer follows, and `identitySources` has no reader left.
- **Approval.** `matchIdentityCurrent` no longer refuses for a stale note, so a stale `research/1` must be kept out of an approval by its own staleness. The review is asked to check that.
- **Republishing split out.** It waits for NS-10, and a top-level task ships in one PR, so it is task 16.
- **Filed:** #1281 and #1282, both on `main` already, each with a `TODO` in `gate.service.ts`.

### Review round 1 (Opus subagent on `a4efe95b7`)

No blocking findings. The reviewer traced preparation, approval, the records projection, fills and the datasheet: each checks an output's staleness itself, so nothing relied on the removed check. 6 non-blocking findings:

1. **`stillBuildsOn` supersedes a note that goes stale before the writer loop applies it.** Its session is told and can publish again. Filed as [#1284](https://github.com/MitchReyno/InvenTree-Importer/issues/1284).
2. **The queue scan and the gate still disagree when `notesCurrent` fails.** The sentence above is narrowed, and #1281 now covers the scan.
3. **A stale note's text is still quoted in later match questions.** D13 now says the text stands with its keys.
4. **Two behaviours were proved through a helper only.** Added: a real preparation after a quantity edit, whose plan leaves out the stale output's confirmed fill (`records-proposed.integration.test.ts`), and a match answer refused while a merged amendment is stale. Each was seen to fail under a mutation.
5. **Check again on an operator's lot takes a note's key as the operator's own.** Already on `main`; added to #1281.
6. **Existing test batches with a merged amendment naming `quantity` can still be held.** Recorded above and in the PR.

The two tests and these notes landed after the round. No server source changed.

## Implementation (PR-B)

### What task 2.1 found (2026-12-23)

`grep -rn "observationCorrected(\|membersOf\|failingSql\|identity_basis"` over `intake-server/src`, `intake-server/migrations` and `intake-server/tests`, then each function's own callers. Paths are under `intake-server/src`.

**Callers of `observationCorrected`** (`processing/currentness.service.ts`), all in `capture/evidence-observations.service.ts`:

| Caller               | Reached by                                                                                                                                                | What it passes                                          | After this change                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `retainCorrection`   | The operator's `observation` edit; accepting a suggested revision (`observation_suggestion`); Examine revising its own observation (`record_observation`) | `reading`, `region` and `count`, each only when changed | A count alone leaves the identity; anything with a reading or region stales it |
| `sameItemChanged`    | The operator's `observation_same_item` edit                                                                                                               | `sameItem` and the other observations it alters         | Leaves the identity                                                            |
| `bumpObservationSet` | An observation in no lot joining one, by the operator or Examine                                                                                          | `joined`                                                | As before (below)                                                              |

**The basis writer.** `insertIdentityBasis` (`processing/inputs.repository.ts`), through `recordIdentityBasis` (`processing/identity-basis.service.ts`), called once, by `publish` in `agents/tools/handlers.service.ts`.

**Readers of `processing_identity_basis`:**

- `failingSql` (`processing/inputs.repository.ts`) compares `members` and, now, `cited`. It is read through:
  - `selectFailingProposals`, by `onBrokenBasis` (`read.service.ts`'s `proposalCurrentnessFacts`: Processing, Review and session history), `notCurrent` (publish's reliance check, `brief/brief.service.ts`, `pinnedIdentityCurrent`) and `brokenBases` (`claimPinnedIdentity`, `agents/session/lot-delivery.service.ts`'s `groupNeedsWake`);
  - `groupMemberPinFailuresSql`, spliced by `match/held.repository.ts` for queue eligibility.
- `pinnedIdentityCurrent`'s callers: `start-fresh-eligibility.service.ts`, `sessions/session-replacement.service.ts`, `lot-claim.service.ts`, `match/modes.service.ts`, `match/gate.service.ts`, `match/validation.service.ts`, `match/identity-work.service.ts`, `match/answers.service.ts`, `agents/session/group/group-turn.service.ts` and `agents/tools/handlers.service.ts`. They read the answer, not the basis, so none changes.
- `selectProposalsOnObservations` and `selectProposalsCitingEvidence` (`processing/attempts/attempt-currentness.repository.ts`) read each member's `id`, which the new shape keeps. `selectProposalOwners` there reads `lot_id` only.
- `processing/grants.ts` grants `INSERT` and `SELECT` on the whole table, so the new column needs no grant.

### The digest

`observationContentSql` (`processing/inputs.repository.ts`): the SHA-256, in hex, of the `jsonb` text of `{readings, region}`. A basis keeps `{id, content}` for each member and each cited observation.

| Column of `capture_evidence_observation`                                              | In         | Why                                                                                                                                                                            |
| ------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `readings` (markings, label text, source kind, confidence)                            | Yes, whole | What the identity was read from. The whole object, because `retainCorrection` calls any change of it a reading change, and a part left out would keep a wrong identity current |
| `region` (kind, position, size, source size)                                          | Yes, whole | Which item on the page was read                                                                                                                                                |
| `visible_count`, `same_item_as`                                                       | No         | How many, not what: the facts'                                                                                                                                                 |
| `revision`, `operator_edited`                                                         | No         | Move on a count, a mark or an edit that changes nothing                                                                                                                        |
| `status`, `supersedes_observation_id`                                                 | No         | A member or cited observation must be active, which is checked beside the digest                                                                                               |
| `evidence_version_id`, `page`, `batch_id`, `origin`, `agent_session_id`, `created_at` | No         | The table's guard trigger refuses a change                                                                                                                                     |

**One rule.** The writer and the check share `observationContentSql` through one shape (`keptObservationSql`). The stale write works from the edit in TypeScript, before the row is written, so its half is `leavesIdentity` (`processing/observation-correction.ts`). `inputs.repository.integration.test.ts` runs ten operator edits through Capture and holds the two to the same answer.

**An edit and its exact undo.** A reading corrected and put back leaves the identity stale: the first edit wrote a stale row, which nothing clears, and the lead publishes again. Without a stale row (a path that marks nothing), the digest matches again and the identity reads as current. A count corrected and put back never staled it.

### Readings chosen where the design left something open

- **Research's amendments are left current too (a gap in D6, now stated there).** D6 left out only proposals with a basis, which are Examine's identities. An amendment can't rely on `quantity` (D13), and a stale one holds the lot: the lead is told its identity stands, so nobody would publish the new identity that clears it. An amendment waiting to be merged would also have been superseded.
- **What an amendment's session is told of a count: nothing.** `observationCorrected` tells lot sessions only of work it staled, so when only the amendment cites the observation, only the lead hears. That is right: the amendment says what the part is, `refuseQuantityReliance` keeps `quantity` out of it, and it can't reach the count through the facts or a `research/1`. If a `research/1` of the same session cites the observation too, that one goes stale and the session is told of the count with it.
- **A noted `research/1` goes stale like any other output.** An earlier version of this change left it current, because Match then held a lot with a stale note. Since the Match hold change a stale note holds nothing, so the exemption, its `processing_match` join and its `table-ownership.json` entry are gone. The note's key still searches, and the session is told of the count.
- **A first join keeps today's behaviour.** `bumpObservationSet` also calls `observationCorrected` when an observation in no lot joins one. That is neither a reading, a region, a count nor a mark; it changes a lot's observation set, which stales the identity by D6's own list. `leavesIdentity` is false for it.
- **The lead's notice for a count also names `quantity`.** D6 gives the field for lot sessions; the spec's "naming the quantity" covers both.
- **Examine revising its own count** follows the same rule. Its sessions are told "Examine revised an observation's count" with the same endings. D6 words only the operator's.
- **A reading correction's reason to the lead is unchanged** ("look at its lot again"), as D6 says. The delta's two scenarios for a reading and a region said the lead is told to publish the identity again; they now say what is built. The claim's own check does ask for the identity by name, so its scenario stays.
- **`cited` is `NOT NULL` with no default**, so `0087` refuses a database that still holds basis rows instead of leaving rows that read as stale. Nothing is changed when it refuses.
- **Side effect.** An edit that saves an observation unchanged raises its revision, which used to break the basis with no stale row or notice. It no longer does.

### Rows to remove before running

Every `processing_identity_basis` row, so every batch in which a `/7` Examine identity was published. `pnpm dev:wipe-batches` removes them; run it before starting this version. Settings, credentials, profiles and the inventory binding stay.

### Merging `main` (BI-071's server work and the Match hold)

- **Migration.** `0087`, since BI-071 took `0083` to `0085` and BI-077 took `0086`.
- **`fieldsSuperseded` and `selectProposalsOnFields`** now leave a facts record current when the operator sets the quantity (`RELIED_FIELDS`). That is about a value the operator gave. A corrected count changes what the record was read from, so it still stales the record, whether or not the operator set a quantity. The two paths share no query.
- **Field questions** (`field-questions.service.ts`) read no basis row and no observation revision. They read each lot's current proposals. After a count correction a facts field's question goes with its stale record, as before, and an identity question now stays open with the same basis, since its identity stands. `identityHoldsStages` therefore keeps holding a doubtful lot through a count correction, where the hold used to lapse and return.
- **Question material** (`requireMaterialFigures`) checks photos the session was given, not observations' revisions.
- **Examine's pack** (`0084`) says nothing of what a count makes stale, so it needs no change.
- **A count from evidence changed since it was read is refused** (`requireEstimateEvidenceRead`). It compares observation revisions, so after a count correction the lead must read again before it publishes facts, which its notice asks for. The tests' lead now reads first.
- **A corrected evidence note** makes what cites it read as stale with no stale row, so the sequence test's check of the basis leaves such identities out.
- **`docs/agent-sessions.md`** still said that editing the quantity makes the facts stale. It now says what BI-071 built.

### Impact check of the noted-output change

- **Callers.** `selectProposalsOnObservations` has one caller, `observationCorrected`. `selectProposalsCitingEvidence` (removed evidence) never had an exemption.
- **Readers of the new stale row.** The Match hold change made the gate, match answers and validation ignore a stale note. Preparation, approval, the records projection and fills each check an output's own staleness, so a count correction now takes a noted output's values out of them until Research publishes again, as it does for any other output citing the observation.
- **Before the merge.** An output with a match note that goes stale before the writer loop applies it is superseded and its session told ([#1284](https://github.com/MitchReyno/InvenTree-Importer/issues/1284)). A count correction is one more way to reach that. An amendment waiting to be merged stays current and merges.
- **Through another output.** A noted output resting on an earlier `research/1` that cites the observation goes stale by the cascade, which has no exemption. No amendment can: `propose` refuses one resting on the lot's `research/1` or facts.
- **Order.** The exemption reads only the proposal itself, so it no longer depends on whether Match has merged the note.

### The sequence test

`facts-identity-sequence.integration.test.ts` now draws count, reading, region and mixed edits, and same-item marks, between the lead's calls. A count or mark must leave identities, Match and memberships as they were; a reading or region must leave no identity current that keeps the observation. After every step, no identity without a stale row may fail the basis check, which holds the stale writes and the digest to each other over regroups, removals and restores too. At first no run marked a same item, because each lot starts with one observation, so that event first moves the other lot's observation in and names the lot again. Research also publishes outputs with a match note that cite the lot's observation: any correction of it must stale them and tell their session, and a count or mark must leave what Match lets each lot's stages do as it was.

### Existing tests that broke an identity with a count

A count no longer breaks one, so these now correct a reading: `session-continuation-groups.integration.test.ts`, `stage-outputs-successors.integration.test.ts` (two cases), `lot-groups-more.functional.test.ts` and `image-tools.service.functional.test.ts`. `stage-outputs-stale-edits.integration.test.ts`'s count and same-item cases assert the new rule, and its backstop case changes a count first, as its control, then a reading.

### Coordinator's adversarial pass before review (PR-B)

- **The digest against the row.** Every column of `capture_evidence_observation` is in the digest, checked beside it, or immutable by trigger, as the table above says.
- **The two halves of the rule.** The stale write's `leavesIdentity` and the digest are compared over real edits, so a part added to one and not the other fails.
- **Routes to a held lot.** The first version exempted noted outputs to avoid a hold, which hid a count correction from Research and left other routes open. PR-H removed the hold, so the exemption went.
- **`NOT (…)` over nullable values.** `value_bytes` is `NOT NULL` and every session proposal has a `schema_version`, so the exemption can't drop a row by evaluating to null.
- **Migration order.** Renumbered twice as other changes landed. Check it again before merging.

### Review round 1 (Opus subagent on `f885cfea5`)

No blocking findings. The reviewer traced every observation column, every caller of `observationCorrected` and the basis check's edge cases, and found no identity left current wrongly. 3 non-blocking findings:

1. **"Its identity stands" could be untrue.** After a reading correction, a same-item mark told the lead that a stale identity stood, and following it would leave the lot waiting. Fixed: the reason now says that the correction doesn't change what the lot is, which is always true.
2. **Accepting a count suggestion can still count as a reading change,** when the suggestion adds a confidence that the operator's edit had dropped. `main` does the same. Filed as [#1294](https://github.com/MitchReyno/InvenTree-Importer/issues/1294); the caller table above holds except for that case.
3. **The Re-examine flag stays on after facts are published again.** Nothing depends on it. Filed as [#1295](https://github.com/MitchReyno/InvenTree-Importer/issues/1295).

The wording fix and these notes landed after the round.

## Implementation (Accepted match note)

Task 17, on `main` at `1d97bd5b4`. It fixes [#1281](https://github.com/MitchReyno/InvenTree-Importer/issues/1281) and needs no migration.

### What was reproduced

Each through the real answer route:

- **Add stock and fill what's missing**, on the Part a note found and on the lot's own match beside a note that found nothing: both stages were refused with `identity_changed`, and the claim dropped the lot on every pass.
- **Decide again**, from add stock to new Part, was refused in the same way.
- **An operator lot, filling what's missing.** Research's next note changed the core keys to none, since the draft Part they were read from was gone, so the decided question was asked again.
- **An operator lot, Check again after add stock on a Part a note found.** The note's key was taken as the operator's own and the decided question was asked again.

The two operator faults were seen again with only the gate fixed, so they are separate.

### The rule, traced

The first proposal was that a note also stands when the search behind the decision already carried it. Tracing every write that puts a note in the lot's identity, or changes its revision or binding, showed that the check itself was not needed:

| Write                                                                              | Notes                                                                                                                   |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `applyNote`, after `stillBuildsOn`                                                 | Joins only under the revision and binding it was published under                                                        |
| `requestSearch` (Check again, drift, a Capture edit, an amendment, a new identity) | Drops every note when the revision or the binding differs. `recordOperatorChoice` goes through it, so it drops them too |
| `adoptBinding`, after an answer                                                    | The one binding change that keeps them: the decision was made on the search that carried them                           |
| Settlement (`clear`, `identify`, `keep`) and Decide again                          | Change neither the revision nor the binding                                                                             |

So `notesCurrent` could fail only for the answer's own link, which is the fault.

- **`answers.service.ts`** did not have the fault: it checked the revision alone, which can't differ. Its check is removed with the gate's.
- **The queue scan** (`matchHolds`) never had the check, and now agrees with the gate on notes. They still differ on a stale amendment outside the sealed pins ([#1282](https://github.com/MitchReyno/InvenTree-Importer/issues/1282)).
- **A note published before the answer and applied after it** is superseded, since the outcome it was published under has moved. Tested.
- **A lot unlinked or relinked after the decision** waits for its binding, and its next search drops the notes. Tested on an Examine lot and an operator lot.

### Impact check

- `notesCurrent`, `proposalMatches`, `selectProposalMatches`: no reader left, removed.
- `operatorKeysOf`: `recordIdentityWork`, `applyAmendment`, `applyNote` and `operatorKeysNow`. Capture's hook requests a new revision in the same transaction as an edit that changes the identifiers, so the stored request is never behind the draft. A correction that lapsed with no Examine identity was requested with no keys, and still gives none.
- `operatorKeysNow` keeps reading the latest request for a lot with no evidence whose identity is still Examine's.
- `bindingContinues` keeps its other readers.

### Found, not fixed

**Check again undoes an operator's correction once its lot is on an existing Part.** Reproduced: an Examine lot whose draft Part corrected its MPN was decided as add stock, then checked again. Match went back to Examine's identity and asked the decided question again. `correctionStands` reads the draft, and the lot no longer has one. It happens with or without a match note, and is on `main` already. `operatorKeysOf` could supply the correction's identifiers. Filed as [#1316](https://github.com/MitchReyno/InvenTree-Importer/issues/1316).

### Coordinator's adversarial pass before review (PR-I)

- **Removing `notesCurrent`.** Every caller of `requestSearch` and `adoptBinding` was read. A new identity revision or binding drops the notes in `requestSearch`. Until that search is requested, the gate's own binding check holds the lot. `adoptBinding` runs only for the operator's own answer, which should keep them.
- **"Adds nothing" by count.** Passed wrongly: equal counts were taken to mean equal keys. Review round 1 found the exception.
- **The operator's identifiers.** The request read back is matched on the exact identity with nothing merged, so a note's or an amendment's keys can't be in it.
- **For the review to test:** whether an operator identity revision can ever lack such a request, and whether anything relied on the removed checks for a reason other than the one they stated.

### Review round 1 (Opus 5.6 subagent on `607b9d4ab`)

1 blocking finding, 4 non-blocking. Removing `notesCurrent` was traced through every writer of the identity, revision and binding and found sound.

1. **Blocking: a house number named as a SKU was taken as adding no key.** The two share one identity in `distinctKeys`, so the count stayed the same while the key turned strong. The lot was never searched with it, and a Part with that SKU could be missed. Fixed: `addsKey` in `keys.ts` compares the strong keys too.
2. **Deciding an operator's lot again as New Part loses their identifiers** (on `main` already, traced only). Filed as [#1324](https://github.com/MitchReyno/InvenTree-Importer/issues/1324).
3. **A note's keys can become the operator's when a lot loses all its photos** (on `main` already, traced only). Filed as [#1325](https://github.com/MitchReyno/InvenTree-Importer/issues/1325).
4. **The capacity message told an amendment that earlier keys stay,** though merging one drops the notes. Fixed: the sentence is gone. An amendment's keys are still counted beside the notes', as on `main`.
5. **No test covers an operator revision used twice.** Filed as [#1326](https://github.com/MitchReyno/InvenTree-Importer/issues/1326).

Impact check of the fix:

- **Where strength is lost.** Searched for every comparison of key counts or identities (`identityOf`, `distinctKeys`, `keysDigest`, `.length` on keys). `keysDigest` covers whole keys, so it sees the change. No other place counts.
- **Other keys that share an identity.** `strongKey` depends on a field outside `identityOf` only for `house_number`. An MPN's maker is part of its identity.
- **The other way round.** A strong key never turns weak, since `distinctKeys` puts strong keys first, so repeating the house number later searches nothing.
- **Limits.** The upgraded key counts towards the 40 strong keys, as `identityFull` counts strong keys after the merge.

### Review round 2 (Opus 5.6 subagent on `74a1bb412`)

No blocking findings. The reviewer probed `addsKey` over 1,728 combinations of keys that share a value: whenever it said nothing was added, the key list was unchanged. 1 non-blocking finding, fixed after the round: the new case didn't check that each publish was accepted, so a refused one would have passed.

After the round, CI's written-lines rule found `operatorKeysOf` run only by integration tests. A unit test in `state.service.test.ts` now covers it.

## Implementation (Republished notes)

Task 16, in the same PR. It also fixes [#1284](https://github.com/MitchReyno/InvenTree-Importer/issues/1284).

- **Where the check is.** `recordIdentityWork` compares the keys the identity gives with and without the new output, before the search's bound cuts them. An output that adds none returns before the refusals about earlier work, a moved identity and the limits, as an output with no match note does.
- **#1284.** `stillBuildsOn` no longer asks whether a note's own output is current. It still asks whether the output rests on a moved outcome, so an answer or a new identity supersedes it.
- **Limits.** `identityFull` holds both, and the note limit is now refused at publish. Only one piece of work can wait for a lot, so nothing can fill the identity between publish and merge. The strong key limit is tested through `propose` in `identity-work.service.integration.test.ts`, which also closes that file's gap entry; the counts of notes and amendments are unit tested.
- **While earlier work waits,** an output repeating the waiting one's names is still refused until that is applied, since the lot doesn't have them yet.
- **Which cases show the rule.** On `main`'s code, the same names again and both #1284 routes fail. The name left out and the new name that finds a Part pass there too: they are controls.

### The sequence test

A sequence test of its own, planned for the first choice, isn't needed. Notes now only join, and all leave together, so nothing depends on the order of publishes. `facts-identity-sequence.integration.test.ts` publishes notes with varying names and corrects the lot before or after the merge. It checks that known names change nothing in Match, that a merged name is searched, that no name leaves while the revision stands, and that a count correction never loses one. On `main`'s code it fails. Each run now starts with one facts publish: the test requires at least one to succeed, and a rough simulation of the generator puts a default search of four runs with none at about one in ten. It happened once here.

## Implementation (PR-C)

### 3.1 What the code does now

- **Where `ask` checks and stores a question.** The handler in `agents/tools/handlers.service.ts` runs in `withSession` with `capture: true`. That locks the batch row and its subject heads, then the job, the attempt and the session. The design's `readsLot` isn't what decides the subject: a lot session may ask only about its own lot (`subjectId`), a lot group resolves the lot through `principalForLot`, and the lead may name any live lot, any Part or none. `flag` uses the same rule, for lots only.
- **Where the dedupe happens.** `coveringQuestion` looks through the whole batch's open and answered questions, whichever session asked. A match returns before anything is written. The matched question may belong to another job, so marking it as blocking needs a grant on the column and nothing from the asking job.
- **What closes a question.** Every path takes a lock that conflicts with the one `ask` holds. The answer, cancel, Start fresh, regroup, identity work and the lot claim lock the batch row for update. A turn's claim takes its share lock. So a question read as open under `ask`'s lock is still open when it is marked.
- **How preparation and approval lock and read.** Both of preparation's steps and approval lock the same batch row, then read Review's material (`materializeWithMedia`). They run at read committed, so what they read after the lock includes any flag or question committed before it. Approval fails with the first issue's code. BI-071's issues are raised in `materialize` (`review/model.ts`) beside `quantity_required`, from what `lotAgentOutcomes` read.

### Decisions while building

- **The operator's flags have their own read.** `GET /api/v1/batches/{id}/flags` lists the open flags on live lots, and `POST /api/v1/batches/{id}/flags/{flagId}/resolution` resolves a problem or dismisses a suggestion. The design named the command but no read. This follows the field questions' own read, and keeps up to 1,600 flags out of the Processing read and Review's bounded projection.
- **A question shows its mark.** The Processing read gives `blocks_approval: true` on a question while it is open, for task 4's display. It is a new field on an existing read, so it takes a new `READ_LEVEL`, 8 after main's 6 and 7.
- **"Approval refuses a preparation made before either was raised"** is read as: refused while the block stands, with the block's own code. Once it is withdrawn, resolved or closed with the plan unchanged, the same preparation can be approved. BI-071's `field_unanswered` behaves the same way.
- **No review binds a flag or a question.** Putting them in a lot's review facts would ask for a new review each time one was raised or settled, though no fact changed.
- **The answerable question decides.** A question blocks only while the Processing read shows it open. That read calls an open row superseded once its job's input is no longer current, and the operator could then never answer it.
- **Resolving doesn't move the batch's revision.** It is not a Capture edit, so it needs no expected revision and conflicts with no one's open edit. A flag closed meanwhile is refused as `flag_closed`.
- **A flag has the limits of a question:** 100 for each lineage, and its bytes count toward the batch's result budget.
- **`fieldAskedTwice` still applies.** A session can't mark BI-071's own field question as blocking. Asking about an asked field needs a named conflict, as before. A session with no conflict to name uses `flag`.
- **Session history doesn't list flags.** The design asks for none, and an outbox kind would be needed.
- **The flow evidence is in `records-proposed.integration.test.ts`**, not `manual.functional.test.ts` as the plan had it. Only the former has a batch whose agent-made lot reaches approval through the real routes with its sessions still able to call tools.

No stored row is incompatible with migration 0095. Existing questions read as not blocking.

### Who counts a lot's blocking issues

Searched for `materializeWithMedia(`, `checkedSelection(`, `.issues`, `blockingIssues`, `field_unanswered` and `quantity_required` in `intake-server/src`, `contracts/src` and `frontend/src`. All server readers go through `materialize`, so each counts the two new issues. That held only for a batch with an Examine lead until review round 1 (B1 below): `materialize` was given no blocks without one.

| Reader                                                                                                                                      | Counts them                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Mark reviewed, and preparation's first step (`checkedSelection`)                                                                            | Yes. Both refuse with them                                                               |
| Preparation's second step (`prepare-selection.service.ts`)                                                                                  | Yes, read again under the lock                                                           |
| Approval (`approve-preparation.service.ts`)                                                                                                 | Yes, read again under the lock                                                           |
| Manual workspace: lots, `reviewed` and listed preparations (`manual.service.ts`)                                                            | Yes                                                                                      |
| Preparation tree's reason a lot is unticked (`manual.service.ts`)                                                                           | Yes, from the operator review                                                            |
| Operator review: lot issues and preparation currency (`operator-review/`)                                                                   | Yes                                                                                      |
| Review states of an edit's preview (`review-state.service.ts`)                                                                              | Reads bytes only, which they don't change                                                |
| Inbox's blocked count, attention's ready count                                                                                              | Yes                                                                                      |
| `changes/model.ts`, `DecisionPanel`, `IssuePanel`, `ReviewTable`, `LotStatusChips`, `TableWorkspace`, `ReviewWorkspace`, `proposed-lots.ts` | Yes, by severity or by any issue                                                         |
| `ApprovalCheck`, `ISSUE_FILTERS`, `problem-actions.ts`                                                                                      | Show the server's message under their default. Task 4 adds their own wording and actions |
| Records' `decision` (`records-projection.ts`)                                                                                               | No. It describes the record's own fields                                                 |

### What can land between two calls

`ask`, `flag`, the operator's resolve, both locked steps of preparation and approval each hold the batch row for their whole transaction. Nothing lands inside one, so only the gaps between them matter.

| Event                                                        | A blocking question                                                  | A flag                                                      |
| ------------------------------------------------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------- |
| The lot is released, regrouped, replaced or its attempt ends | Closes, and stops blocking                                           | Stays open. The next session of its lineage can withdraw it |
| The lot is split or merged                                   | Its lot is retired, so it blocks nothing                             | The same. It is not shown and can't be resolved             |
| The operator answers                                         | Stops blocking. A later repeat returns the answer and blocks nothing | No effect                                                   |
| The question is replaced                                     | Closes. The new one carries its own mark                             | No effect                                                   |
| The operator resolves, then the session withdraws            | No effect                                                            | The withdrawal is refused. The resolution stands            |
| The session withdraws, then the operator resolves            | No effect                                                            | Refused as `flag_closed`                                    |
| A second flag, or a repeat                                   | No effect                                                            | A repeat returns the first. A ninth of its kind is refused  |
| Raised after preparation and before approval                 | Approval is refused                                                  | Approval is refused for a problem only                      |
| The batch is archived                                        | No call is accepted                                                  | The same, for the session and the operator                  |

The pass before review tried each row of that table, plus two sessions flagging one lot, a repeat on a full lot, a flag of another batch, text the database can't hold, a reused command key, and a question whose job was replaced or left unclaimed. It found that a later session couldn't see its lineage's open flags, which is fixed below, and nothing else to change.

This does depend on event order, so `facts-identity-sequence.integration.test.ts` now runs one of these after each of its steps. It keeps a model of the flags and marks, and checks after every step that a lot is blocked by exactly its open problems and its marked questions still answerable. The responses are a second list, so the test's own events come as often as before.

### Coordinator's adversarial pass on task 3

- **Who can lift a block.** Withdrawal compares the flag's lineage with the caller's job, and the table refuses a resolution with no operator. The session's role can't write one.
- **A block missed at approval.** Preparation's second step and approval both read again under the batch lock that `ask` and `flag` take, so neither can commit unseen.
- **A block nobody can lift.** A question no longer answerable doesn't block. A problem always can be resolved while its lot is live, and a retired lot is never approved.
- **Found:** a later session can't see its lineage's open flags, though D12 promises that it can withdraw them. Fixed in this PR, below.

### Coordinator's adversarial pass on task 4

- **Losing what the operator typed.** A flag with an unsent reason stays shown when it is settled elsewhere, and says that the reason can't be sent.
- **Settling twice.** An outcome that isn't known retries with the same key. A new attempt can't start until it is settled or discarded.
- **Found by looking at the screens:** the header said "Nothing needs you" while a problem held a lot. An open problem is now listed in Needs you.
- **Read level.** `main` took level 8 for a record edit's `base` and level 9 for chat delivery while this PR was open, so the blocking mark and problems are level 10.
- **Older builds.** They refuse an item group they don't know, so the server leaves those items out below read level 10.

### A later session sees its lineage's open flags

- **Where:** `open_flags` on the first page of `read_lot`, and of a `/7` lead's `read_batch`. It is read live with the brief, so a flag settled a moment ago is gone. Only the caller's own lineage's flags on live lots are listed.
- **Size:** a lineage raises at most 100 flags. A lot session's own lot holds 16 open, about 12 KB. A lead's worst case is about 73 KB of ASCII, or 200 KB of multi-byte text. One brief entry may already be 192 KiB and a VM frame 4 MiB, so the list needs no paging. Later pages leave it out.
- **Not in the sealed brief:** the brief is fixed when the input is sealed, so it would name flags settled since.

### Task 4: what Review shows

- **Where the lines are.** On the lot in Lots, above its values, and on its stock item in Records, above the fields BI-071's lines sit under. `LotFlags` is one component used in both. Processing has no copy.
- **The look.** `LineStrip` is `QuestionLine`'s strip, moved to its own file. A problem uses its hold tone. A suggestion uses one more tone from existing tokens (`surface-2`, `muted`). A flag's text wraps in full, since it can't be opened as a question can.
- **Links.** The approval check's Answer and Resolve open the lot with `?settle=question` or `?settle=problem`. The line takes focus once, then the parameter is removed.
- **Review follows a link to a lot.** On main, a lot link followed while Review was already open changed the address only, so the approval check's "Open lot" did nothing after a refused preparation. `ReviewWorkspace` now follows it, unless something is unsaved.
- **The question offered first** on a lot is one that holds its approval, then the oldest. Otherwise an older question asked on an assumption would hide it.
- **Sending** carries no revision, so it waits for a read made after the last live hint. An unknown outcome keeps the reason and its key.
- **A flag settled elsewhere** goes at once, unless a reason is typed or its outcome is unknown. Then it stays, says it is no longer open, and offers Discard.

### Task 4: the packs

- **One paragraph, "Telling the operator",** before each pack's guides line, in `/4` and in the host profile. The three stages differ only in the read they name and the example. It leaves out `override` and `value` items and `relies_on.values`, which later PRs build.
- **Migration 0096** changes the six pack rows of `shared-vm-agent/4` and `native-agent/3`. The guides don't change.
- **Rows it makes incompatible:** `processing_input` rows sealed `/7` for those two profiles under the earlier pack digests. Their queued sessions are refused at claim (`agent_input_invalid`). Remove those test batches first.

### Task 4: the journey

The journey's batch has an Examine lead sealed `/6`, though only a `/7` session can flag. A `/7` lot can't be prepared without a settled Match and confirmed photos, which that fixture doesn't have. The server reads what holds a lot the same way for both.

### Who reads what task 4 changed

Searched `openQuestionsByLot`, `issueFilter`, `problemActions`, `parseReviewLocation`, `reviewHash`, `hashchange`, `QuestionLine`, `stagePacks` and `instruction_digest`.

- `openQuestionsByLot`: Review's panel and `questionedLotIds`, which uses only its keys.
- `issueFilter`: the approval check, Left out and `issuesToSettle`. Both new codes were already counted as settled in Review.
- Lot links from Needs you, sessions and Records arrive from another tab, so Review mounts on them as before.
- `QuestionLine`: Records, Processing's Examine and the lot's blocking question. Its markup is unchanged.
- `stagePacks`: the seal and the claim check. No other profile's row moved.

### The pass on part 1 and task 4 before review

Tried: a flag raised, withdrawn and settled elsewhere before, while and after a reason is typed; a lost reply followed by a refresh that shows the flag settled; each refusal; a stale read at the moment of sending; two reasons open on one lot; a link to the lot already open, to another lot, with something unsaved, and to a question or problem already settled.

Found and fixed:

- A link's focus went to the lot list, since the lot was neither the evidence's nor skipped.
- What a link asked for outlived a move to another lot, whose problem would then have taken focus.
- A failed read of the flags showed nothing on a lot with none before, as though it were clear.
- On a narrow window the buttons sat beside the label instead of at the line's end.
- The shared words for an unknown outcome name a "key". The flag line uses its own.

### An open problem needs the operator

Decided by the coordinator: a problem belongs in Needs you by the rule the other items follow, since it waits on the operator.

- **Which:** each open problem on a live lot neither excluded nor approved. Suggestions ask nothing, so they are left out.
- **Where:** a new group, "Problems · Review", after the questions. Its row uses the existing mark and wording, with the flag's text, its lot and Resolve. The route carries `settle=problem`, so it opens the lot at the problem.
- **Snapshot:** the flags are read in the transaction that reads Records, Processing and Match. Which lots are approved or excluded comes from the operator review, as for changed lots.
- **The limit of 200:** cut at the end of one long list, 25 lots with 8 problems each would hide every failure, decision and result. Each group now gives an item in turn until the list is full, and each lot's oldest problem comes before any lot's second.
- **Questions:** a blocking question was already listed once, as a question. It now comes before one that doesn't block.
- **Older builds** refuse a group they don't know, and the item can't lose its group, so below level 10 the whole item is left out.
- **What doesn't change:** the inbox already counts the lot as blocked. The header chip and its waiting batches are about work under way, which a problem isn't. The tab badges keep their counts.

### Merged with main

- Main's 0090 replaced Examine's and Research's packs, so 0096 starts from those rows. "Telling the operator" now says not to ask what the app already asks, which matches Examine's own rule.
- Main took read levels 6 to 9.

### Review round 1, server (Opus 5.6 subagent on `1ed591f0d`)

1 blocking finding and 4 smaller ones.

- **B1, blocking. A batch with no Examine lead ignored every open problem and blocking question.** A batch with no photos has none, and its lots the operator identifies still get Research and Images. `lotAgentOutcomes` returned before it read the blocks. Fixed: the blocks are read first and returned on every path.
  - **The profile isn't needed.** `effectiveJobStates` used it only through `inputCurrency`, which reads it only for `blocked_code`. Whether a job's input is current is now one function, `inputCurrent`, that `inputCurrency` and `effectiveJobStates` share, so the Processing read and the blocks keep one rule.
  - **A manual-only deployment.** Its role reads `processing_job` and `processing_question`, but not `processing_lot_flag`. A batch with no jobs has neither kind of block, so nothing more is read for it.
  - **Shown by** a case in `records-proposed.integration.test.ts`: approval, Mark reviewed and preparation each refuse for a problem and then a question that a Research session raised, and pass once each is settled. A suggestion stays open throughout. A unit case checks the blocks of a `/6` batch and of one with no lead. Both fail with the early return put back.
- **N1. The sequence test took "answerable" from the read it checks.** The model now closes a question itself once its attempt no longer holds the job. Each run ends by replacing the lead after it asks, since few runs did by chance. With questions never closed and never stale on the server, the test now fails. A run with no lead would need its own Match and lot setup, so it isn't cheap. The lead changes only the early return, which the integration case covers.
- **N2. Closed flags count toward the session's result budget for good.** An accepted limit, as D12 says.
- **N3. BI-071's own holds take the same early return.** Neither can be needed without a lead. A value is held or needs confirming only in a field that asks, and `lotFields` marks a field as asking only from Examine's identity or facts. But the same return loses Research's accepted values, which is worse (see "Found, not fixed").
- **N4.** Corrected "Who counts a lot's blocking issues" above and `processing/ARCHITECTURE.md`.

**The same class.** Searched `batchReadConfig`, `leadInputProfile`, `leadInputVersion`, `lotAgentOutcomes`, `leadJobOfBatch`, `pipeline ===` and `stage='examine'` in `intake-server/src`.

| Match                                                             | With no lead                                                                            |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `lotAgentOutcomes`                                                | Blocks fixed here. Agent values are still left out: found, not fixed                    |
| `identityHoldsStages`                                             | Holds nothing. It asks only about a lot whose identity Examine gave, so there is a lead |
| `batchInputVersion`, `jobs.service.ts` (`leadInputVersion`)       | Fall back to the configured version                                                     |
| `open_flags`                                                      | Read by lineage. A lot session gets its own                                             |
| The operator's flags read, and resolving                          | Read by batch and live lot                                                              |
| Attention, Records and the Processing read (`blocks_approval`)    | Use the deployment's own configuration, not the lead's                                  |
| `identity-work.service.ts` (`leadJobOfBatch`)                     | Tells the lead what Research added; there is nobody to tell                             |
| `attempt-currentness.repository.ts`, `examine-trigger.service.ts` | About the lead's own outputs and its start                                              |

**Found, not fixed (from main).** In a batch with no lead, Records shows a Research value as accepted and used, but the plan leaves it out. Reproduced: the operator gives a lot's new Part its MPN and manufacturer; Match is clear; Research publishes a High description; Records shows it with `used: accepted` and asks for nothing; the prepared plan's `create_part` has no description. Suggested priority: High, since the import silently lacks what Review showed.

**Impact of the fix.** Readers: every caller of `materialize`, through `materializeWithMedia`, and nothing else reads `blocks`. The session brief is the other caller of `effectiveJobStates`; its states are unchanged. Two of `materializeWithMedia`'s paths return earlier, for media not ready and for a scope over its limit. Each carries its own blocking issue, so nothing is approved there. Order: the blocks are read under the batch lock, as before, and before the settings lock instead of after the Processing read. `ask`, `flag` and the operator's commands take the batch lock, so nothing lands between. Cost: a batch with an open blocking question reads its jobs once more.

### Review round 1, frontend (Opus 5.6 subagent on `1ed591f0d`)

2 blocking findings and 5 smaller ones, all fixed.

- **F-B1, blocking. A lot with a flag and an unsaved value rendered for ever.** `LotFlags` gave each line a new callback on each render. Each line reported again, `Batch` stored a new list of changes, and everything rendered again. `LotFlags` now passes one stable callback, and the line adds its flag to it.
  - **Other callers.** Searched every `useReportDirty` and `useDirtySources` caller for a callback made while rendering. All the others pass `forSource(…)`, a `useCallback` or a prop. `EvidenceGroupPanel`'s note editor and `CaptureEditor` pass inline ones to editors that don't use the hooks.
  - **The shared hooks are unchanged.** Dropping a report that changes nothing would also stop the loop. But a parent may clear its own state (`App.tsx` does when it loads restored data), and the next input event must then report again. One caller broke the rule, so the hook now states it.
- **F-B2, blocking. A blocking question that arrived mid-answer stranded the answer.** The form looked its question up through the lot's preferred one. It now looks it up by ID in the Processing read, whatever its state (`questionInRead`). The lot's line says that another question holds approval. It offers that question once nothing is typed in the open answer, and after the answer is sent. A question really superseded still says so.
- **N1.** A dismissal with an unknown outcome offers Discard beside Try again, in an archived batch too, and the unsaved mark clears.
- **N2.** A line that leaves with focus inside it moves focus to the region, which stays while it holds focus. A refusal's message moves there once its line has gone, including when both happen in one render. For that, the retained command gives its latest message at once (`messageNow`).
- **N3.** A link's focus is given up when the read fails, or on the first key, press or scroll. `LotFlags` and `AgentQuestion` share `useLinkFocus`.
- **N4.** The lines and their controls keep a `scroll-margin-bottom` of the sticky footer's published height.
- **N5.** Each new issue is raised once per lot, however many it stands for. Its words now say "every". No review binds an issue's words. Where a count of issues would mislead, the lot says "Fix what blocks this lot first", its card is headed "What blocks this lot", the approval check says "To settle", and the lot's chip in the list and the table says "Blocking".

**Impact of the fixes.**

| State                          | Set by            | Cleared by                                                               | Read by                                      |
| ------------------------------ | ----------------- | ------------------------------------------------------------------------ | -------------------------------------------- |
| The answer being given         | Answer here       | Sent, closed, or another opened with nothing typed. Another lot remounts | The form, and whether Answer here is offered |
| A refusal shown in the region  | A refused attempt | Discard, or a flag settled. Shown only while its own line isn't          | The region                                   |
| Whether the region holds focus | Focus entering it | Focus leaving it. A removed line's focus moves to it first               | Whether an empty region stays                |
| A link's request               | The link          | Focus given, the read landing or failing, an interaction, or another lot | Both lines                                   |

- **Readers and siblings.** Records uses the same `LotFlags`. Processing and the session drawer already looked their questions up by ID. `messageNow` adds to the retained command and changes no other caller. `IssuePanel`, `DecisionPanel`, `ApprovalCheck`, `LotStatusChips` and `ReviewTable` are the only places that count issues in words. The filters count lots.
- **Order.** A refusal and the read that drops its flag can land in either order. The pinned question can be answered elsewhere before, or after, another arrives.

### Review round 2, server (Opus 5.6 subagent on `23b071fb9`)

No blocking findings, and round 1's was confirmed closed for every kind of batch and reader. 2 non-blocking:

1. **The main spec's tool lists left out `flag`.** They say "exactly these" and "nothing else". Fixed: the delta now modifies "Session tool boundary" and "Stage tool sets", from `main`'s text.
2. **A manual-only role fails on a batch that holds jobs,** since it can't read `processing_lot_flag`. No supported setup has such a role. If CI shows one, its fixture gets the grant.

### Review round 2, frontend (Opus 5.6 subagent on `23b071fb9`)

No blocking findings. The reviewer re-ran the re-render case with real components: it settles in normal and strict mode, over five fresh reads. 3 non-blocking, all fixed after the round:

1. **Focus was lost when a send's outcome was unknown.** The retry button replaced the send button. One button now does both.
2. **The note about another question asked for an answer to be discarded when none was typed.** It now shows only while there is one to lose.
3. **An old refusal could come back as a new alert.** Only a refusal that says the flag has gone is kept once its line goes. `messageNow` became `failureNow`, which gives the code too.

### Review round 3, frontend (Opus 5.6 subagent on `1a39e0335`)

No blocking findings; the three fixes were confirmed. 1 non-blocking, fixed after the round: a retry lost again in a batch archived meanwhile still lost focus, since its buttons left the page while it sent.

### Found while recording the demo

- **The reason form opened with its buttons behind the sticky footer** at 1440 by 810. The form now scrolls into view when it opens, and when a failure makes it taller.
- **Two 500 responses in one recording, not explained.** Which request failed wasn't logged. Three later recordings had none, nor did 1,667 parallel reads of the same pages' requests.

## Implementation (PR-D)

### 5.1 Who writes a value the model reads (2026-12-24)

Searched `intake-server/src` for the callers of `fieldsSuperseded`, `observationCorrected`, `lotRegroupedNotices`, `evidenceRemoved`, `tellPartChoice`, `tellChangedLots`, `updateMatchDecided`, `updateMatchSettled`, `applyAmendment`, `publish(` and `lockCapture*`.

| D8 row                                              | Result                                                                                                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Capture edits and field answers                     | Confirmed. Both go through `applyEdit`, which calls twice.                                                                                                   |
| The operator command's `commit` (bulk edits, moves) | Confirmed, when it tells (`tell`). Match commits with `tell: false` and calls for itself.                                                                    |
| Answers to an agent's question                      | Confirmed, in `answerSessionQuestion`, before `fieldsSuperseded` and before it publishes.                                                                    |
| Match answers, single and batch                     | Confirmed. First call between `updateMatchDecided` and `settleOutcomeStages`, second after the settle loop.                                                  |
| Examine and Research publishes                      | Confirmed, in `publish`, around the block that stales the output replaced.                                                                                   |
| Lot-forming tools                                   | Confirmed. `proposeLot` calls twice, since a relink stales; `regroup` and `recordObservation` once.                                                          |
| The amendment merge                                 | Confirmed, in `applyIdentityWork` before the relabel. An amendment that contradicts the operator settles as a question, gives no value yet and tells nobody. |
| **Added:** Match settling a search                  | A later search can list a maker the decided Part had none of. `settleInTransaction` calls once.                                                              |
| **Added:** marking lots reviewed                    | It shares `checkedSelection` with preparation, so it runs the backstop too.                                                                                  |

- No currentness entry point writes an output or a capture value, so none needs a call.
- No D8 writer follows an evidence removal in the same transaction.
- Match's `afterEdit` records the operator's Part choice, which only changes the edited lots.
- **Locks.** Every caller holds the batch's capture lock. The told-pair read runs under the lineage's job row, which appends to its inbox take too, so two writers can't both find a pair untold.
- **Keys** are at most 95 of the 128 characters, part suffix included.

### 6.1 Who counts pending items (2026-12-24)

Searched `acked_seq`, `selectPending` and `PendingInbox` in `intake-server/src`.

- **Decide a wake, so they use `wakingInboxItem`:** `resumeOwed`, `groupNeedsWake`, `resumeWithdrawn`, `selectPendingLineages`, `selectPendingGroups` and the runner's check when a turn settles.
- **Count or deliver, so they take every item:** `turnPending`, the tool result's `pending_inbox`, `nextDelivery`, Start fresh's handover, instructions, history, activity, `match/held.repository.ts` and the lane item reads.
- All of them keep the rules for withdrawn items and for items read by a named session. A notice names no session, so Start fresh hands it over.

### Readings chosen

1. **Match results now hold each Part's MPN and maker** (`part_identities`, internal to the stored result). They weren't stored, and a write can't read InvenTree. A result without them gives no operator value.

2. **A spelling Match compares as equal is the agent's own value,** for an MPN and for a company.

3. **An operator quantity left `unset` isn't given.** The app offers it as "Not selected", beside a separate "Explicitly clear", which is told as "cleared".

4. **`via` is `answer` only in the write that answered.** A later write that tells the same pair says `edit`.

5. **A cancelled originator** is found from its job as well as its lineage, since `selectLineageLive` only looks for a session row. An override that still stands is told at the next write once it works again.

6. **A batch with no Examine lead isn't judged** (`TODO(#1490)`).

7. **NS-11 and overrides don't meet.** BI-071 withdraws the agent's quantity only where the operator gave none, and an override needs one they gave. The reliance half (task 9) must read the latest facts. D9 and task 9 now say so.

8. **One pass per call.** The second pass inside a call comes with task 9, which gives the call stale rows of its own.

9. **D9's `fieldsSuperseded` call in the same-item branch** is task 9's, so it isn't here.

10. **`notices_settling` is a read level 4 value,** as the other notice words are, so no new level. An older reader isn't sent it.

11. **The guide rows needed no change.** Only Examine's pack does. `synthetic-session/1` has a fixture pack with no inbox wording, so it is left alone.

12. **Once the operator has identified a lot, an MPN Examine then gives isn't told.** The field model puts Match's merged identity first, and that is the operator's, so it places no agent MPN and D1 has no agent value to compare. The lead sees the operator's identity in its brief. Research's catalogue choice is still placed, and is told.

13. **A Match batch answer seldom makes an override.** It is taken for any exact match, usually the lot's own MPN and maker. A match by IPN or NSN is exact too, and its Part's MPN can then replace the agent's.

### What the call costs (task 5.5)

A batch of 33 lots, on a machine with several other worktrees' tests running. One `valueNotices` call over all 33 took 105 to 190 ms when only facts were given, and 450 to 880 ms when the operator had also given every lot's identity, which needs the whole Processing read. A bulk quantity edit calls it twice. The edit took 41 s with the calls and 48 s without in one pair, and 30 s and 34 s in the other, so the calls don't show in it. The lead got one item for each edit, the largest naming 66 values.

The bulk edit's own 30 to 48 s is not from this change.

### Existing tests that expected silence

Two asserted that the lead hears nothing when the operator replaces its quantity: one in `stage-outputs-revisions.integration.test.ts` and one in `stage-outputs-stale-edits.integration.test.ts`. They now expect the one override and still check that its facts stay current.

### Impact check (PR-D)

- **Readers of what changed.**
  - `remoteCandidates` now returns candidates and identities. Its callers, `matchSearch` and `validationSearch`, both take the new shape.
  - `MatchResult.part_identities` is optional and stays in the stored bytes. `decodeResult` reads older results without it, and no route returns it.
  - `givenQuantity` changed for `unset`. Its readers are `operatorFactValue` and the values built on it, so Review, planning and Records, which use `heldQuantity`, are unchanged.
  - `selectPendingCount` and `selectLanePendingCount` take `waking`. Every caller that counts leaves it out.
  - The continuation read has a new wait. Its frontend words came with PR-A, and an older reader isn't sent it.
- **Siblings.** The seven wake decisions in 6.1 share one predicate. The D8 writers share one service. Records and drafts edits go through `applyEdit`, so they need no call of their own.
- **Order in the transaction.** Each first call comes before the writer's own stale rows, and each last call before the stream head. A call takes job locks after the capture and Match locks, as the notices beside it do, and takes several lineages' in ID order.
- **State.**
  - Told pairs: the inbox item sets them and nothing clears them.
  - The write key and its ordinal: set after `BEGIN`, dropped when the transaction ends either way, and never kept on the pooled client.
  - Part identities: set when a search settles, replaced by the next one, and read from the decision's own search when a later one lists none.
- **Between two calls.**
  - An operator edit between the lead's read and its publish: the publish judges the values it leaves, and tells the pair then.
  - A notice landing after a turn's last tool call: the turn settles without being queued again, and the sweep wakes it once settled.
  - A chat or correction landing beside a young notice: it wakes the session, which then gets both.
  - Start fresh while a notice waits: the notice names no session, so the new one gets it.

### The sequence test

`src/processing/value-notices-sequence.integration.test.ts` (harness `intake/value-notices`, four runs in CI) opens each run with three or four short scripts in a random order, so every run replaces a count, matches a Part of another maker or marks a same item. It then takes 14 random steps, and may add a flag, question or answer after each. After every step it reads the batch as a browser does and works out again which overrides stand for the lots just written.

What the test itself got wrong while it was written, each fixed there:

- It found lots by label, and a merged amendment renames its lot. The shared `session-responses.ts` did too.
- It acknowledged with `read_token`, which only a group uses, so the lead never acknowledged anything.

The deep profile ran 40 sequences from seed 387126717 and found no defect in the rule, so there is no regression to add from it. With the rule turned off, the same test fails on its first untold override.

**What it doesn't reach.** No run published Research's catalogue choice, since Research's work had always been superseded by then; an integration case covers it. The lead's `regroup` tool isn't drawn, and an operator's move of an observation is. A turn's items are read by the driver, not steered by a provider.

### The packs

Migration `0103_override_pack.sql` adds one line to Examine's pack for `shared-vm-agent/4` and `native-agent/3`, from 0096's text. **Existing batches must be removed first** (`pnpm dev:wipe-batches`): every `/7` batch whose Examine session is sealed under either profile's earlier pack digest is refused at claim.

### Coordinator's adversarial pass before review (PR-D)

Tried against the rule, its writers, the wake decisions and the stored results. Two faults found, each with a case that failed first:

- **A chosen Part with several manufacturer Parts gave its first one.** An agent whose MPN was the Part's second listing would be told it was replaced. The one the lot's keys name is now read, by MPN and maker or by MPN. A search by key already kept the matching one.
- **A long override item said its values were in the brief.** `notifyRevision` marked any revision over the byte bound, though only readings and answers are ever left out. The mark now follows what was left out. Until this PR no revision made only of field values was that long.

Held up:

- **Between the two calls of one write:** both run in the writer's transaction under the capture lock, and the second finds the first's pairs told.
- **A value changed away and back:** the same pair is told once, as decided.
- **A chat withdrawn beside a young notice:** the queued session goes idle, and the sweep wakes it once the notice settles.
- **Steady edits:** each notice wakes the session once it is 5 minutes old, however many follow.
- **The read level of `notices_settling`:** the word reached the contracts while the read level was 3, so every build from level 4 has it.
- **Write keys:** every writer runs in `transaction()`, and a call outside one fails rather than reusing a key.

### Review round 1 (two Opus 5.6 subagents on `da2764cad`)

**Rule and writers:** 4 blocking, 4 non-blocking. In each blocking one, reproduced, a session was told something false:

- **B1:** a found Part with several manufacturer Parts, matched by name, SKU, IPN or NSN, gave its first one.
- **B2:** merging lots whose stock details differ leaves them `unknown`, told as the operator marking them so.
- **B3:** lots sharing a Part: a session was told its value was replaced on a lot it gave no value for.
- **B4:** an agent's manufacturer was reported as another observed company whose name starts the same.
- Non-blocking: the sequence test never checks that what was told is true (N2), a respelled MPN is told as a replacement (N3), and a wrong reason in reading 13 (N4). N1 is the migration number, below.

**Waking:** 1 blocking, 3 non-blocking.

- **B1:** `main` took migration 0099. This one moved to 0100, and later to 0103 as `main` took each.
- Non-blocking: a group settles each lot separately, so edits across its lots wake it more often than the spec says (N1); the quiet period runs from the writing transaction's start (N2); an interrupted session loses Start fresh in the chat panel while notices settle (N3).

**The rule the four share:** what a session is told must be what it published for that lot, and what the operator sent. The lot's field model answers another question, what stands for the lot, and falls back to other lots and to resolved or derived values. Every override now passes one gate, `overridesOf` with `publishedValue` (design D1).

#### What changed

| Finding   | Fix                                                                                                                                                               |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1        | `partGaps` reads a page, and `partIdentity` is the one selector for a found and a chosen Part                                                                     |
| B2        | `operatorFactValue` doesn't give a stock detail left `unknown`                                                                                                    |
| B3        | The model reads the lot alone on its Part, and the proposal must be about that lot                                                                                |
| B4        | An agent's maker is told, and its pair made, from the name it wrote. The operator's company is compared by its own name                                           |
| N2        | `ValueRecord` (`tests/support/value-record.ts`) holds what each lineage published and what the operator sent, and checks every new notice without the field model |
| N3        | An edit compares part numbers by `mpnKey`, as a decision does                                                                                                     |
| N4        | Reading 13 and task 5 corrected. A Part found by its IPN in a batch answer does replace the lead's MPN, and has a case                                            |
| Waking N1 | `wakingInboxItem` takes every lineage the session reads                                                                                                           |
| Waking N2 | Migration `0104_inbox_written_at.sql` dates an item by `clock_timestamp()`. It is a default because the roles that write system notices may not name `created_at` |
| Waking N3 | A session interrupted while only its notices settle keeps Start fresh and the word interrupted                                                                    |

Decisions, each the closest reading of the finding:

- **A maker that agrees gives no MPN when the Part lists several.** Taking that row whole, as the finding's order reads, would tell a lead that gave LM358 from ST that its MPN was replaced by LM358DT, which the finding's own example forbids.
- **An MPN that several makers list, none the lot's, gives the MPN and no maker.**
- **A name that agrees with a drafted company is the agent's own value too,** as for a catalogue company.
- **`observedManufacturer` is unchanged,** so what Review and planning resolve is unchanged. Only its export is gone. An exact name isn't preferred over a prefix there.

#### Impact check of these fixes

Searches were over `intake-server/src`, `contracts/src` and `frontend/src`, tests left out.

- **Readers of `operatorFactValue`:** `overridesOf` and `operatorFacts`, both in `value-notices.ts`. Tasks 9 and 10 will read it for `values` references: a lot merged from lots that disagree then shows Examine's value, or blank, not "unknown".
- **What sets a stock detail to `unknown`:** `carriedStock` alone. The stock editor sends set, inherit or clear (`records/stock-details.ts`), `StockFieldUndecided` offers inherit, and the bulk and quick edits cover quantity and location. The API accepts it. Merging also marks a supplier, purchase date or tags `unknown`, which no override reads.
- **Readers of `valueInForce`, `valueOverride` and `overridePair`:** `overridesOf` only. The maker's form in a pair changed before release, so no stored pair needs changing.
- **Stability of a pair:** both sides come from stored rows, the name written and the company's key, so a company observed later changes neither. The operator's displayed name is not in the digest.
- **Readers of a Part's stored identity (`part_identities`):** `decidedPartOf`, for `operatorIdentities`. The `manufacturer_part` gap still reads the list's count.
- **Reads of InvenTree:** `partGaps` asks for up to 100 manufacturer Parts where it asked for one, in the same single request.
- **Where the gate reads an output:** by ID. The Processing read leaves out an output whose work has ended, though Match still holds the identity it gave. Taking outputs from that read silenced a maker found by Check again, which the existing case caught.
- **Siblings of the gate:** `lotFields` is also read by Review, planning, outcomes and field questions, which ask what stands for a lot. None tells a session what it published.
- **Every wake decision:** `resumeOwed`, `groupNeedsWake`, `resumeWithdrawn`, `noticesSettling` and the runner's turn-end check. For a group each goes through `groupPendingInbox`, so all judge the same lineages. `selectWithdrawnOnly` and `selectPendingLineages` serve sessions with one lineage. `selectPendingGroups` passes a superset, and `groupNeedsWake` decides.
- **Order between a wake and its claim:** a notice that lands between them is young, so the claim puts the session back without a turn, and the sweep wakes it once that one settles. It can't loop, since each notice also wakes it at five minutes.
- **A lot that joins or leaves a group** changes the lineages at the next read. A held lot's notices neither wake the group nor keep it asleep, as nothing on that lineage is read.
- **Readers of an inbox item's `created_at`:** the wake predicate, the history pages' order and cursor, the span checks (`ownItemInSession` and the peer items) and the instruction list. Items of one lineage are written under its row lock, so time and sequence agree. An item written in the transaction that ends a lot's time in a session used to equal the end and be left out, and is now later and left out. In a joining transaction it equalled the start and was kept, and is now later and kept.
- **State:** nothing new is stored, so nothing new is cleared. The migration changes a default and no row.

#### The two-way sequence test

The generator now also draws two lots started on one Part, a lot linked to the other's Part, a Part with two makers found by its name, a company whose name an agent's starts, and an ending that merges two lots whose packaging differs and examines the result. With each fix turned off in turn it failed on the notice in question:

| Fix off | Runs before it failed | What it said                       |
| ------- | --------------------- | ---------------------------------- |
| B1      | 4                     | Told one of several the Part lists |
| B2      | 3                     | Told what nobody sent              |
| B3      | 2                     | Told of another lot's value        |
| B4      | 1                     | Told a value it didn't give        |

The deep profile then passed 40 runs from seed 1286080958 in 19 minutes. No run respells an MPN (N3) or publishes Research's catalogue choice; integration cases cover both. Its idle steps nearly always hold another pending item, so the quiet period rests on `lot-delivery.service.integration.test.ts`.

### Coordinator's pass on the round 1 fixes

- **Silence where a session should be told.** The gate compares the model's text with what was published. Both come through the same whitespace rule as Match's merged identity (`keyText`), so no published name is missed.
- **Merging and quantity.** A merged lot's quantity is the one the operator types, so its explicit "unknown" is always theirs. Only stock details are left unknown by a merge.
- **Settling across a group.** A younger notice another lane has already read still holds the group for its minute. The longest wait bounds it.
- **A wait list with nothing in it** can't reach the chat panel: the contract requires at least one.
- **No Examine lead.** #1368 closed with the plan's half fixed, so what is left here is #1490.

### Review round 2 (the same two Opus 5.6 subagents on `887ac9e62`)

**Rule and writers:** 1 blocking, 2 non-blocking.

- **R2-1 (blocking), what was left of B1.** The search reduced a Part to one MPN and maker by its own keys, and a later write judged against that. A lead that corrected itself to another manufacturer Part the same Part lists was told it was replaced, and so was a maker the Part lists under another MPN. The result now keeps every one listed, and `overridesOf` compares with all of them at each write. The key-based selector is gone. Both routes have cases that failed first.
- **Found in my own pass on that fix:** a Part whose one row has an MPN and another has none was read as sharing it. The Part now gives an MPN only when every row lists it.
- **R2-N1:** the sequence test's check accepted both routes. It now fails any told MPN or maker that the Part lists.
- **R2-N2:** a conflict with `main`, resolved in the merge.

**Waking:** 1 blocking, none other.

- **B1:** with `main`'s #1470, which limits the statements a browser read makes, the settling check's second count for each parked session went over the limit. One statement now returns both counts.

### Review round 3 (the same two on `73e83bd07`)

Nothing blocking. Waking: no findings. Rule and writers: two non-blocking, both fixed. `design.md` still described the removed selector, and one MPN spelled two ways on a Part could be told again when InvenTree listed them in another order, so the spelling told no longer depends on order.

**First full CI run (`7a985e2f9`):** one failure. `handlers.service.asks.integration.test.ts` still expected a lead to be told nothing when an answer replaces its quantity, which is what this PR changes. It now expects that one `override`.

## Implementation (PR-E)

### 9.1 What reads reliance, and where the values go (2026-12-27)

- **Research's brief** (`projectBrief`): the `identity` section lists the pinned identities, then the lot's `facts`. The `values` entry goes last. The claim seals it and each current read works it out again, both through `assembleBrief`.
- **Readers of `relies_on`** (`grep -rn "relies_on\|reliesOn" intake-server/src contracts/src frontend/src`), and whether values change them:
  - Read `sources` only, so no: `provenance.ts`, `inputs.repository.ts`, `stable-identity.service.ts`, `match/match.repository.ts`, `match/identity-work.service.ts`, `attempt-state.repository.ts`, `history-entries.service.ts` and the contracts' record projections.
  - Read `fields`: `selectProposalsOnFields` (changed: an output that names every changed value no longer matches by quantity) and the provisional check in `attempts.repository.ts` (changed: naming the quantity in `values` counts too).
  - The publish checks in `handlers.service.ts` (changed) and `ProposalDetails.tsx` (changed: says which values an output used).
- **Preparation's first locked step** is `checkedSelection`, straight after `lockedCapture`. Approval's is in `approvePreparation`, before it reads the claims. Both already call `valueNotices`.

### Readings chosen (PR-E)

- **An amendment names no values.** D4 said "only Research". A stale `research-identity/1` holds its lot in Match with no way out (#1282), and NS-9's rule is that a quantity never does that, so only `research/1` may name them. The refusal says so.

- **Another lot's value is refused as correctable, not `stale`.** The design's wording, "changed since you read it", would be untrue of it.

- **`value_reliance_required` and `facts_cited` are issue rules** under `validation_failed`, as the other refusals of `propose` are, not new error codes.

- **The reliance half runs without an Examine lead.** `fieldsSuperseded` skips an output that names the changed value, so without it that output would stay current. #1490 now covers overrides only.

- **A call that only looks names the app.** Preparation, Match's writers, the lead's lot-forming writes and a Research publish can't tell who changed a value, so their notice says `source_superseded` and blames nobody.

- **An answer in words skips nothing** in `fieldsSuperseded`; a number skips outputs that name the quantity. An edit names only `quantity` even if it changed the stock too.

- **The second override pass is unreachable through today's tools.** It covers a manufacturer exposed by a stale `research/1`, and no decision that gives a manufacturer lets Research choose one. It is kept as designed and tested on a lot whose mode the test sets.

- **The `values` entry is withheld whole** when an output its values are from rests on removed evidence. Research can then name no value until the lead publishes its facts again.

- **The provisional check reads both.** An output that names the quantity in `values` is provisional while a question about it is open, whether or not its `fields` name it too.

- **Research's guide rows didn't change**, only its pack rows. `synthetic-session/1`'s pack is left alone, as its turn is code.

- **The backstop's flow test** is in `prepare-selection.service.proposed-records.integration.test.ts`, not `manual.functional.test.ts`, whose tests run no sessions. It prepares over HTTP, with a quantity written to the database so no writer tells of it.

- **The synthetic Research turn now takes its mode from its brief.** A resumed turn with no `match` item went back to the mode its input was sealed in, so one woken by a value notice published an identity amendment instead of its output. Found by the extended stage-briefs flow; only the scripted session was affected.

### Rows to remove before running (PR-E)

A sealed Research brief written before this change has no `values` entry, and its session's pack asks for one. An earlier `research/1` that names `quantity` has no `values`, so it goes stale by the coarse path as before. Existing batches are test data: remove them with `pnpm dev:wipe-batches` before starting the new version. Migration 0110 itself only replaces pack rows and runs on the existing database.

### Impact check (PR-E)

- **Who works out a reference** (`grep -rn "valueInForce(\|valueRef(\|lotValues(\|valuesInForce(\|latestFacts("`, tests excluded): `lotValues` is the only caller of `valueInForce` and `valueRef`. It is reached from the brief (`brief-values.service.ts`), the publish check (`relied-values.service.ts`) and the reliance half (`value-reliance.service.ts`), which preparation also runs. The override half reads the same `latestFacts`.
- **Who marks outputs stale by field** (`grep -rn "fieldsSuperseded("`): a Review edit (`tellChangedLots`), a lot or record edit (`applyEdit`) and a number answer now pass the changed field. The same-item branch is a new call (`quantityFollowedCount`). Unchanged, as each is about identity or can't name a value: the Part choice, the lead's relink and an answer in words.
- **Who runs the rule** (`grep -rn "valueNotices("`): all ten callers of PR-D get the reliance half. Those that know who changed the value pass it: the operator's commands and answers, and `publish` for an `examine-facts/1`.
- **Order.** The first call of a write stales by value before the coarse stale rows are written, so an output with both a changed value and another reason to be stale gets one stale row, by value, and the coarse path then finds it stale already. A same-item mark broke this until review round 1: it staled by observation inside the edit, before the call.
- **State.** No new stored field but `relies_on.values`, which is immutable. The stale row is what stops a second notice.
- **Lots that share a Part, merged lots and several makers:** the four values are per lot and never read from the Part. An override's identity fields have no references.
- **Older browser builds** read neither `relies_on.values` nor the `values` brief entry (read level 18, as `main` has taken 17).

### The sequence test (task 11)

- Added events: Research reads its lot's values, publishes `research/1` with or without them from its last read, preparation runs, and the lead gets a value notice too long for one item. In most runs it starts with Research identifying a lot, a new-Part decision, two outputs and a change to one of their values; left to chance, Research's work was nearly always taken over first.
- Added checks after every step: a current output names no value that has changed; each output a changed value made stale has its session told that value; nothing else is told; a session gets at most one value item a write; a brief's values and references are the operator's or the last facts record's, worked out apart from `valueInForce`; and value items, in parts too, wait like overrides before they wake a session.
- With the reliance half switched off, the test fails.
- The deep profile found two faults, both in the test's own model and both there before, reached by the longer runs. A new-Part decision keeps the lot's draft as the operator named it, and the record forgot that name. And a lot linked to another Part has no decision about that Part until its search settles, but the model expected the override at once. The settle tells it.

### Coordinator's pass (PR-E, before review round 1)

Two things changed.

- **A session that named no value** but relied on an output that did was told every value the write changed, on any lot, and to name them itself. No session can rely on another's Research output today, so nobody could be told it. `relianceNotice` now tells such a session only that what it relied on is stale.
- **The provisional check** missed an output that named the quantity only in `values`. A case failed first.

Also traced, and sound: every caller that passes `changed` runs `valueNotices` later in the same transaction; a retired lot passes none; a quantity cleared by the operator falls back to the lead's and moves the reference only if they differ; an output citing one field under two references is refused, since one of them must be old; a replaced attempt's outputs are told on their job's lineage, once; the publish check runs under the capture lock every change of a value takes.

### Review round 1 (PR-E)

Two Opus 5.6 subagents on `4c33acdfa`. Both reproduced the two blocking findings, and each case failed first here.

1. **A same-item mark, for an output that also cites the observation** (blocking). The mark staled the output by its observation before the operator's quantity followed the count, so its session never heard the new quantity. The mark's notices, and the coarse quantity's, now wait (`tellLater`) until the edit's first `valueNotices` call. This was chosen over leaving such outputs out of `selectProposalsOnObservations`: an output that names the quantity and cites another output that saw the observation would still have been staled by the cascade. An output whose quantity didn't move still goes stale by its observation.
2. **`used` read the operator's setting where the value was Examine's** (blocking). With a quantity "Not selected", or a stock detail merged lots disagree on, `briefValues` gave Examine's value as accepted. When Examine hadn't determined it, the schema refused the brief, so the lot was never claimed. It is now blank. A lot added by hand with nothing chosen inherits the unset default, and was already blank.
3. **Evidence reached only through an observation set** still gave the values, facts and identity read from it. One helper now covers all three (`selectProposalsOnSetsHolding`). It reads the cited lot's observations as they are now, and for an identity those it kept. See the limit below.
4. **No `values` entry.** Both refusals that point at it, and the pack, now say what to do without one. 0110 was edited in place and the digests moved.
5. **The sequence test:**
   - Research's outputs sometimes cite the lot's first observation, and an opening script reaches finding 1. With the old order the test fails ("stale and untold").
   - An output that nothing touched must stay current. With `fieldsSuperseded`'s `changed` skip removed, it fails ("stale for nothing").
   - "Nothing else is told" covers every session of the batch, except the items the test sends itself.
   - Each value in force, each told `to` and each brief value is compared with `ValueRecord`, which knows only what was sent and published.

**Writes that move a value, searched for finding 1.** Every caller that writes a stale row was listed with `grep -rnE "(fieldsSuperseded|observationCorrected|observationRemoved|lotRegroupedNotices|evidenceRemoved|cascadeAll|supersede|settleOutcomeStages|insert[A-Za-z]*Stale)\("` in `intake-server/src`:

| Where                                                                          | Moves a value in the same transaction?                                                                           | Before the first call? |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `sameItemChanged`, `quantityFollowedCount`                                     | Yes, the operator's quantity                                                                                     | Was; now after         |
| `retainCorrection` (an observation edited, or a suggestion accepted)           | No. The operator's quantity follows only a same-item mark                                                        | Yes, harmless          |
| `bumpObservationSet` (a move by the operator, or a lead session's regroup)     | No for a live lot. A split or merge retires its lots, and an output about a retired lot is told nothing by value | Yes, harmless          |
| `partRelinked` (the lead links another Part)                                   | No                                                                                                               | Yes, harmless          |
| `tellPartChoice`, `tellChangedLots`, `applyEdit`'s own `fieldsSuperseded`      | Yes                                                                                                              | No                     |
| `answerSessionQuestion`'s two `fieldsSuperseded`                               | Yes                                                                                                              | No                     |
| `settleOutcomeStages` (answers and settling)                                   | No                                                                                                               | No                     |
| `evidenceRemoved` (the media edit)                                             | No. Values stand on the last facts record, stale or not                                                          | No call in this write  |
| `stable-identity.service.ts` (an identity or facts published, pins that broke) | A facts record can, but it stales only earlier facts, which no output may cite. An identity moves none           | Yes, harmless          |
| `lotRegrouped` (`regroup.service.ts`)                                          | No. It is reached from `bumpObservationSet`                                                                      | Yes, harmless          |
| `addSupersededStale` (an amendment `identity-work.service.ts` can't merge)     | No. It stales the amendment itself                                                                               | Yes, harmless          |

**Impact check of the fixes.**

- **Readers.** `applyObservationEdit` and `applyLockedCaptureEdit` each have one caller. `lockCaptureForEdit` has two in the server: `applyEdit`, which sends the later notices, and the answer route, whose edits are quantities and notes and leave none. `publish` refuses an edit that still has some, so a new caller can't lose them. `withoutRemovedMedia` has three (a brief read, the session history and the opening), and all get the wider withholding. `used` is read by the pack and by `BriefValues.tsx`, which words blank as "not used".
- **Siblings.** A same-item mark on a retired lot passes no changed value, as `tellChangedLots` does, since `valueNotices` skips retired lots.
- **Order.** The lead's `override` for the followed quantity now comes before its notice of the mark.
- **State.** Nothing new is stored. The later notices live for one transaction.

**Coordinator's pass on these fixes.** The first version of finding 3's query asked only whether the lot holds an observation on removed evidence. A lot keeps such an observation, so an identity and facts published again after the removal were withheld too, and Research could never be given them. It now asks this only of stale outputs, since a removal makes everything resting on it stale. The case that republishes failed first. Facts published after a removal and then made stale, as by a recount, are withheld until the lead publishes again.

**Limit, filed as [#1525](https://github.com/MitchReyno/InvenTree-Importer/issues/1525).** A facts record doesn't keep which observations its set held. If an observation leaves the lot, its photo is then removed and the lead hasn't published the facts again, the values read from it are still delivered unless the record names it. Closing this needs the set's members kept with the facts, as `processing_identity_basis` keeps an identity's.

### Review round 2 (PR-E, the same two on `b9d72c270`)

Nothing blocking, and four non-blocking.

- Nothing tested that `publish` refuses an edit with a notice still to send. A case now does.
- The sequence test would have counted a server's value item sent in parts as new at every step. It now goes by the whole item.
- The pack told Research to use no value without a `values` entry, though an inbox item can give one with its reference. It now says so, in 0110, and the digests moved.
- A stale amendment built on an identity that rests on a removed photo is still delivered. This was so before the change and is filed as [#1526](https://github.com/MitchReyno/InvenTree-Importer/issues/1526).

## Implementation (PR-F)

### Task 12: the live VM check, 2026-12-29

One batch on `bench-agent-m1-local`, with Mitch's go-ahead: four photos of bagged diodes, `claude-haiku-5-5` for every stage (the saved default), `main` at `c1640a0b3`. Edits and answers went through the API that Review uses. Nothing was approved or written to InvenTree. Times are UTC. The evidence is the CLI's own transcripts, the inbox and the session history.

**(a) holds: a notice sent during a turn is shown and acted on in that turn.** Examine had given a lot 30, and was publishing for the others when the quantity was set to 37.

| Time     | Event                                                                                |
| -------- | ------------------------------------------------------------------------------------ |
| 05:32:24 | The `override` item is written                                                       |
| 05:32:25 | The CLI takes it on stdin                                                            |
| 05:32:31 | The CLI shows it to the model, once the tool calls of the current step have returned |

Examine carried on with the other lots and never published that quantity again. Its turn was interrupted twice more, once by the worker stopping (below) and once cancelled; at the end it reported "1N914B quantity stays at operator's 37".

**(b) is shown, not lost.** A message was sent while the model wrote its last text, with no tool call after it. The CLI took it at 05:50:59, finished the text at 05:51:08, then gave the message to the model as a further step in the same process. The model answered it, and only then did the turn settle and acknowledge it. The item was a chat to an Images session; an override travels the same way (`deliveryLoop`). Codex was not run: it would have meant changing Mitch's saved agents.

**After the lead had finished.** A packaging was set to "Tube, sealed" where Examine gave a bag. The idle session woke about 65 s later, after the quiet period, and republished nothing. It asked one question that blocks approval, as the photo shows no tube. It also flagged a problem with an NSN and suggested a recount of a lot whose quantity had been changed. An earlier test message had told it to call no tools, so it asked only once that was lifted.

**Research, a changed value.** Research had named a lot's quantity (5) and packaging. The quantity was set to 8: the output went stale and one `value` item was written in the same write. The idle session woke after the quiet period and published "Quantity: 8, as the operator's count" with the new reference, 86 s after the edit. It was told once.

**How often values were given and named.**

- Examine gave quantity and packaging for all four lots. It gave a date code for one and "could not determine" for three. It left condition out of all four, which the contract allows.
- Two of Research's results used none of the values, and named none.
- Five used them. Three named every value they used, one named the quantity but not the packaging, and one named neither.

**What was wrong: Research wrote an old value from memory.** The result that named neither said "Count not settled: about 30 loose bodies", 16 minutes after the operator had set 37. Its session had read the lot before the edit. It hadn't named the quantity, so it wasn't told, and a result that names nothing can't be refused or go stale. In three of the other four, Research called `read_lot` first and had the current value. In the fourth, the notice gave it.

**Fix (12.2), migration `0112`.** Research's pack now says to call `read_lot` before writing one of these facts anywhere, a note included, and to take none of them from an observation or photo. Not run live with the new words. It lowers the chance and doesn't remove it: see Open items.

**Not caused by this change.** The Mac was at a load average of 40 to 65 for the first part, from other test runs.

- [#1551](https://github.com/MitchReyno/InvenTree-Importer/issues/1551) (Medium, pre-existing): one inbox read that timed out ended Examine's first turn.
- [#1552](https://github.com/MitchReyno/InvenTree-Importer/issues/1552) (Medium, pre-existing): one connection timeout stopped the agent worker, and `pnpm dev` with it.
- One Examine session failed when the provider refused a test message that asked how it had decided each value. It was started fresh.

### Task 13: no change needed

(b) shows the item on the Claude CLI, so settlement already meets "A steered item is acknowledged only once the agent could see it" there. For Codex this rests on the code: a steer that misses the turn is refused and stays pending. So 13.2 to 13.4 are not needed. This was to be PR-G. It is recorded here instead, since a pull request for one note would add nothing.

### Review round 1 (PR-F, an Opus 5.6 subagent on `0cca0babf`)

Nothing blocking, and five non-blocking, all fixed. The reviewer rebuilt both packs from the migrations and got the same digests.

- The pack didn't say what to do when the entry has no value for a field, or that the entry may be on a later page of `read_lot`. It now says both, and the digests moved again.
- Task 13's record claimed more than a Claude-only run shows. It now says what Codex rests on.
- One mention of PR-G was left, and three links had the wrong label.

### Rows to remove before running (PR-F)

Research sessions sealed under the old pack digest are refused at claim. Clear the batches with `pnpm dev:wipe-batches`.

### Impact check (PR-F)

- **The pack.** Its readers are the claim's digest check (`stagePacks`, moved for both profiles), the stage-policy test, and the session's prompt. Both edited sentences are in `shared-vm-agent/4` and `native-agent/3`; a read-only query on a migrated database gave both digests and confirmed both replacements.
- **Tried to break it.** `read_lot` is a tool both profiles give Research. With no `values` entry the next sentence still says to use none. A `value` item still gives the value and its ref, and reading again returns the same or newer. An extra read costs one call, only when a fact is used.
- The two `TODO` comments change no behaviour.

### PR-Z: sync and archive

- **`main` had changed once under the delta.** "Resume idle sessions for pending input" gained an exception for a message that names the old session (#1348). The delta now keeps it. The history of the other eight replaced requirements since 2026-12-20 shows nothing else that the delta would drop.
- **The overlap check's four errors.** This change syncs first, as it is built. `bi-048-match-with-examine` ("Stage tool sets") and `bi-011-remove-unused-legacy-code` ("Processing overview") now carry its words. `revalidate-stale-lots-in-session` was already written on top of its two. The check's warnings name other changes to the same files, none to the same requirement.
- **Limits without an owner** were filed as issues, listed below. `TODO` comments mark those that sit at one place in the code.

### PR-Z: review round 1 (an Opus 5.6 subagent on `50fe21802`)

One blocking finding and three non-blocking.

- **Blocking: the specs and the code disagree on answers.** A question answered with a new quantity and another step tells Research only the quantity. PR-E caused it: `valueNotices` makes the output stale first, so `fieldsSuperseded` skips it. Round 2 (on `559aa5be4`) added that an answer confirming the same number isn't told to Research at all. The specs are right, so it is filed as [#1580](https://github.com/MitchReyno/InvenTree-Importer/issues/1580) with a `TODO`, and the specs stay.
- Fixed: three requirements outside the delta were no longer true or complete. They are "Long revisions point to the brief" (overrides and values keep theirs in the item), "Need-you panel" and "Problems route to their owner" (both left out flagged problems). The delta carries them now.
- Fixed: two issues had no origin.

## Open items

Introduced by this change:

- [#1490](https://github.com/MitchReyno/InvenTree-Importer/issues/1490) (Medium): with no Examine lead, a batch's sessions aren't told of overrides.
- [#1569](https://github.com/MitchReyno/InvenTree-Importer/issues/1569) (Medium): Research can use a value without naming it, and then isn't told when it changes. Seen in the live check; #1565's wording makes it less likely.
- [#1570](https://github.com/MitchReyno/InvenTree-Importer/issues/1570) (Low): Research isn't told when the operator edits its Part values (NS-5, option B).
- [#1571](https://github.com/MitchReyno/InvenTree-Importer/issues/1571) (Low): an override exposed by deleting evidence is told late (design D8).
- [#1572](https://github.com/MitchReyno/InvenTree-Importer/issues/1572) (Low): a manufacturer part confirmed for a lot isn't told to the agent that gave another.
- [#1573](https://github.com/MitchReyno/InvenTree-Importer/issues/1573) (Low): Records doesn't show the question that blocks a lot's approval.
- [#1525](https://github.com/MitchReyno/InvenTree-Importer/issues/1525) (Low): Research can read a value from a deleted photo whose observation had already left the lot.
- [#1476](https://github.com/MitchReyno/InvenTree-Importer/issues/1476) (Medium): Review keeps an empty answer form open for a question that has closed (#1354).
- [#1511](https://github.com/MitchReyno/InvenTree-Importer/issues/1511) (Low): approval and preparation lock a job before the media revision, against the documented order (#1469).
- [#1580](https://github.com/MitchReyno/InvenTree-Importer/issues/1580) (Medium): an answer that gives a quantity reaches Research without its other steps, or not at all when the number is unchanged (#1520).
- [#1295](https://github.com/MitchReyno/InvenTree-Importer/issues/1295) (Low): the Re-examine warning stays on a lot after its facts are published again. It couldn't be told whether this change caused it.
- [#1326](https://github.com/MitchReyno/InvenTree-Importer/issues/1326) (Low): no test covers an operator identity revision used twice. The same is true of this one.

Pre-existing:

- [#1282](https://github.com/MitchReyno/InvenTree-Importer/issues/1282) (High): a stale amendment can hold a lot in Match with nobody asked to release it.
- [#1316](https://github.com/MitchReyno/InvenTree-Importer/issues/1316) (High): Check again undoes an operator's MPN correction once the lot is on an existing Part.
- [#1294](https://github.com/MitchReyno/InvenTree-Importer/issues/1294) (Medium): accepting Examine's count suggestion can still stale the identity.
- [#1324](https://github.com/MitchReyno/InvenTree-Importer/issues/1324) (Medium) and [#1325](https://github.com/MitchReyno/InvenTree-Importer/issues/1325) (Low): an operator's lot can lose its identifiers, or take a note's keys, in two rare orders.
- [#1526](https://github.com/MitchReyno/InvenTree-Importer/issues/1526) (Low): an amendment resting on a deleted photo through Examine's identity is still given to its session.
- [#1551](https://github.com/MitchReyno/InvenTree-Importer/issues/1551) and [#1552](https://github.com/MitchReyno/InvenTree-Importer/issues/1552) (Medium): one slow inbox read ends a turn, and one database timeout stops the agent worker.
- [#1574](https://github.com/MitchReyno/InvenTree-Importer/issues/1574) (Low): whether Codex shows a message it accepts at the very end of a turn wasn't checked.

Owned by other changes:

- The interim release on a reading or region change (NS-3, NS-7): [`revalidate-stale-lots-in-session`](../2027-01-02-revalidate-stale-lots-in-session/).
- Recording which attempt acknowledged an item, if it needs proof that a session never saw a lot: [`bi-068-join-running-lot-group-sessions`](../../bi-068-join-running-lot-group-sessions/) (design "Reuse by BI-068").
