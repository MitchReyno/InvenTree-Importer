# Implementation notes

Planned; no delivery PR has started.

## Changes to the plan

### Split from `bi-048-match-with-examine` (2026-12-11)

Mitch decided on 2026-12-11 to split "Match with Examine" into four changes, so each is planned and reviewed on its own. This change holds the Something else follow-ups part. See [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#changes-to-the-plan) for the whole split.

| Task here                             | Task in `bi-048-match-with-examine` before the split |
| ------------------------------------- | ---------------------------------------------------- |
| 1. Something else to the Examine lead | 6                                                    |
| 2. Sequence test: follow-ups          | 7b                                                   |
| 3. Live VM check of a follow-up       | The follow-up part of 10                             |
| 4. Sync specs and archive             | 11 (this change's share)                             |

- Old PR-D became PR-A, and the follow-up part of old PR-E became PR-E.
- PM-1 and PM-5 moved here with their recommendations and alternatives unchanged.
- Two state-table rows were split: the `follow_up_id` and `reply` columns of `processing_match_advice`, and the `match_follow_up` inbox kind, moved here from `bi-048-match-with-examine`'s rows. This change's migration adds those columns.
- `bi-048-match-with-examine` modifies "Match questions are pinned" for advice. So that no two of the Match changes modify the same requirement, this change states a follow-up reply's pinning in its added requirement "When a follow-up ends".
- The activity popover requirement was split: this change keeps the follow-up half; `bi-050-match-provisional-answers` keeps the provisional answer half.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Plan review

Rounds 1 and 2 of the combined plan, in [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review), shaped this part: Research-owned Something else routed to a lead that can't run and follow-up state without an identity (round 1), and one follow-up context check for reply and `ask`, with every end path listed (round 2, finding 9).

### Round 1 (2026-12-11, gpt-6.2-sol on 67a86064)

The review covered all four changes; see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review) for the round's other findings. This change's:

- **Finding 5 (blocking), this change's part.** Fixed: task 2 extends the base generator (BI-048 task 4, as BI-050 extends it) with follow-up events, Review rebinds with the drift sweep held back and lot retirement, in the gaps between the lead's separate tool calls. The scenario tests stay.
- **Finding 6 (blocking): a reply could land between a Review rebind and the drift sweep.** Confirmed: `requestDriftedSearches` (`processing/match/commands.ts`) moves Match's pins only when it runs, and the operator's answer compares the live binding (`answerRefusal`, `processing/match/answers.ts`). Fixed: the follow-up pins the lot's binding, and its context check compares the live Capture binding, identity currentness and lot retirement under the same locks before a reply or ask. Regressions: a rebind with the sweep held back refusing a reply and an ask, and a retired lot refusing both. The rule is the added requirement "Follow-up actions are checked against the lot", with a scenario.
- **Finding 7 (blocking): a linked `ask` wasn't bound to the follow-up's lot.** Confirmed: `ask` accepts a batch-wide subject or another live subject from the lead (`agents/tools/handlers.ts`). Fixed: the subject comes from the locked follow-up, a mismatch is refused with `follow_up_subject_mismatch`, and a returned existing or replacement question is linked only when it is open, about the same lot and from the same lineage. Regressions: wrong-subject asks, a returned question about another lot, a returned replacement about the same lot. The same added requirement states the rule, with a scenario.
- **Finding 8 (blocking): a planned conversion to a modified "Stage rows in workflow details".** Fixed: the conversion is removed from the design and task 1. "Follow-ups in the activity popover" stays a distinct added requirement, now worded as the exception to the generic hold wording, with Examine's owning row and the queued successor rows (Research and Images) stated separately. Strict validation flagged it as too long, so the open-question case became its own added requirement, "Examine's follow-up question in the activity popover".

**Pre-review impact check.** Line numbers are at 67a86064, before the fixes.

- Search: `grep -rn "modified block\|turns its own popover\|Stage rows in workflow details"` over the four changes → this change's `design.md:103`, `tasks.md:50`, `bi-050-match-provisional-answers/design.md:155`, and the history in `bi-048-match-with-examine/notes.md`. The three live mentions now keep distinct added requirements; a second run finds only the new wording.
- Search: `grep -rn "follow-up context check\|asked_question_id"` over the four changes → this change's `design.md` (context check, ask, linked ask after the end, projection, state table) and `tasks.md` scope. Each now carries the binding pin and the subject rule; the state table's follow-up row gains `binding`, and `asked_question_id`'s invariant names the lot and lineage.
- Siblings that accept an agent action on a held lot: `match_advice`'s advice path checks `questionAnswerableNow`, which already compares the binding (BI-048); the correction tools carry their own pins and end the follow-up through `requestSearch`. No other path links a question to a follow-up.
- Set and clear: the new `binding` pin is set with the follow-up and never changes; a refusal for drift leaves the follow-up open, and the drift sweep's `requestSearch` ends it, in its own later transaction.

### Round 2 (2026-12-11, gpt-6.2-sol on 028b350c)

The review covered all four changes; see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review) for the round's other findings. The restructure of `bi-049-match-outcome-levels`' apply side doesn't reach this change, which depends only on BI-048 and BI-050. This change's:

