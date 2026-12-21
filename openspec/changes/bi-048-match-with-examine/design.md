# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. Paths are under `intake-server/src` unless noted. In short:

- **Questions and answers.** Match owns its questions and answers in `processing_match_question` and `processing_match_answer`, and its outcomes in `processing_match_outcome`, revisioned by `outcome_revision`. Answers are keyed by question and immutable: a trigger refuses updates, and `actor_id` must name an operator (migration `0050`). A reopened lot keeps its old answer rows as history.
- **Holds and staleness.** `held.ts` and `gate.ts` hold stages on a lot's state and `waits`. `nextStep` keeps a question or outcome only while its covered fingerprint is unchanged (`processing/match/outcome.ts`).
- **Agents.** Agents reach the app only through the session tool server (`agents/tools/server.ts`). A write tool runs in one transaction that takes the Capture lock, then the job, attempt and session rows (`withSession` in `agents/tools/handlers.ts`). The native worker admits a session only when its tool list equals `sessionToolNames(manifest)` (`agents/session/session-runner.ts`). Operators reach agents through the inbox, and the wake sweep resumes `waiting_input`, `finished` and `interrupted` sessions that have unread items.
- **BI-022 PR-G2b, in `main` (#600).** `processing/match/work.ts` holds `matchSettled`, `matchOwningStage(lot, researchOwned)` and `matchWork`, whose `held` counts are `{research, images}`, each `{choice, other}`. `researchOwnedLots(client, batchId)` gives the lots Research owns: Research claimed for them at least once, or an outcome that routed them to Research to identify. `matchOwningStage` also gives Research a lot that is identifying. The `/7` pipeline that uses them is activated by BI-022 PR-G2c, which this change waits for.

Complexity is medium. The change spans Match state, the agent tool surface and the question UI, and it lays the shared ground (tools `/2`, `routeQuestion`, `questionAnswerableNow`, `operator_only`) that [`bi-050-match-provisional-answers`](../bi-050-match-provisional-answers/) and [`bi-051-match-something-else-follow-ups`](../bi-051-match-something-else-follow-ups/) build on. It does not change what Match decides.

## Goals and constraints

- **Inputs, never outputs.** The app keeps running every search. Advice is an input to Match, never a substitute for its checks. The proposal's scope items 1–3 map to the requirements in `specs/processing-match`, `specs/ui-design-system` and `specs/processing-agent-sessions`.
- **One rule, one place (BI-022 D9).**
  - Whether a lot is settled, and which stage owns it, stay in `matchSettled` and `matchOwningStage`.
  - Whether a question can still be answered is one predicate, `questionAnswerableNow`, shared by answers and advice, and later by provisional answers.
  - Whether a question is routed to the lead is one helper, `routeQuestion`, called wherever a question opens.
  - Which intake tools a `/7` session has is one function of its sealed tool profile, read by the tool server and by admission.
- **Earlier pipelines and earlier sessions are untouched.** Everything an agent does here needs a lead sealed with `native-session-stage-tools/2`.

## Decisions and alternatives

### Advice is a tool call the app checks, not an answer

Examine records advice with a new session tool, `match_advice`. It carries the `match_question` inbox item it answers, the question's pins, one option ID, reasons (each a short line with a sign: same, differs or note) and up to two evidence references. A reference is one of:

- `{kind: 'lot_evidence', evidence_id, version_id}`: a version in `deliverableVersions(principal)` that belongs to a current observation of the lot;
- `{kind: 'candidate_fact', part_pk, fact, stock_pk?}`: a fact in the stored question bytes, such as `matched_by`, a stock batch code, a quantity or a missing field.

**Pins.** A question's pins are its question ID, the lot's outcome revision and the lot's identity revision. The search generation is not a pin: a search that settles with the same question (`keep_question`) moves the settled generation but leaves the question, its outcome revision and its advice as they were.

**Checks.** `match_advice` runs as a write tool, in one transaction, in the tool wrapper's lock order: Capture, then the job, attempt and session rows, then the lot's Match lock. Under that lock, the app accepts advice only when all of these hold:

- the principal is the batch's current Examine lead lineage: stage `examine`, the same batch, not superseded, sealed with tools `/2`;
- `matchOwningStage(lot, researchOwnedLots(client, batchId))` is `examine`;
- the advice names a `match_question` item delivered to that lineage for this question;
- the question is the lot's open question, and the live row matches its pins;
- `questionAnswerableNow` holds: no pending search, identity current, notes current, the question pinned, any amendment current and the binding unchanged (the checks in today's `requireAnswerable`);
- the option is one of the question's, and each evidence reference resolves as above.

Otherwise the tool returns an error naming the reason, so the agent can retry with current data.

**When advice shows.** Advice shows only while the app would accept it now: its question is the lot's open question, the lot's outcome and identity revisions equal its pins, and `questionAnswerableNow` holds for the question. The Match read calls the same predicate the write path calls, never a copy of some of its checks, so the display and `match_advice` can't disagree. The drawer and Needs you take the mark from the Match read, so they follow the same rule. That predicate is false, and the advice hidden, in these cases among others:

- a search is pending;
- a search settled `unavailable`, which advances the settled generation and sets the lot `unavailable` but leaves the question open and its revisions unchanged (`processing/match/settle.ts`, the `unavailable` step);
- Review rebound the lot in Capture and the drift sweep hasn't requested a search yet (the binding checks in `answerRefusal`, `processing/match/answers.ts`).

If a later search keeps the question, the advice shows again; if it replaces the question, the advice stays as history and never shows again.

- **Rejected: letting the agent pick the option directly.** That is the "asking through an agent" BI-022 rejected: the app would lose the question as its record.
- **Rejected: free-text advice only.** The "Examine suggests" mark needs an option to sit on.
- **Rejected: pinning the search generation.** A kept question would strand its item and its advice after an equivalent search.

Later changes extend the same tool: [`bi-050-match-provisional-answers`](../bi-050-match-provisional-answers/) adds `answer: true`, and [`bi-051-match-something-else-follow-ups`](../bi-051-match-something-else-follow-ups/) adds a reply to a follow-up.

### Advice compares codes and stored facts, not candidate photos

The candidate contract has an image-present flag and stock summaries, and no candidate photo bytes are anywhere an agent can reach. Advice therefore compares the lot's delivered evidence with the candidate's stored facts.

- **Rejected for now: reading the candidate's Part image and this app's stock photos.** It needs a new InvenTree read, blob retention as a deliverable source and delivery under run access, which is out of proportion here. It is PM-6, a deferred limit.

### Examine learns of its questions through one routing helper

`routeQuestion` sends a `match_question` inbox item to the batch's Examine lead lineage when a question opens on a lot that Examine owns and the lead is eligible.

**The item is a bounded notice, not the question.** It is inserted in the same transaction that opens the question, so its size can never be allowed to fail that transaction. `agent_session_inbox.payload` is limited to 32,768 bytes of jsonb text for every kind but `instruction` (migration `0030`), while a valid question can be far larger: up to five candidates (`MAX_MATCH_CANDIDATES`), each with up to 104 missing-field entries, matched keys and stock, and labels of up to 256 characters that can escape to six bytes each (`contracts/src/match.ts`). So the item carries only:

- the question ID, its pins (outcome revision and identity revision) and `operator_only`;
- the option IDs;
- each candidate's Part pk, and its name clipped to a short named bound.

Its largest possible payload, with every field at its contract maximum in characters that escape to six bytes, stays under a named bound, `MAX_MATCH_QUESTION_ITEM_BYTES`, well inside the inbox limit, measured as PostgreSQL's jsonb text as `requireInboxPayloadFits` measures answers (`processing/session-answers.ts`). Settlement therefore can't roll back on the item's size.

**The full facts come from an authorised read.** No existing tool returns a stored question: `read_batch`'s current view carries each lot's latest Match state (`MatchLot`), whose candidates come from the latest settled search, not the stored question bytes that advice references resolve against, and a kept question can outlive the search that wrote it. So tools `/2` adds a read-only tool, `read_match_question {question_id, page?}`, offered only with `match_advice` (see "Rollout needs a second stage tool profile"). It returns the stored question bytes as validated `MatchQuestion` content in pages, each within a named bound under the brief's entry bound (`BRIEF_ENTRY_MAX_BYTES`, 192 KiB, `processing/brief-pages.ts`). Every section (title and reason, steps, keys, notes and candidates) is paged by its serialised byte size; none is assumed to fit one page, since keys, notes and one step at their contract maxima already measure 220,165 bytes with no candidate (plan review round 4). How items split across pages, including an item larger than the bound on its own, is task 1's to decide; its regression puts every section at its maximum at once. It answers only:

- the batch's current Examine lead lineage, sealed with tools `/2`, not superseded;
- for a question whose `match_question` item was delivered to that lineage.

It reads in a read-only transaction, takes no Match lock, and returns the question's state with it, so a closed or replaced question reads as such. Advice's `candidate_fact` references still resolve against the same stored bytes.

**An eligible lead** is the batch's current Examine lineage, sealed with tools `/2`, not superseded, not retired or terminal, on a batch that is not archived. `bi-051-match-something-else-follow-ups` uses the same rule for its follow-ups.

Every path that opens a question calls it in the same transaction: a search settling a new question (`settle.ts`), an amendment's question (`identity-work.ts`) and Change (`reopenMatch`). `bi-051-match-something-else-follow-ups` adds a follow-up reply's reopen. A question kept by an equivalent search keeps its item, since its pins are unchanged.

- A finished lead wakes for it through the existing sweep, which already resumes `finished` sessions with unread items (`tests/processing/stage-outputs-revisions.integration.test.ts`). No new wake path is needed.
- The lead batches all pending items in one turn, as the board says ("in one turn for the batch").
- An `operator_only` item invites advice only.
- Questions that Research owns send nothing (PM-2).
- A lead sealed with tools `/1`, or no eligible lead, gets nothing. The question stays operator-only.
- Routing runs only when a question opens, never when the lead changes. A question that opened with no eligible lead gets no notice later, even after Start fresh installs a `/2` lead: it stays operator-only until it closes or a new question replaces it.

**Operator-only questions.** `processing_match_question.operator_only` is written when the question is inserted: true for the question that Change opens and the question a reply reopens (once `bi-051-match-something-else-follow-ups` adds replies), false for questions opened by a search or an amendment. This change writes it and puts it on the `match_question` item. `bi-050-match-provisional-answers` refuses an agent `answer: true` on it with `operator_only`; advice is still allowed.

**Rejected: adding questions to the sealed brief.** The brief is sealed when the input is built, and questions open later.

**Rejected: the candidates' facts in the item, or split across several items.** One item can exceed the inbox limit and roll back the question; several items per question would need ordering and completeness rules of their own, while a read returns the stored bytes as they are.

**Rejected: `read_batch` for the facts.** Its Match section is the latest search's view, not the stored question that advice cites.

### Rollout needs a second stage tool profile

Tools are offered on the sealed schema version and stage. The claim refuses a sealed tool profile other than `expectedToolProfile`, and the native worker admits a session only when its tools equal `sessionToolNames(manifest)`. Bumping `native-session-stage-tools/1` in place would make every existing `/7` session fail its claim.

- New `/7` inputs seal `native-session-stage-tools/2`. The `/7` manifest decoder (`contracts/src/stage-input.ts`) accepts `/1` or `/2`. `expectedToolProfile` and the claim guard `sealedToolProfile` accept the sealed one if it is either.
- One function of the sealed manifest, `stageToolSet(manifest)`, lists a `/7` session's intake tools. A `/2` Examine lead's list adds `match_advice` and `read_match_question`. `sessionToolNames` and the tool server's offering both read it, so admission and offering can't disagree.
- `match_question` items are sent only to a lead sealed with `/2`, and so are the `match_follow_up` items that `bi-051-match-something-else-follow-ups` adds. A Start fresh lead reseals as `/2`.
- Guidance for the tool and items lives in the tool description and the item text, not the profile instructions, so sealed instruction digests are unaffected.
- The inbox kind constraint is recreated with each new kind, as migration `0030` did, and `SessionInboxItem` gains the kinds. System items keep having no actor.

## State, authority and failure behavior

| Field                                                                                                                                 | Meaning                                | Set by                                                                                        | Cleared by                                                                                               | Read by                                                                               | Invariant                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `processing_match_advice` (question_id, outcome revision, identity revision, option, reasons, evidence refs, lineage, inbox item, at) | An agent's latest advice on a question | `match_advice`                                                                                | Replaced by newer advice from the lineage on the same question; kept as history when the question closes | Match read ("Examine suggests", under "When advice shows"), the drawer, Needs you     | Names an option of the question at its pins                                                                                                      |
| `processing_match_question.operator_only`                                                                                             | Only the operator may answer           | Insert, by `reopenMatch` (and, from `bi-051-match-something-else-follow-ups`, a reply reopen) | Never                                                                                                    | `match_question` item; from `bi-050-match-provisional-answers`, the provisional check | False for questions a search or amendment opens                                                                                                  |
| Sealed `tool_profile_version`                                                                                                         | `native-session-stage-tools/1` or `/2` | Input sealing                                                                                 | Never; Start fresh seals anew                                                                            | Claim, `stageToolSet`, item routing                                                   | `/7` claims accept both; only `/2` gets the tool and items                                                                                       |
| Inbox item `match_question` (question_id, pins, operator_only, option IDs, candidate pks and clipped names)                           | Telling the lead of a question         | `routeQuestion`                                                                               | Read by the lead                                                                                         | Lead turn, `read_match_question`'s authorisation, advice checks                       | Sent only to an eligible `/2` lead; at most `MAX_MATCH_QUESTION_ITEM_BYTES` for any valid question, so it never fails the question's transaction |

`bi-051-match-something-else-follow-ups` adds the follow-up columns to `processing_match_advice` (`follow_up_id`, `reply`) in its own state table.

**Authority.**

- Advice runs with the session's tool authority, under the batch's Processing grant.
- No agent path writes to InvenTree.

**Failure.**

- Refused advice returns a tool error naming the reason.

## Verification strategy

- **Fast tests:** contract tests for the advice, the `match_question` inbox item shape and `read_match_question`'s pages; a test that builds the item and every `read_match_question` page for a maximum-size valid question (every section at once: steps, keys, notes and five candidates, every array and label at its contract maximum, characters that escape to six bytes) and checks each page's serialised size against its named bound.
- **PG tests:**
  - a maximum-size valid question opened by a search: the `match_question` item inserted through the real `agent_session_inbox` insert, under its constraint, and the settlement committed; and `read_match_question` returning every page of it to the lead;
  - `read_match_question` refused for a foreign or superseded lineage, a `/1` lead and a question whose item went to another lineage;
  - advice recorded and replaced; hidden while a search is pending, shown again after an equivalent search keeps the question, and refused and hidden after a replacing search; hidden and refused after a search settles `unavailable`, and after a Review rebind with the drift sweep held back, both with the question still open; refused for a foreign lineage or evidence; `match_question` items for a Change question, marked operator-only;
  - one test with two `/7` batches that runs native admission through both the Claude and Codex adapters: a lead sealed with tools `/1` (no tool, no items, operator-only, Something else held as today) and a lead sealed with `/2`, plus a Start fresh lead that reseals as `/2`.
- **Sequence tests:** a seeded base generator in PR-A (task 4). It models the lead's turn as separate tool calls (read the inbox, read the question with `read_match_question`, read the batch or fetch evidence, then `match_advice`) and injects Review events in every gap between two calls, not only inside one locked call: lot edits that change identity, Undo, lot removal, Check again settling new, equivalent or replacing, Change, operator answers, and stale retries of an earlier `match_advice`. It also injects a search settling `unavailable` and a Review rebind with the drift sweep held back. After every step it checks this design's invariants: advice shows only under "When advice shows", and never while `questionAnswerableNow` is false for its question; every advice row names an option of its question at its pins; no advice is accepted for a question that isn't answerable at its pins or a lot Examine doesn't own; each open question on an Examine-owned lot that opened while the batch had an eligible lead has a `match_question` item delivered to that lead's lineage, and a question that opened with no eligible lead has none, even after a later lead is sealed with `/2`. It prints the seed and the sequence on failure. `bi-050-match-provisional-answers` and `bi-051-match-something-else-follow-ups` extend it.
- **Frontend:** the "Examine suggests" option in both states.
- **Live check:** one VM run on `bench-agent-m1-local` covering advice (ask Mitch first).

## Migration, rollout and recovery

- **Migrations.** PR-A adds one migration, numbered from the next free number when it is cut (`0069` is free today): `processing_match_advice`, the inbox kind constraint with `match_question`, and `processing_match_question.operator_only` (default false), which `routeQuestion` reads. New columns are written at insert. Existing rows need no backfill, and rollback leaves new rows unread.
- **Rollout.** PR-A ships `native-session-stage-tools/2`. Sessions sealed before it keep `/1`: they never see the tool or items, and their questions stay operator-only.

## Risks and open decisions

**Decisions for Mitch.** The plan is written to each recommendation until Mitch decides.

- **PM-2 — Advice on questions Research owns.**
  - **Recommended:** Examine advises only on questions it owns, as the board shows.
  - **Alternative:** the owning agent advises.
- **PM-6 — Candidate photos in advice.**
  - **Recommended:** defer. Examine compares codes and stored candidate facts only.
  - **Alternative:** read and retain the candidate Part's image and this app's stock photos as deliverable sources, delivered under run access.

**Deferred limits.** PM-6, if deferred, becomes a follow-up OpenSpec brief that owns the limit. The plan PR's body lists it.

**Risks.**

- The PR-G2b helpers are merged, but BI-022 PR-G2c may still change them. PR-A starts from `main` as it is then and updates this design if their contract moved.
