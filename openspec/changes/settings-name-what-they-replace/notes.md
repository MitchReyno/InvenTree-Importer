# Implementation notes

## Departures, surprises and open items

- 2027-01-02T11:38+11:00, task 1: the server composes the whole settings from what is saved and the edit, then runs its existing complete-state code. The purchase order hook composes them too before the lock, and reads nothing from InvenTree for a save that will be refused.

- 2027-01-02T11:38+11:00, task 1: a draft whose kind a save changes is now refused as `setting_changed` while it is in use, because its base can't match. `reference_draft_kind_changed` still covers a retired one.

- 2027-01-02T11:38+11:00, task 1: the main spec's "without silent rebasing" and "stays at its own save's revision" still hold, since the batch revision check stays. The delta only adds requirements.

- 2027-01-02T15:05+11:00, plan: split into two PRs. The design said one was needed, because two would mean reading both shapes. That was wrong: the page can send the new shape first, with the values its save was going to replace anyway, and change its own logic afterwards.

- 2027-01-02T15:05+11:00, plan: #1913 moved to #1925, because it is small and High. Its first review found that reading before the upload let the upload go by itself after access returned. `Introduced` there, and fixed before it merged. Any save that reads first needs the same check.

- 2027-01-02T15:05+11:00, task 1: the rule moved to `contracts/src/replaced-value.ts`, which knows nothing about settings. Behaviour is the same. PR-A holds only what the server asks, whether a save may replace what is saved. How a form's value stands and what a permission allows come with the page, their only caller.

- 2027-01-02T15:30+11:00, plan: notes on task 2 arrive with PR-B, which holds that work.

- 2027-01-02T15:30+11:00, task 1.5: a save works out what it replaces as it is sent, from the batch at the queue's revision (`standsOn`). A settings draft can wait behind another save, so what it was queued from can be out of date. A retry repeats the change kept with its key.

- 2027-01-02T15:30+11:00, task 1.5: Keep reads the review before the batch when instructions were changed here. Instructions saved between the two reads are then refused.

- 2027-01-02T15:30+11:00, task 1.5: text composed while newer instructions arrived was queued over the newer ones, because it had no draft yet. Newer text now waits for composing to end. `Pre-existing`, and newly important because the text now says what it replaces.