- **Finding 8 (blocking): the two popover requirements disagreed while a linked ask was open.** Verified: "Follow-ups in the activity popover" forbade counting the lot as waiting for you throughout the follow-up, while "Examine's follow-up question in the activity popover" required that count while a linked ask is open, and the design keeps the follow-up open then. Fixed: the owning row's two states are mutually exclusive on one predicate, whether the follow-up's `asked_question_id` names an open question. The first requirement now covers only a follow-up with no open linked ask; the second says the owning row counts the lot as waiting for you and doesn't also say it waits for the follow-up. Both keep the successor hold, and both keep BI-022's rule that a successor stage that has already finished the lot doesn't count it as held, with a scenario. The design's Projection gives the two states as a table; task 1's scope and the `match-work` fast test cover each state, the hold in both and a finished successor.

**Pre-review impact check.** Line numbers are at 028b350c, before the fixes.

- Search: `git grep -n -e "waiting for you" -e "Waiting for you" -e "asked_question_id" -e "held for Examine"` over the four changes → this change's `design.md:44,55,57,68,69`, `specs/header-workflow-status/spec.md:7,13,17,23`, `tasks.md:48`, `notes.md:48` (history), and `bi-050-match-provisional-answers/specs/header-workflow-status/spec.md:7`. `design.md:44,57` and the spec are rewritten to the two states; `design.md:55,68,69` (the linked ask after the end, the state table) still hold, since an ended follow-up leaves no hold; `tasks.md:48` is unchanged scope. BI-050's popover line counts a provisional answer as settled, a `decided` lot, which never has a follow-up, so the states don't overlap.
- Search in `intake-server/src`: `processing/match/work.ts` → `matchWork` already projects held lots and an answerable set (`work.ts:91,101,159,221`); the follow-up states extend that one projection, so the popover and Processing › Match read the same counts.
- Siblings: BI-022's "Stage rows in workflow details" (finished successors not held) is kept by reference, not modified, so the overlap rule still holds.
- Set and clear: no stored field changes; the states are derived from `follow_up_id` and `asked_question_id` on each read.

### Round 3 (2026-12-11, gpt-6.2-sol on 4cf729fd)

The review covered all four changes and found 8 blocking findings and two non-blocking ones; see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review) for the others. This change's:

- **Finding 8 (blocking): one `asked_question_id` could lose an open ask.** Verified: `ask` can insert a second distinct question without replacing the first (`agents/tools/handlers.ts:3341–3357,3372–3432`), so overwriting the pointer and answering the second first would stop the lot showing Waiting for you while the first was open. Fixed: each linked ask is its own immutable `processing_match_follow_up_ask` row, and the waiting state is derived on each read from whether any linked question is open now, counted once per lot. "Examine's follow-up question in the activity popover" says so, with a scenario of two questions answered out of order; the PG test and `match-work` fast test cover both orders; the generator adds second and replacement asks and answers in any order, with the invariant that the lot waits for you exactly when some linked ask is open.
- **Non-blocking: the delivery gates named file classes, not files.** Fixed: each delivery PR's gate names the fast and PG test files (existing and planned), the one-file PG command and the expanded frontend commands (`pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`). The command `pnpm --filter @invimport/intake-server exec tsx --test --test-global-setup=tests/support/global-setup.ts <file>` follows the `test:pg` script's flags and is planned, not yet run.

