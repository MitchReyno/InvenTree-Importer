# Implementation notes

PR-A decides in one place when the batch page takes, shows or holds back a newer batch.

## Changes to the plan

None.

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
