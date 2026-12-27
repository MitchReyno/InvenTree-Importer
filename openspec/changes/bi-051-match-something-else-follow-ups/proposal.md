# Change proposal

## Problem and intended outcome

When the operator answers "Something else…" on a Match question, the lot is held with no one reading what the operator wrote. Only Check again moves it.

After this change:

- **Something else on an Examine-owned question goes to Examine.** Examine follows up: it corrects the lot, asks the operator, or replies, which reopens the question. Something else on a question Research owns stays held as today (PM-5).

This change is one of four that together build "Match with Examine", split on 2026-12-11 (see [`bi-048-match-with-examine`'s notes](../bi-048-match-with-examine/notes.md#changes-to-the-plan)).

## Change identity and linked items

- Change: `bi-051-match-something-else-follow-ups`. Branches `feat/bi-051-match-something-else-follow-ups-<suffix>`; subjects `type(bi-051-match-something-else-follow-ups): …`.
- Legacy ID: [BI-051 — Match Something else follow-ups](.openspec.yaml).
- Origin: BI-022 (`bi-022-agent-stage-inputs-outputs`) receiver decision D8 (2026-12-10), which made Match with Examine one design (M2, extended). This part was planned in `bi-048-match-with-examine` until the 2026-12-11 split.
- Design: the canvas board "M2 · Something else goes to the stage's agent", in the look Mitch approved on 2026-12-10. This plan departs from the board where the design's decisions say so: Research-owned Something else stays held.

## Current behavior and evidence

Paths are under `intake-server/src` unless noted. This change also relies on what `bi-048-match-with-examine` and `bi-050-match-provisional-answers` add; their proposals list the evidence for those.

- **Something else.**
  - It records no decision, closes the question and holds the lot until Check again (`processing/match/answers.ts`, the `held` branch of `settleAnswer`).
  - The text stays in the answer bytes, and nothing sends it to an agent.
  - No test answers Something else and then checks the hold.
- **Holds.** A held lot is never runnable, so a Research group never delivers to it (`agents/session/group-turn.ts`, `lot-delivery.ts`).
- **Waking agents.** A finished Examine lead can already be woken by an inbox item: the wake sweep resumes `finished` sessions with unread items (`agents/session/session-execution.ts`, `session-runner.ts`), and `src/processing/currentness.service.revisions.integration.test.ts` covers it.
- **Inbox kinds** are constrained in storage (`agent_session_inbox_kind_check`, migration `0030`) and in the `SessionInboxItem` contract (`contracts/src/sessions.ts`).

## Scope and non-goals

In scope:

1. Something else on an Examine-owned question goes to the Examine lead, with its three outcomes. The popover and Processing › Match show the lot waiting on the follow-up.
2. A live VM check of a Something else follow-up.

Non-goals:

- Something else follow-ups by Research (PM-5).
- Batch answers beyond what Match allows today.

Compatibility:

- Earlier batches (`/6` and before) keep today's behaviour.
- A `/7` batch whose Examine lead was sealed with `native-session-stage-tools/1` gets no follow-ups. Its Something else is held as today.

## Reuse and dependency assessment

No external package fits: this is the app's own Match state and agent inbox. The change reuses:

- **Agent messaging:** the existing inbox and wake sweep. A Something else reaches the Examine lead as an inbox item, as a chat does.
- **The advice tool and routing:** `bi-048-match-with-examine`'s `match_advice`, `routeQuestion`, eligible-lead rule and tools `/2`. A reply is a `match_advice` call; its reopen goes through `routeQuestion`.
- **The operator-only reopen:** `bi-048-match-with-examine`'s `operator_only` and `bi-050-match-provisional-answers`' refusal of an agent answer on it.
- **Helpers:** BI-022's `matchWork`, which this change extends with a follow-up count.
- **The sequence test:** `bi-050-match-provisional-answers`' generator, which this change extends.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-match`: Something else follow-ups. It exists only as BI-022's delta until BI-022 archives.
- `header-workflow-status`: follow-ups in the activity popover.

## Impact and dependencies

- `contracts`: the `match_follow_up` inbox kind, the reply on `match_advice`, `follow_up_id` on `ask` and refusal codes.
- `intake-server`: Match answers and searches (`processing/match/*`), the session tools and inbox (`agents/*`), and one migration for the follow-up table, `follow_up_id`, the advice reply columns and the inbox kind.
- `frontend`: Processing › Match and the activity popover's reasons.
- Dependencies: BI-048 (`bi-048-match-with-examine`) PR-A and BI-050 (`bi-050-match-provisional-answers`) PR-A merged; BI-022's archive before this change's sync.
- Spec dependency: this change's `processing-match` delta adds requirements rather than modifying "Match questions are pinned" again, since `bi-048-match-with-examine` already modifies it.

## Open decisions and assumptions

PM-1 and PM-5 await Mitch. Each has a recommendation, and the plan is written to it. They are listed in the design's [Risks and open decisions](design.md#risks-and-open-decisions).
