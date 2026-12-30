# Implementation notes

PR-A decides in one place when the batch page takes, shows or holds back a newer batch.

## Changes to the plan

- **2026-12-30, after round 2:** Processing's remount goes altogether, and Capture's instructions move to their own pull request ([#1676](https://github.com/MitchReyno/InvenTree-Importer/issues/1676), Pre-existing). Round 2 below says why.

## Unexpected challenges

- **2026-12-30, task 1:** #1527 was reported as an unlucky order. It isn't one: Processing never followed, so any lot formed while it was open caused it.
- **2026-12-30, task 1:** #1558 and #1561 were inferred from the code. Both happen, and each has a test that fails without its fix. #1561 needs Capture's read to fail and recover while the approval request is on its way.

## Decisions made during implementation

- **2026-12-30, task 1:** A second read of a review that settles behind the page was built and removed. No random order needed it: each change sends a hint that reads both, and a lost channel polls the review.
- **2026-12-30, task 1:** Three tests expected the old behaviour and changed. An untouched reading form no longer turns unsaved when its readings change (two tests), and Processing shows the newer title over an unsaved answer.

### Impact check and adversarial pass before round 1

- **Readers of the accepted batch** (`git grep` for `batch.revision`, `activeBatch` and `shownRevision` in `Batch.tsx`): edits, answers and the settings lanes name the accepted batch. The header, attention, unused-file count and Processing's lists read the shown one.
- **Commands that weren't counted as unanswered.** Capture's autosaved settings and instructions called the client directly, so the false banner still showed in Capture when the reply was late. Both are now tracked, with a test that failed first. The other senders found by search (`useRetainedCommand`, `perform`, Match, Processing's commands, instructions and `commit`) were already tracked.
- **Forms that a remount used to reset** (`git grep` for `useState(` and `defaultValues` under `components/processing`): only `ReadingEdit` copied values from the batch. A selected lot that is retired while Processing stays open is no longer sent.
- **Retired lots now reach Capture.** Each reader of `batch.lots` there was checked. The link checkboxes in `MediaEvidenceRelations` and the debug rows in `EvidencePanel` listed every lot, and now leave retired ones out.
- **An unanswered command first hid every banner.** Pressing the banner's button in Capture blurs the field, which saves it, and the banner went before the click landed. An existing test caught it. A command now explains only a change first read since it was sent.
- **400 seeds of the sequence test** found one more loss, at seed 201. The lot form stayed editable while its save was unanswered, and the answer dropped what was typed since. This was so before the change. It now locks while it saves, as every other form does.
- **Taking out each part of the rule** in turn makes a scenario or the sequence test fail, and 400 seeds pass.

### Review round 1 (Codex gpt-6.3-astra, `d3d7b2a39`): 6 blocking, 1 not

All seven were valid and are fixed, each with a test that failed first except the fixture's.

| Finding                                                                | Origin       | Fix                                                                                    |
| ---------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------- |
| Capture could save old instructions over newer ones                    | Pre-existing | The field waits for the review of the batch taken                                      |
| Archiving elsewhere dropped an unsaved Examine correction              | Introduced   | The editor stays, locked                                                               |
| Examine's lists stayed behind under a draft                            | Pre-existing | Only the photo or lot being corrected is held                                          |
| Capture's recovery remounted the page and replaced Changes             | Pre-existing | The recovery goes through `batchStanding`                                              |
| A failed first Capture read stayed failed                              | Pre-existing | Read again every 5 seconds until it works                                              |
| A failed first operator review said nothing                            | Pre-existing | It says so, and is read again the same way                                             |
| The simulated server replied before its event and cited a missing file | Introduced   | Order, lot revision and citations follow the server; one hint can cover several events |

CI's planning check also failed: the change's `type` and `decision` named values it doesn't allow. The local OpenSpec validation doesn't check them.

### Impact check and adversarial pass before round 2

- **Forms that an archived batch now reaches with a draft** (`git grep` for `Discard` and `drafts.forSource` under `components/processing` and `components/review/records`). The seeded test, extended with archiving, found that batch instructions had no discard while archived, and unsaved input blocks resuming. The two lot question forms in Examine had the same gap. All three can now discard. The readings, regions, stepped answers, image choices and session messages already could.
- **Each place the settings queue jumps to another revision** (`queue.reset` and `queue.rebase` in `BatchSettingsPanel`): both now hold the instructions. The first fix covered only the reset.
- **A correction can be pushed off Examine's short list** when lots before it go, so a held lot always shows.
- **Readers of the recovery** (`retrySavedValues`): the timer, Try now, Discard my changes and a refused answer. Each now leaves the taking to the rule.
- **Extra reads:** the tests check that none follows once a read works.
- **A first review that fails on Review's lots** showed two banners. An existing test caught it; the page's own shows alone.

### Review round 2 (Codex gpt-6.3-astra, `f13cb271b`): 6 blocking, 1 not. Stopped here

Two rounds in a row found the same three kinds of problem, so each now gets a rule instead of another patch. The coordinator agreed the first four rules and moved the last out.

| Finding                                                                                       | Origin       | Rule                                                                                                                               |
| --------------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| A late older read reloaded Processing under a draft                                           | Introduced   | Only the operator remounts Processing                                                                                              |
| An instruction save answered late reloaded Examine under a draft                              | Introduced   | Only the operator remounts Processing                                                                                              |
| Processing went back to an older batch while a review loaded                                  | Introduced   | The batch on screen never goes back                                                                                                |
| A failed read on Review or Changes stayed failed                                              | Pre-existing | One retry covers every failed read on the page                                                                                     |
| Capture held back a change without saying so                                                  | Pre-existing | The banner follows only what is held back, or a failed read                                                                        |
| Old instructions could be saved over newer ones while composing                               | Pre-existing | Moved to [#1676](https://github.com/MitchReyno/InvenTree-Importer/issues/1676) with round 1's partial fix, which is taken out here |
| The simulated server took instructions on an archived batch and left a corrected lot unmarked | Introduced   | The server's transitions are mirrored                                                                                              |

#### What each caller relied on the remount to reset

Written before the remount was removed. A confirmed answer, an instruction save, a Match answer that moved the revision and every Examine edit remounted Processing.

| State                                                              | Caller                                          | Without the remount                                                                                                                              |
| ------------------------------------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Answer draft, step, retry key and refusal                          | Answers on the page, in the drawer and in Match | `SteppedAnswerForm` clears them once its answer resolves, and only then                                                                          |
| Page question pin                                                  | Page answer                                     | `answered_here` hides the form; it is never pinned again while confirmed                                                                         |
| Drawer question pins                                               | Drawer answer                                   | `nextPins` drops a clean form whose question closed, and moves the others to the new revision                                                    |
| Open drawer, its session and its link                              | Any                                             | It stays open, so the store that brought it back is removed                                                                                      |
| Focus after an answer                                              | Page and drawer answers                         | `answerOutcomes.pendingFocus` on the page, `DrawerAnswers` in the drawer                                                                         |
| Answered questions                                                 | Answers                                         | Confirmed answers stay in Batch's store until a read has them. Match keeps its own while it is open, since a closed match question never reopens |
| `busy`, `saving` and the refusal banner                            | Every command                                   | Cleared when the command ends, or when the next starts                                                                                           |
| Match's error and unconfirmed keys                                 | Match answers                                   | The error clears when an answer starts; a key stays until its send is confirmed or refused                                                       |
| Instruction draft and error                                        | Instruction save                                | `InstructionField` clears them when its save resolves                                                                                            |
| Reading, region, question and identity drafts                      | Examine edits                                   | Each clears its own on success and keeps it on refusal                                                                                           |
| Identity answer opened but not changed                             | Any                                             | It goes when its question closes, so it isn't still open if the question is asked again                                                          |
| Navigation guard                                                   | Instruction and reading saves                   | Held until the save resolves: `InstructionField` counts its save, and a photo keeps its accepted readings while one is unsaved                   |
| "Load current values" after a refusal                              | Examine's question forms                        | The operator asked, so the newest batch is accepted and the draft stays                                                                          |
| Chosen lots and the queue key                                      | Queue work                                      | The choice stays; retired lots aren't sent, and the key follows the revision                                                                     |
| Examine's lens, open editor and longer list, session pages, scroll | Any                                             | They stay, where the remount used to lose them                                                                                                   |

### Impact check and adversarial pass before round 3

- **Every way Processing can unmount a form** (`git grep` for `key=`, `setReset` and `readAfterSave` in `Batch.tsx`, and for conditional forms under `components/processing`). Only the discard raises Processing's key. A pinned question, a held photo or lot, a drawer form and a Match form each stay while they hold a draft.
- **A reload that lands on another tab.** It remounts nothing there. With a draft open it isn't taken either, since the draft's save would then name values its form never showed.
- **The drawer's move of focus** was judged from when the save finished. Without the remount that took focus from an operator who had moved on meanwhile. It is now judged from Send. An existing test, once it no longer waited for a remount, caught it.
- **An earlier problem** was cleared by any answer's reload. `clearProblemOnce` now does so for every read after a save and every retry, once nothing is unsaved.
- **After a saved correction** Examine's editor stays open, where the remount closed it. Several readings of one photo are often corrected together, and Save turning off shows it was saved.
- **Each rule was taken out in turn**: the key, the saves, the instruction save, the cross-tab check, the guard, the last batch shown, the retry and the banner. A scenario fails for each. "Load current values" is covered only by the identity answer's sequence test, which models the batch around it.
- **The random orders** now ask and answer questions on the page and in the drawer. They found no fault there. A run costs more, so CI's count goes from 40 seeds to 24.
- **The identity answer's random orders**, with the remount taken out of the batch they model, failed at seed 8. An answer opened and left as it was stayed open through its question closing and being asked again. It now goes with the question.
- **A draft begun after the discard was pressed**, while its read is on the way, was dropped (Pre-existing). Only a draft there when it was pressed is.
