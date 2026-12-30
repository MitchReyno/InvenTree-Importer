# Implementation notes

## Review scope and bar

- **Scope:** which amendments and rounds keep a lot's match question standing (answers, Check again, Decide again, the sweep, settlement); who is told when one is dropped; where an operator lot's identifiers come from. Events that can happen in any order: amend, conflict, note, stale, apply, search, stale during a search, InvenTree away, Check again, answer, Decide again, Examine's next identity, photo and Part edits.
- **Non-goals:** which outputs Match's reads treat as current; a stale base identity; retrying by itself once InvenTree is back.
- **Blocking:** something an operator or session can reach in normal use that leaves a lot stuck, searches it in a loop, takes an answer against stale evidence, or gives identifiers to the wrong owner or drops them.

## Where Match asks whether something is still current

Search: `git grep` in `intake-server/src` for `notCurrent`, `pinnedIdentityCurrent`, `identityPartsCurrent`, `staleAmendments`, `reliesOnMovedOutcome`, `questionPinned`, `questionAmendmentCurrent`, `correctionStands`, `contributionReleased` and `operatorKeysNow`.

| Site                                                                                                       | Asks about                                                  | Follows the shared rule                                                                                     |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `answerRefusal` (`answers.service.ts`)                                                                     | Amendments in the identity, and the one behind the question | Now `staleBehind`; it missed an amendment resting on a moved outcome. The base is checked before, as it was |
| `openConflict` (`match.service.ts`), for Check again                                                       | The same                                                    | Now `staleBehind`; it asked only about the question's own (#1605)                                           |
| `requestBatchSearches` and `driftedLots`, the sweep                                                        | The same                                                    | Now `staleBehind`, and its SQL; they asked only about the identity's (#1584)                                |
| `standingOf` (`settle.service.ts`)                                                                         | The one behind the question                                 | Now `staleOpening`, half of the rule: the search it settles already left out the identity's                 |
| `droppedBy` (`stale-amendments.service.ts`), who is told                                                   | What a new search leaves behind                             | Now `staleBehind`                                                                                           |
| `withoutStaleAmendments`                                                                                   | Amendments in the identity                                  | `staleAmendments`, unchanged: a question's own isn't in it                                                  |
| `contributionReleased`                                                                                     | The round behind a question                                 | Its own fact, under the same "once" condition as the rule                                                   |
| `matchGate` (`gate.service.ts`)                                                                            | Amendments in the identity                                  | Unchanged: an open question already holds the stages                                                        |
| `stillBuildsOn`, `applyAmendment` (`identity-work.service.ts`)                                             | The amendment being applied, and what it builds on          | Unchanged: a stale one is superseded before it can open a question                                          |
| `matchIdentityCurrent` (`validation.service.ts`, `read.service.ts`)                                        | The base and its amendments                                 | Unchanged: validation needs a decision, which an open question isn't                                        |
| `identity-notices`, `brief`, `lot-claim`, `kept-outputs`, `session-replacement`, `start-fresh-eligibility` | Outputs a session is given or pinned to                     | Unchanged: none reads a question                                                                            |
| `correctionStands`, `operatorKeysNow`                                                                      | Who the lot's identifiers belong to                         | Task 2                                                                                                      |

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-31T00:56+11:00, task 1:** a lot asked about as already added was searched again on every sweep once its round was over, for as long as InvenTree couldn't be read. Pre-existing, reproduced, fixed here: it is the same rule about searching a question again once.
- **2026-12-31T01:03+11:00, task 1:** the first sequence test passed with parts of the rule removed. Its lot started from an amendment that went stale together with the question's, and later events hid a stuck lot. It now starts from an amendment that stays current, opens each case with an order that chance seldom gives, and lets Match finish after every few events. Removing the sweep's half, its once-only condition, Check again's use of the rule or the answer's then fails it.

## Checks before each review round

- **2026-12-31, round 1, impact:** every site in the table above, and every write of `processing_match.question_id` (a decision clears it, so a question it names is always open). Notices: the two texts a session gets are the item and the brief entry, and both read correctly for an amendment that only opened a question.
- **2026-12-31, round 1, own attempt to break it:** an amendment that both joined the identity and opened its question (told once); a question left open while InvenTree was away (Check again works, the sweep stays quiet); a drop at the same time as an operator's correction (another base, so not told, as before); a question asked again by Decide again over a stale identity (the sweep replaces it); stale marks before the search, during it and after. Found the loop for a round that is over, and the gaps in the sequence test.
