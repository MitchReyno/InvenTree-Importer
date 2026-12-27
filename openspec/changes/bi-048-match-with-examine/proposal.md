# Change proposal

## Problem and intended outcome

Match (the `bench-intake-input/7` pipeline) asks the operator about every lot whose InvenTree search finds a candidate. Most of those questions turn on evidence Examine has already read: the label's date code, a reel ID, the MPN printed on the packet. The operator still has to compare the candidates alone.

After this change:

- **Examine advises on match questions.** Examine compares each question's candidates with the lot (the lot's evidence against the candidate's codes, stock batch codes and missing fields) and marks one option "Examine suggests" with its reasons. The app still runs every search and checks every option Examine suggests. Candidate photos are not compared in this change (PM-6).

This change is the first of four that together build "Match with Examine". On 2026-12-11 Mitch split the plan so each part is planned and reviewed on its own (see [notes.md](notes.md#changes-to-the-plan)). The other three build on this one:

- [`bi-049-match-outcome-levels`](../bi-049-match-outcome-levels/): Match settles the manufacturer and supplier Part; apply creating a missing one under an existing Part is planned there after BI-043 merges. It is independent of this change.
- [`bi-050-match-provisional-answers`](../bi-050-match-provisional-answers/): Examine may answer some questions provisionally, confirmed before approval. It needs this change and `bi-049-match-outcome-levels`.
- [`bi-051-match-something-else-follow-ups`](../bi-051-match-something-else-follow-ups/): Something else on an Examine-owned question goes to the Examine lead. It needs this change and `bi-050-match-provisional-answers`.

## Change identity and linked items

- Change: `bi-048-match-with-examine`. Branches `feat/bi-048-match-with-examine-<suffix>`; subjects `type(bi-048-match-with-examine): …`.
- Legacy ID: [BI-048 — Match with Examine](.openspec.yaml).
- Origin: BI-022 (`bi-022-agent-stage-inputs-outputs`) receiver decision D8 (2026-12-10), which made this one design (M2, extended) and its own change after BI-022 PR-G2c. D9 had BI-022 PR-G2b build the shared helpers this change extends, and they are in `main` (#600) in `intake-server/src/processing/match/work.ts`: `matchOwningStage(lot, researchOwned)` gives a lot's owning stage, Research when the lot is identifying or in `researchOwnedLots(client, batchId)` (Research claimed for it at least once, or an outcome that routed it to Research to identify), else Examine; `matchSettled` decides when its Match has settled; and `matchWork` counts holds per stage as `held: {research, images}`, each `{choice, other}`. The change still waits for BI-022 PR-G2c, which activates the `/7` pipeline.
- Design: the advice half of the canvas board "M2 · Examine advises on the question, and Match settles every level", in the look Mitch approved on 2026-12-10 ("Okay, I like this. This is the final version we should go ahead with"). This plan departs from the board where the design's decisions say so: no compared photos.

## Current behavior and evidence

Paths are under `intake-server/src` unless noted.

- **States and holds.**
  - A lot's Match is searching, unavailable, question, decided, clear, identifying or held (`contracts/src/match.ts`, `processing/match/schema.ts`).
  - Questions, held and unavailable lots hold Research and Images (`processing/match/held.ts`, `gate.ts`). A held lot is never runnable, so a Research group never delivers to it (`agents/session/group-turn.ts`, `lot-delivery.ts`).
- **Options and answers.**
  - A candidates question offers add stock to up to two Parts, fill what's missing (when fillable), new Part, already imported and Something else (`processing/match/questions.ts`).
  - Answers take the Capture lock and then the lot's Match lock, and recheck the lot's current question, pending search, identity, notes and binding (`processing/match/answers.ts`, `requireAnswerable`). Settling closes the question.
  - A search that finds the same candidates keeps the open question and only moves the settled generation (`keep_question` in `processing/match/settle.ts`).
  - Change is `reopenMatch` (`processing/match/commands.ts`): it opens a fresh question and bumps the outcome revision. Old answer rows stay, keyed by their question.
- **Agents and questions.**
  - No agent tool reads or answers a match question (`agents/tools/server.ts`). Tools are offered on the sealed input's schema version and stage, and the native worker admits a session only when its tools equal `sessionToolNames(manifest)` (`agents/session/session-runner.ts`).
  - A `/7` input seals the stage tool profile `native-session-stage-tools/1` (`contracts/src/stage-input.ts`), and the claim refuses a sealed profile other than `expectedToolProfile` (`processing/stage-policy.ts`).
  - Inbox item kinds are constrained in storage (`agent_session_inbox_kind_check`, migration `0030`) and in the `SessionInboxItem` contract (`contracts/src/sessions.ts`).
  - `fetch_evidence` serves only manifest media and `evidence` notices (`agents/tools/handlers.ts`). Candidates carry an image-present flag and stock summaries, not photos (`contracts/src/match.ts`).
  - The Examine brief carries each lot's `MatchLot` but not a question's options (`processing/brief.ts`). `tellOutcome` tells only Research and Images (`processing/match/settle.ts`).
  - BI-022's design rejected "asking through an agent" for Match. This change keeps the app asking and searching, and adds an agent's advice on top.
- **Waking agents.** A finished Examine lead can already be woken by an inbox item: the wake sweep resumes `finished` sessions with unread items (`agents/session/session-execution.ts`, `session-runner.ts`), and `src/processing/currentness.service.revisions.integration.test.ts` covers it.

## Scope and non-goals

In scope:

1. Examine reads the Match questions it owns and records advice: a suggested option with reasons and the evidence compared.
2. Processing › Match, the question drawer and Needs you show the advice, with the approved "Examine suggests" look. The design system's rule for `ai` widens to cover it.
3. The second stage tool profile, `native-session-stage-tools/2`, which every later agent path in the Match changes needs.
4. A live VM check of advice.

Non-goals:

- Removing Inventory from earlier batches (BI-022 D7 left that unplanned).
- Agents running searches or choosing among options. Narrow provisional answers are [`bi-050-match-provisional-answers`](../bi-050-match-provisional-answers/).
- Batch answers beyond what Match allows today.
- Advice for questions that Research owns (PM-2).
- Candidate photos in advice (PM-6).
- Outcome levels ([`bi-049-match-outcome-levels`](../bi-049-match-outcome-levels/)) and Something else follow-ups ([`bi-051-match-something-else-follow-ups`](../bi-051-match-something-else-follow-ups/)).

Compatibility:

- Earlier batches (`/6` and before) keep today's behaviour.
- A `/7` batch whose Examine lead was sealed with `native-session-stage-tools/1` gets no advice. Its questions stay operator-only.
- A `/7` batch's existing answers stay valid.

## Reuse and dependency assessment

No external package fits: this is the app's own Match state and agent tool surface. The change reuses:

- **Questions:** the existing question tables and outcome revision. Change is today's reopen.
- **Answerability:** the checks in `requireAnswerable`, extracted into one predicate shared by answers and advice.
- **Agent messaging:** the existing inbox and wake sweep. A question reaches the Examine lead as an inbox item, as a chat does.
- **Advice tool:** the tool server's existing pattern for a new `match_advice` tool and a read-only `read_match_question`, and the sealed-brief contract for what the tool may read. No existing read returns a stored question: `read_batch`'s Match section is the latest search's view (`agents/tools/server.ts`, `contracts/src/brief.ts`).
- **Helpers:** BI-022's `matchOwningStage` with `researchOwnedLots`, `matchSettled` and `matchWork`, which this change reads rather than duplicates.
- **Sequence tests:** a seeded base generator of the lead's turn and Review events, which `bi-050-match-provisional-answers` and `bi-051-match-something-else-follow-ups` extend.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-match`: advice on the questions Examine owns. It exists only as BI-022's delta until BI-022 archives.
- `ui-design-system`: the `ai` rule for the suggested option.
- `processing-agent-sessions`: the `match_advice` and `read_match_question` tools and the second stage tool profile.

## Impact and dependencies

- `contracts`: the advice record and tool, `read_match_question`'s pages, the bounded `match_question` inbox kind, refusal codes and `native-session-stage-tools/2`.
- `intake-server`:
  - Match (`processing/match/*`), the session tools and inbox (`agents/*`) and the stage policy (`processing/stage-policy.ts`);
  - one migration for the advice table, `operator_only` and the inbox kind.
- `frontend`: Processing › Match, the question drawer and Needs you; the design-system rule and tokens for `ai`.
- Dependencies: BI-022 through PR-G2c (PR-G2b's helpers are already in `main`); BI-022's archive before this change's sync.
- Dependents: `bi-050-match-provisional-answers` and `bi-051-match-something-else-follow-ups` build on `match_advice`, `routeQuestion`, `questionAnswerableNow`, `operator_only`, tools `/2` and the base sequence generator.

## Open decisions and assumptions

PM-2 and PM-6 await Mitch. Each has a recommendation, and the plan is written to it. They are listed in the design's [Risks and open decisions](design.md#risks-and-open-decisions). PM-1, PM-3, PM-4, PM-5, PM-7 and PM-8 moved with the parts they decide; see [notes.md](notes.md#changes-to-the-plan).