**Pre-review impact check.** Line numbers are at 4cf729fd, before the fixes.

- Search: `git grep -n asked_question_id` over the four changes → this change's `design.md:44,55,57,75,76`, `tasks.md:48`, and history in `notes.md:48,56,60,63`. All live matches now use the link rows; `design.md:75`'s column list drops the field and `76` becomes the link table's row. The history keeps the old name.
- Search: `git grep -n -e "linked ask" -e "that question"` over this change → `design.md:44,55,62,93,96`, `specs/header-workflow-status/spec.md:23,29`, `tasks.md:49,51,53`. Each now reads "any linked ask" or names the second ask, except `design.md:55` (the linked ask after the end), which still holds, and `spec.md:29`, a one-question scenario that still holds. `spec.md:7` ("no open question Examine asked for it"), outside the search, already reads as any.
- Search in `intake-server/src`: `grep -n "replaceQuestion(\|coveringQuestion("` in `agents/tools/handlers.ts` → the replacement path supersedes the replaced question and the covering path returns an existing one; both are linked only after the existing checks, and a superseded question is no longer open, so the derived state follows it.
- Set and clear: link rows are inserted under the follow-up context check and never cleared; the waiting state is derived, so no stored field can go stale when a linked question is answered or superseded.
- Siblings: BI-050's popover line counts `decided` lots, which never have a follow-up, so the two counts still can't overlap.

### Round 4 (2026-12-11, gpt-6.2-sol on 9058cb38)

The review covered all four changes and found 8 blocking findings and one non-blocking one; see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review) for the others, Claude's decision to fold findings into their owning tasks, and the review bar for round 5. Findings 7 and 8 are this change's:

- **Finding 7 (blocking): an ordinary `ask` could replace a linked ask and drop the link.** Verified: a same-lot `ask` with `replaces` and no `follow_up_id` supersedes the replaced question (`agents/tools/handlers.ts:1967–1996`, `requireReplaceable`; `2080–2097`, `replaceQuestion`), leaving an open but unlinked replacement. Folded: replacing a question linked to an open follow-up either inherits and validates the active link or is refused without the follow-up ID; the delivery PR picks one and records it (design, "A replacement through ordinary `ask`", state table). Task 1 names a PG regression, and task 2's generator adds the omitted-ID replacement.
- **Finding 8 (blocking): the spec promised a late answer the answer path refuses.** Verified: `answerSessionQuestion` refuses `stale_question` unless the question's attempt is the job's current one (`processing/session-answers.ts:239–258`), and a replaced attempt's open questions are superseded (`processing/supersede.ts:67–72`; `staleOpenQuestion`, `processing/job-state.ts:157–167`). Fixed in the spec: the late-answer sentence moves from "When a follow-up ends", which strict validation then flagged as too long, to a new added requirement, "Answers to a follow-up's questions after it ends": delivery only while the asking attempt is current; once it is replaced, the old ask closes, with no transfer. Scenarios: "A late answer after Check again" and "A late answer after Start fresh". The design's "A linked ask after the end" splits the two cases, and Projection's "open now" uses `staleOpenQuestion`. Task 1 names the Start-fresh regression.

**Pre-review impact check.** Line numbers are at 9058cb38, before the fixes.

