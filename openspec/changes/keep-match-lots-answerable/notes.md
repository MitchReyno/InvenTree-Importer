# Implementation notes

## Review scope and bar

- **Scope:** which amendments and rounds keep a lot's match question standing (answers, Check again, Decide again, the sweep, settlement); who is told when one is dropped; where an operator lot's identifiers come from. Events that can happen in any order: amend, conflict, note, stale, apply, search, stale during a search, InvenTree away, Check again, answer, Decide again, Examine's next identity, photo and Part edits.
- **Non-goals:** which outputs Match's reads treat as current; a stale base identity; retrying by itself once InvenTree is back.
- **Blocking:** something an operator or session can reach in normal use that leaves a lot stuck, searches it in a loop, takes an answer against stale evidence, or gives identifiers to the wrong owner or drops them.

## Where Match asks whether something is still current

Search: `git grep` in `intake-server/src` for `notCurrent`, `pinnedIdentityCurrent`, `identityPartsCurrent`, `staleAmendments`, `reliesOnMovedOutcome`, `questionPinned`, `questionAmendmentCurrent`, `correctionStands`, `contributionReleased` and `operatorKeysNow`.

| Site                                                                                                                           | Asks about                                                                   | Follows the shared rule                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `answerRefusal` (`answers.service.ts`)                                                                                         | Amendments in the identity, the one behind the question, the round behind it | Now `staleBehind` and `contributionReleased`. It missed an amendment resting on a moved outcome, and a round that is over. The base is checked before, as it was     |
| `openConflict` (`match.service.ts`), for Check again                                                                           | Amendments in the identity, and the one behind the question                  | Now `staleBehind`. It asked only about the question's own (#1605)                                                                                                    |
| `requestBatchSearches` and `driftedLots`, the sweep                                                                            | The same, and the round                                                      | Now `staleBehind` and its SQL, and `contributionReleased`. They asked only about the identity's (#1584)                                                              |
| `standingOf` (`settle.service.ts`)                                                                                             | The one behind the question                                                  | Now `staleOpening`, half of the rule. The search it settles left out the identity's stale ones when it was requested, and one stale since is found by the next sweep |
| `closeQuestion` (`settle.service.ts`), who is told                                                                             | The one behind the question                                                  | `staleOpening`, new                                                                                                                                                  |
| `droppedBy` (`stale-amendments.service.ts`), who is told                                                                       | Amendments a search leaves out of the identity                               | `staleAmendments`, unchanged. An unresolved amendment is in the identity and also behind its question. It is told once, whichever comes first                        |
| `withoutStaleAmendments`                                                                                                       | Amendments in the identity                                                   | `staleAmendments`, unchanged. A conflicting amendment is never in it                                                                                                 |
| `matchGate` (`gate.service.ts`)                                                                                                | Amendments in the identity                                                   | Unchanged. An open question already holds the stages                                                                                                                 |
| `stillBuildsOn`, `applyAmendment` (`identity-work.service.ts`)                                                                 | The amendment being applied, and what it builds on                           | Unchanged. A stale one is superseded before it can open a question                                                                                                   |
| `matchIdentityCurrent` (`validation.service.ts`, `read.service.ts`)                                                            | The base and its amendments                                                  | Unchanged. Validation needs a decision, which an open question isn't                                                                                                 |
| `current-reliance`, `identity-notices`, `brief`, `lot-claim`, `kept-outputs`, `session-replacement`, `start-fresh-eligibility` | Outputs a session cites, is given or is pinned to                            | Unchanged. None reads a question                                                                                                                                     |
| `correctionStands`, `operatorKeysNow`                                                                                          | Who the lot's identifiers belong to                                          | Task 2                                                                                                                                                               |

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-31T00:56+11:00, task 1:** a lot asked about as already added was searched again on every sweep once its round was over, for as long as InvenTree couldn't be read. Pre-existing, reproduced, fixed here: it is the same rule about searching a question again once.
- **2026-12-31T01:03+11:00, task 1:** the first sequence test passed with parts of the rule removed. Its lot started from an amendment that went stale together with the question's, and later events hid a stuck lot. It now starts from an amendment that stays current, opens each case with an order that chance seldom gives, and lets Match finish after every few events. Removing the sweep's half, its once-only condition, Check again's use of the rule or the answer's then fails it.

## Checks before each review round

- **2026-12-31, round 1, impact:** every site in the table above, and every write of `processing_match.question_id` (a decision clears it, so a question it names is always open). Notices: the two texts a session gets are the item and the brief entry, and both read correctly for an amendment that only opened a question.

- **2026-12-31, round 1, own attempt to break it:** an amendment that both joined the identity and opened its question (told once); a question left open while InvenTree was away (Check again works, the sweep stays quiet); a drop at the same time as an operator's correction (another base, so not told, as before); a question asked again by Decide again over a stale identity (the sweep replaces it); stale marks before the search, during it and after. Found the loop for a round that is over, and the gaps in the sequence test.

- **2026-12-31, round 2, impact:** `answerRefusal` and `readMatchWork` take the operator's scope; its callers are the answer command, the header and Records, whose clients already read the execution journal for a lot's rounds. `closeQuestion` runs when an answer, a settlement, an operator's choice of Part or a new question closes one; only a superseded question tells anyone. `tellStaleAmendments` runs under the Match lock before any stage job is locked, as in `requestSearch`.

- **2026-12-31, round 2, own attempt to break it:** both amendments stale at different points of one search; a question closed by Examine's next identity (nobody told); the lot moved to another Part with a stale question open (Examine's identity goes too, so the sessions are told and Match waits for the next one); an unresolved amendment, told once though both paths see it. The sequence test now has these orders and checks that no such amendment goes untold.

## Review findings

- **Round 1 (`7663fc473`), Codex, three blocking and two others, all fixed:**
  - Introduced: an amendment that went stale while its question's lot was being searched was never told, since the drop was worked out when the search was requested. It is now told where the question is closed. The same move fixes the notice given wrongly after the identity had been replaced while InvenTree was away.
  - Pre-existing: settlement kept a question asked under another Capture binding, which answers refuse. On an Examine lot a new Part also makes Examine's identity stale, so only an operator's lot with no identifiers reaches it.
  - Pre-existing: Already imported was accepted after the round that claimed the lot was over.
  - Introduced: the table above said a question's amendment is never in the identity, and left out `current-reliance.service.ts`.
  - The shared rule of the two Pre-existing ones: whatever makes an answer refused must also make settlement ask anew and the sweep search. `answerRefusal`'s reasons were each checked against both: a pending search and `unavailable` (settles, or Check again), the base (Examine's next identity), the pin (settlement and `questionPinned`), stale amendments and the round (the sweep), the binding (the sweep, then settlement).