- 2027-01-02T15:30+11:00, task 1.5: [#1935](https://github.com/MitchReyno/InvenTree-Importer/issues/1935), [#1930](https://github.com/MitchReyno/InvenTree-Importer/issues/1930) (both introduced by #1925) and #1929 (`Pre-existing`, from #87) have their `TODO` markers here. `Pre-existing` for this change.

## Review rounds

- 2027-01-02T14:09+11:00, round 1, `gpt-6.3-astra` on 235b05e9a, before the split: 3 blocking, 3 not. All fixed. Two are about what PR-A holds, and PR-B's notes have the rest.
  - `Introduced`: the server took a new record the settings start using without its base. It now refuses it, as it did for one they stop using.
  - The design said an instruction retry gives its first answer. It gives the review as it is by then.
- 2027-01-02T15:05+11:00: from the next round on, a fresh Claude Opus 5.6 reviews instead of `gpt-6.3-astra`.
- 2027-01-02T15:48+11:00, impact check before PR-A's first round. Searched for every other use of `batch_settings`, the instructions route and `revision_conflict`. Only the Records fixture still reads the edit unchanged, for its stock defaults. A 412 is already a conflict on every page. Tried to break it with a lost reply then Retry, a draft waiting behind another save, a review older than this page's own save, and text composed over a newer save.
  - Found: nothing checked that an edit is based on what Keep read, or on what the panel followed. Both have tests now, and each fails without its line.
- 2027-01-02T16:07+11:00, PR-A round 1, a fresh Claude Opus 5.6 on d164a65e8: 2 blocking, 4 not.
  - `Introduced`, blocking: instructions seen while text was typed over them were never followed after that text went, so old ones stayed on the page as saved. The panel marked each version as followed even when it couldn't show it. It now keeps no mark. It follows a review at least as new as its own last save, whenever nothing is typed or unconfirmed.
  - `Introduced`, blocking: **Keep my edits** pressed twice could change what a lost save replaced, so its retry was another request. A second press is ignored, and a save is kept whole with its key.
  - `Introduced`, found while fixing that: the read after a refused stock default could also change a later save whose answer was lost. Keeping the save whole covers it.
  - `Introduced`: two comments said only that the queue freezes a payload, and one fixture was misformatted. Both fixed.
  - `Pre-existing`: after Keep, a setting put back to its first value can be taken for no change. PR-B fixes it with #1694, because its queue holds no saved values.
  - `Introduced`, accepted in the design's risks: Processing and the evidence groups can only discard after a conflict.
- 2027-01-02T16:25+11:00, impact check before round 2. Listed again everything that sets `standsOn`, `stockBase` or a lane's saved value. Only settings and the logo add to a payload as they send, and both are now kept by key. An instruction's base can't move while its answer is missing. Tried a review from before this page's own save, a second Keep, and a refusal's read that answers after a later save was lost.
  - Found: a first fix for the instructions let that older review replace text just saved here. The rule above has no such case, and a test covers it.
- 2027-01-02T16:55+11:00, PR-A round 2, a fresh Claude Opus 5.6 on f28f9bed0: 1 blocking, 1 not.
  - `Introduced`, blocking: kept instructions put back before they were sent went over the newer ones, because Keep moved the value that a put-back is compared with. What Keep read is now held apart, and ends when the draft is put back, saved or discarded.
  - `Introduced`: the tests' stand-in for the server took stock defaults without comparing their base. It now compares them as the server does.
- 2027-01-02T16:55+11:00, rule shared by both rounds: **Keep changes only what the next new request replaces.** Twice it moved a value that something else read too, a retry and then a put-back. Listed every reader since. `standsOn` and `keptOver` are read only when a request is first sent, and the request is then kept by its key. Keep no longer touches the queue's saved values.
- 2027-01-02T17:40+11:00, PR-A round 3, a fresh Claude Opus 5.6 on 491b63f4f: nothing blocking, 5 smaller.
  - `Pre-existing`, left for PR-B under #1676: instructions put back while the conflict waits, or while Keep reads, are still sent over the newer ones by Keep. The queue keeps any draft during a conflict. PR-B needs a regression for both moments.
  - `Introduced`, all fixed: two guides named the wrong scope or owner, the tests' stand-in for the server gave unchanged records a new version, and some panel tests showed a review at a revision the page would never pass.
- 2027-01-02T17:50+11:00, plan: `valueStanding` and `permissionStanding` are a pull request of their own, from `main`, because `edit-saved-values-one-way` needs `valueStanding` before PR-B is ready. `permissionStanding` goes with it, to keep the rule in one place.
- 2027-01-02T18:06+11:00, round 1 on 52732cb5e, a fresh Claude Opus 5.6: nothing wrong in normal use, and a test gap that had to be closed. All findings are `Introduced`.
  - The tests missed six ways to break them, mostly a caller's own comparison being ignored. Covered now.
  - The comments didn't say what a change still on its way, a looser comparison or an unanswered save means. They do now.
  - A permission given while only an upload waits has a draft equal to its earlier value, so it lasted after that upload failed. Left for PR-B at first.
- 2027-01-02T18:06+11:00, impact check before round 2: only comments and tests changed. Nothing calls either function yet, and the server's comparison is as it was. Broke the functions in 13 ways, and a test failed each time.
- 2027-01-02T18:14+11:00, round 2 on 45350c165, a fresh Claude Opus 5.6: nothing blocking, 4 smaller. All `Introduced`, and fixed.
  - The permission above is now put back once nothing waits, by asking that before whether it lasts.
  - Two more faults in `valueStanding` passed the tests, both with a change on its way. The comment on a permission didn't explain its three results. Round 1's entry claimed too much.
- 2027-01-02T18:14+11:00, impact check before round 3: asking in the other order changes an answer only when a permission's draft equals its earlier value. Nothing calls it yet. Broke the functions in 16 ways, and a test failed each time.