- Search: `git grep -n -e "late answer" -e "replacement ask" -e "open now" -e "after the end"` over the four changes → this change's `design.md:44,55,57,76,96,101`, `tasks.md:49,51,63`. `design.md:44` gains the ordinary-`ask` rule; `55` splits current and replaced attempts; `57` and `76` name `staleOpenQuestion`; `96,101` and `tasks.md:51,63` gain the Start-fresh test and the omitted-ID replacement; `tasks.md:49` (the projection) still holds.
- Sibling call sites, in `intake-server/src`: `grep -n "requireReplaceable(\|replaceQuestion(" agents/tools/handlers.ts` → `3342`, `3432`, the one replacement path. Other paths that supersede session questions: `processing/supersede.ts:67–72` (job supersession) and `processing/lot-groups.ts:146–150` (a lot leaving its group); both close the question as a replaced attempt does, so the derived waiting state follows them, and a split also ends the follow-up with `retired`.
- Readers of the linked question's state: `matchWork` and the popover read "open now" through the one predicate; the generator's invariant (the lot waits for you exactly when some linked ask is open) uses the same predicate.
- Set and clear: link rows are still inserted only under the context check; if the delivery PR chooses inheritance, the ordinary-`ask` replacement inserts one under the same checks, and nothing is cleared.

### Round 5 (2026-12-11, gpt-6.2-sol on 92200ab2), final

The review covered all four changes and found 5 blocking findings and two non-blocking ones; see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#plan-review) for the others. Finding 5 and the second non-blocking one are this change's.

- **Finding 5 (blocking): a late answer was promised after a split or retirement, which Capture refuses.** Verified: the design and "Answers to a follow-up's questions after it ends" promised delivery while the asking attempt is current, including after a split or retirement; a quantity answer edits the lot in Capture before its inbox append (`steppedAnswerPlan`, `processing/session-answers.ts`), and Capture refuses an edit to a retired lot with `lot_retired` (`capture/repository.ts`). Fixed by closing, not by a delivery-only path:
  - design: a new case, "The lot was split or retired": the retiring transaction sets every open question linked to the lot's follow-ups, open or ended, `superseded`, as `endGroupMembership` does (`processing/lot-groups.ts`), so a later answer is refused with `stale_question` and nothing is delivered; the "still current" case no longer lists split or retirement; the ask-row state table says its question closes then; the PG test list adds the case;
  - spec: delivery only while the attempt is current and the lot not retired, and a new scenario "A late quantity answer after a split";
  - task 1: a requirement and a PG regression in `tests/functional/pg/processing/match-follow-up.test.ts`, a quantity answer after a split with the same Examine attempt current, refused with `stale_question`, no Capture edit and no inbox item.
- **Non-blocking: Start fresh was not a generator event.** Added to task 2: attempt replacement lands between the lead's tool calls, with invariants that neither a stale reply or ask nor a late answer reaches the new attempt, and that no linked ask of a split or retired lot is open.

**Pre-review impact check.** Line numbers are at 92200ab2, before the fixes.

- Search: `grep -rn -e "retire" -e "split"` over this change (notes excluded) → `design.md:37,47,53,59,73,80,102,106`, `proposal.md:17`, `specs/processing-match/spec.md:9,12,29,61`, `tasks.md:45,46,52,65`. `design.md:59` promised delivery after a split or retirement, and the requirement at `spec.md:45` (no match, since it named only the attempt) did by omission; both now close the question. `design.md:37`, `spec.md:61` and `tasks.md:46,52` refuse a reply or ask on a retired lot and still hold; `design.md:53` (`retired` ends the follow-up) is the same transaction that now closes the linked questions; the rest use "split" in other senses.
- Sibling call sites, in `intake-server/src`: `grep -rn "processing_question SET state"` → `processing/lot-groups.ts:148` only, the precedent the closing follows. `answerSessionQuestion` refuses any non-open question with `stale_question` (`processing/session-answers.ts`), so no new refusal code is needed.
- Readers of the closed question: the projection's "open now" predicate counts it as closed, so a retired lot no longer waits for you on it; the sequence invariant now checks that no linked ask of a retired lot stays open.
- Set and clear: the link rows are unchanged and kept as history; only the linked questions' state changes, in the retiring transaction.

These fixes were not reviewed again: the plan reached its five-round limit with round 5, so they stand as written and each delivery PR's own review checks them against its code.

## Open items

- PM-1 and PM-5 await Mitch before the first delivery PR ([design, Risks and open decisions](design.md#risks-and-open-decisions)).
- The delivery PR picks whether an ordinary `ask` replacing a linked question inherits the link or is refused (round 4, finding 7) and records it here.
