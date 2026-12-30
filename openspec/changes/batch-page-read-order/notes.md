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
