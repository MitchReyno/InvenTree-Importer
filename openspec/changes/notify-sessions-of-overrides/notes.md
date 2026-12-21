# Notes: notify sessions of overrides

Planning only so far: no implementation has started. This file holds Mitch's decisions, what planning found in the code, and the adversarial passes before review.

## Decisions

Mitch answered NS-1 to NS-7 on 2026-12-21 and added NS-8, which he revised the same day. Each is recorded here in substance, with the option chosen, and is folded into the proposal, design, specs and tasks.

### NS-1. Which values get per-value reliance: B (2026-12-21)

Value reliance covers quantity, packaging, date code and condition. MPN and manufacturer stay on the identity revision pin. Design D4, D5.

### NS-2. Whether a notice wakes a finished session: C (2026-12-21)

An idle session is woken by `override` and `value` notices alone once the newest is a minute old, or the oldest five minutes old. Any other item wakes it at once and carries them along. Design D7. Mitch added in-turn delivery the same day; it is recorded as NS-8.

### NS-3. Which observation edits make the identity stale: interim B (2026-12-21)

Count and same-item corrections no longer make the identity stale: they reach the facts, and the lead is told to publish the facts again. Reading and region corrections still make the identity stale and release the lot, as today. Joining or leaving the lot, evidence removal and retirement are unchanged.

This is an interim. Mitch's intent for a reading or region change is not release: the existing Research or Images session should be told that the lot went stale and why, and decide on a full or partial redo, either marking its earlier output valid for the new revision or publishing a revised one. That belongs to a new change, [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/), not this one. Design D6.

### NS-4. Whether the originator is told of every override: A (2026-12-21)

The session that gave the value is told only when the operator's value differs from the agent's. Keep, Confirm and accepting an estimate tell nothing. Design D1, D2.

### NS-5. Which overridden values tell the session that gave them: A (2026-12-21)

The six fields that ask: MPN, manufacturer, quantity, packaging, date code and condition. Research's Part values (option B) stay a follow-up, under "Open items". Design D2.

### NS-6. Whether a changed value stales the outputs that used it: B, with responses (2026-12-21)

A changed value makes the outputs that named it stale and tells their session; the lot is not released. Mitch added that the told session, and the originator of an overridden value, must be able to respond: ask a question that blocks approval, suggest other changes, or flag a problem the value change causes elsewhere in the lot. A flagged problem blocks approval until it is resolved. The notice text tells the session it may do these things. Design D3, D12.

What exists, checked on 2026-12-21: `ask` (`agents/tools/handlers.service.ts`) posts a question that never blocks ("Questions do not block: the attempt keeps running on the stated assumption"); a released lot supersedes its open questions (`supersedeJobAttempts`). Nothing blocks approval on an agent's question: BI-071 adds blocking issues only for asked fields (`field_unanswered`) and provisional values (`value_unconfirmed`). Review's deterministic warnings (`no_supporting_evidence`, `possible_duplicate_part`, `review/model.ts`) need a fix or a reasoned dismissal, but they are derived from facts, not raised by a session. No session can raise anything that blocks approval today. The plan reuses `ask` with an approval flag, reuses Review's blocking-issue list and the reasoned-dismissal pattern, and adds one table for flags.

### NS-7. Whether an unchanged identity republish still releases the lot: deferred (2026-12-21)

Deferred to [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/).

### NS-8. In-turn delivery: B, keep today's steering (2026-12-21)

No new delivery path. Override and value notices reach a running turn through today's steering (Claude's stdin stream, Codex `turn/steer`, polled every 500 ms), the `pending_inbox` count with `read_inbox`, and resume under NS-2's quiet period. The live VM task verifies that a real agent acts on a steered notice mid-turn, and finds whether an item the Claude CLI accepts as the turn ends is lost; a fix follows only if it is (task 13). Design D11.

History: Mitch first asked for the waiting items to be carried in app tool results, as a Settings › Agents setting on by default. On learning that steering already gives the text mid-turn, he chose to keep steering and add the live check instead ("Keep steering + live check").

## Planning

### What the plan found in the code (2026-12-21)

- Notices are per lineage, not per attempt, so a lot's notice waits for whichever session holds the lot next (`selectLineageLive`). The originating "session" is therefore the job lineage of the proposal.
- `appendSessionInbox` treats a repeated key with a different payload as a conflict, so a notice sent from two places with different brief revisions would fail. The plan uses one key per write and dedupes by the `pair` inside the changes, as `selectOutcomeSessions` already dedupes `match` changes.
- The operator's packaging, date code and condition are not in any session's brief (`BriefLotEditEntry` carries quantity, Part link and exclusion only), so a Research session cannot see them today. The `values` entry fixes that for Research.
- Capture runs its notices before taking the stream head ("Notices take job locks, so they come before the revision takes the stream head", `capture/capture.service.ts:1353`), so `valueNotices` must run there, not in `publish()`.
- `groupPendingInbox` feeds both the wake decision and the `pending_inbox` count in tool results (`handlers.service.ts:931`), so the quiet period cannot go in it.
- A Match decision tells only Research and Images (`selectOutcomeSessions`); the lead never hears that the operator chose a Part with another MPN.
- Found while planning, outside this change: session history words every revision as "The app told the session about your correction to …" (`frontend/src/components/processing/history/HistoryEntryDetails.tsx:77`), though Match and Examine also send revisions. This change adds more revisions not made by the operator. Candidate known issue (Low, wording); not filed, since this is a planning-only session.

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

Not resolved by the plan, and left to implementation with a task: which lock the currentness entry points reached from media edits hold (task 5.1), whether preparation's first locked step holds the capture lock (task 9.1), the grants of the agent writer role for stale rows and inbox items on the facts publish path (task 5.1), and the model's cost per write (task 5.4).

### Adversarial pass after Mitch's decisions (2026-12-21)

What changed: NS-3 became an interim (reading and region still stale and release; count and same-item do not); NS-7 moved to `revalidate-stale-lots-in-session`; blocking questions and flags (D12); and, after NS-8 was revised, no new delivery path (D11) but a live check of steering with a conditional fix. The in-result delivery design drafted earlier that day was removed with its setting, columns, requirements and tasks; its pass is not kept, since none of it remains.

Tried against delivery by steering, and what was folded in:

- **An override arriving while a turn runs.** `deliveryLoop` polls every 500 ms and steers the item; Claude shows it after the next tool result, Codex at the next provider request (archived `simplify-intake-entry`, "In-turn delivery"). Whether the agent acts on it was never checked on a real session: the live check's (a).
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

## Open items

- **Live check decides task 13.** Whether an item the Claude CLI accepts as a turn ends is shown or lost (task 12's (b)); task 13 fixes it or records no change.
- **Unverified: models act on steered notices** (task 12's (a)). If they do not, it is raised with Mitch before PR-Z.
- NS-5 option B: Research is not told when the operator edits its Part values. Follow-up change to be briefed.
- NS-3's intent and NS-7: owned by [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/), brief written 2026-12-21.
- The history wording found above, as a candidate known issue.
- BI-068 adds the acknowledging attempt to `agent_session_ack` if it needs proof that a session never saw a lot (design "Reuse by BI-068").
