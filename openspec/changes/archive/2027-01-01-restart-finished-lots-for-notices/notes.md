# Implementation notes

## Changes to the plan

- **Task 1:** the change first covered every notice, those that leave the output in force included. After round 2 the coordinator chose, on 2026-12-30, to start a lot again only when its output is no longer in force. The rest is [#1638](https://github.com/MitchReyno/InvenTree-Importer/issues/1638). What `drop-stale-amendments` says of a drop alone stands as it was.

## Decisions made during implementation

- **Task 1:** the pass checks that a lot fits before queueing it, with the claim's own checks, rather than restoring an old attempt once the claim has refused it.

## Unexpected challenges

- **Task 1:** the first sequence test passed with the pass removed, because its random orders seldom finished work before failing it. Its rounds are now one turn each, with a notice possible at every point, and it checks after each pass that no notice is without a session.

- **Task 1:** the test fixture's HTTP helper runs a claim pass after every command, so a corrected count or quantity in the sequence was always recovered at once and could never land between two steps. The sequence now makes those edits without that pass (`beforeClaim`).

## Review findings

**Bar:** a finding blocks if a session or operator can reach it in normal use and it leaves a lot stuck, leaves a notice with no session and no sign to the operator, starts sessions without end, or loses correct work for good. One repeated session in a race doesn't block.

**Before round 1:**

- **What was tried:** a notice before, during and after the failed turn and between the recovery's transactions; a count correction, a value notice before it settles, a message sent as context; a paused batch, a lot Match holds, a retired lot (by reading only); two and three failures with Start fresh or a new identity between them; a drop of an amendment at an unchanged revision. Removing the pass, or its limit, makes tests fail.
- **Found and fixed:** Start fresh refused a lot whose membership ended `finished`, so the limit would have had no way out. Two of `drop-stale-amendments`' tests asserted the old limit and now expect the restart.
- **Readers of `replaceableSession`** (search: `git grep replaceableSession`): the Start fresh command and Processing's offer of it, which now agree on a finished lot of a failed session.
- **Readers of a membership's `finished`** (search: `git grep "'finished'"` in `processing`): the group's notice that a lot left, which isn't sent to a failed session; the previous group check; and the new pass.

**Round 1 (`7ed364ff2`):**

- **Fixed (Introduced):** the spec promised a stricter limit than the code. A session started for a notice that fails before finishing still gets the one retry unfinished work gets, and the spec now says so.
- **Fixed (Introduced):** a lot queued again whose photos and notes no longer fit a session failed with no attempt, which Processing doesn't list, so its notice went unseen. A lot that fails while queued now keeps its last attempt when that session failed. The same gap for unfinished lots queued again was Pre-existing, and closes with it.
- **Fixed (Introduced, tests only):** the older sequence counted acknowledged notices as waiting; a context notice, which only Examine gets, was sent to Research; a value notice was made up instead of coming from a changed quantity; and a notice couldn't land between recovery and the read that follows it.
- **Left (Pre-existing):** Match can start such a lot once more past the limit when a search settles before the next pass ([#1637](https://github.com/MitchReyno/InvenTree-Importer/issues/1637)).
- **Impact check before round 2:** every caller that ends a queued lot was read (search: `git grep "endUnclaimedLot\|endQueuedLot"`). Only the claim ends one as failed, for inputs over the limits. Cancel, regroup and a skipped stage end it otherwise and still clear its attempt. A lot no session ever took, or one released from its group, has no failed attempt to keep, so it stays unlisted as before (#1644).

**Round 2 (`6869c8c62`):**

- **Fixed (Introduced):** starting a lot again whose output was in force hid that output from Processing, Records and Review. Such a lot is now left alone ([#1638](https://github.com/MitchReyno/InvenTree-Importer/issues/1638)).
- **Fixed (Introduced):** restoring the last attempt of a lot that no longer fits left three gaps: a lot over the media limit still read as superseded, Start fresh could be refused after a new identity, and a message moved by an earlier Start fresh could be stranded. Nothing restores an attempt any more. The first is Pre-existing in what Processing shows and is [#1639](https://github.com/MitchReyno/InvenTree-Importer/issues/1639). Round 1's gap for unfinished lots queued again is open again as before this change ([#1644](https://github.com/MitchReyno/InvenTree-Importer/issues/1644)).
- **Fixed (Introduced, tests only):** no event could land between a delivery and its acknowledgement, and a made-up drop notice lacked its stale proposal. Drops now name real amendments and are sent by the code that sends them.
- **Impact check before round 3:**
  - What is in force is one SQL fragment, read by the pass and by `finishedIn` (search: `git grep inForceLotProposalSql`).
  - The claim's checks were split so that the pass shares them (search: `git grep "sealable("`). The claim asks the same questions in the same order.
  - The fit check locks media before `restartFinishedLot` locks the job, as the claim does.
  - Nothing reads or writes a restored attempt now (search: `git grep "updateFailedJobAttempt\|selectLastFailedAttempt"` finds only this line).
  - Setters of a finished lot's `failed` state: only `restartFinishedLot`, which the pass reaches only without output in force, so a Failed lot never hides output that stands.
  - What was tried: a drop and a count correction in either order; a stale output whose notice hasn't settled; too large an input and too many photos; a lot whose inputs fit again; a count corrected before recovery, which takes the unfinished lot's path; two and three failures in a row; notices between any two steps of a turn and of a pass. Removing the in-force condition, the fit check, the limit or the whole pass each fails a test, and all but the fit check also fail the sequence.
  - Found and fixed: the sequence passed with the in-force condition or the limit removed, because finished work seldom stood. Half of its rounds now leave what was published in force until the pass is over.

**Round 3 (`9c8f25849`):**

- **Fixed (Introduced):** a lot that passed the size check alone could be refused in a group, whose lot IDs its input also names, and then failed unlisted. The coordinator chose to fix the grouping defect here ([#1266](https://github.com/MitchReyno/InvenTree-Importer/issues/1266), Pre-existing), so a lot refused in a group is sealed again alone.
- **Fixed (Introduced):** the spec promised the notice again to a retry, which is true only while no session has acknowledged it.
- **Fixed (Introduced, tests only):** the drop notice named an amendment that was never merged, which Match wouldn't send. The tests now have the operator confirm the quantity they already gave, which tells Research and leaves its output in force. The sequence compared acknowledgements with the unread list and now uses the items the read returned. A 30-case run then failed on a wrong expectation of its own: output that goes out of force after a pass has looked for such lots is left for the next pass.
- **Corrected:** earlier notes cited #454 for a lot that fails unlisted. That issue is about a cancelled lot's answered questions, so this one now has its own, [#1644](https://github.com/MitchReyno/InvenTree-Importer/issues/1644) (Pre-existing).
- **How a lot can fail for its size with no attempt** (search: `git grep "endQueuedLot(\|endUnclaimedLot("`; only the claim passes `failed`, after `claimable` or after `sealGroup`):
  - A finished lot already too large when its notice would queue it: covered. It is Failed on its attempt and never queued. Round 4 found that this missed a lot that couldn't be sealed at that moment, which is now covered too (see round 4).
  - A lot that fits alone but not with its group's lot IDs: covered, it goes alone (#1266).
  - Lots whose combined media is over the limit: not a failure, before or now. The first goes alone.
  - A lot edited past the input or media limit after it was queued, whatever queued it, a notice included: #1644.
  - A lot too large when Match, Start or Start fresh queues it, or when recovery queues it again unfinished: #1644, unchanged here.
- **Impact check before round 4:**
  - Both reasons for sealing one lot alone now share one path (search: `git grep "sealGroup("`), so both obey the quiet period and both release the group's locks first.
  - Readers of a sealed group (search: `git grep "createLotGroupAttempt("`): it takes the lots, media and inputs from the same seal, so none is left from the refused group.
  - What was tried: the refused lot first and last in its group; one character more, which fails it alone; a full group during the quiet period, where the lot waits rather than going early. Removing the second seal fails the unit test.

**Round 4 (`9071c28c7`):**

- **Fixed (Introduced):** the size check answered "fits" when it couldn't seal the lot at all, because its Part had a selected attachment or no provider was on. The lot was queued, lost its attempt, and failed unlisted later if it was already too large. The coordinator chose the rule in DA-5: a lot gives up its attempt only in the transaction that sealed its input and found it fits. A lot whose Part has a selected attachment therefore keeps its out-of-date output until that is cleared.
- **Fixed (Introduced):** a newer lot refused for its group went alone ahead of the oldest, which a steady run of such lots could keep waiting. The oldest is now in every group sealed (DA-6).
- **Fixed (Introduced, tests only):** the sequence compared notices only within a step, so one lost while the pass restarted a lot went unseen. It now keeps every notice until a session acknowledges it.
- **The rule tested directly:** three rounds had found lots that failed unlisted. After every step the sequence now asserts that Processing lists the lot, unless it was or became too large while queued (#1644). An attachment, a photo that isn't decoded yet and an oversized note are generated events.
- **No provider on:** the settings page refuses to turn the last provider off (`checkAgentSettingsPage`), so this is only possible before the first save. A unit test covers it. The sequence uses the undecoded photo as its second reason.
- **Found by the larger seed search, and fixed (Introduced):** an identity that arrived while a photo was being decoded, on a lot already too large. Match gave the lot a new outcome but couldn't queue it, the pass then marked it Failed for its size, and Start fresh refused it for good as work of an earlier outcome. Such a lot now stays Done until it fits, and is then queued whatever failed before, as Match would have done. A lot queued or already Failed when the identity arrives is Pre-existing: [#1652](https://github.com/MitchReyno/InvenTree-Importer/issues/1652). Processing's Start queues it, which the sequence checks.
- **Impact check before round 5:**
  - Callers that queue or fail a finished lot (search: `git grep "restartFinishedLot("`): one, after the seal, in the same transaction.
  - Readers of `fitsSession` (search: `git grep "fitsSession("`): one, which handles all three answers.
  - Every write that can make a lot sealable appends to its batch's stream: Capture and media edits, `media_prepared`, and Match's writes (search: `git grep "appendEvent(" intake-server/src`). Agent settings have their own revision. A search in another batch that releases this lot's hold ends in this lot's own Match write. The 10 minute look covers anything missed.
  - The heads and settings are read before the look, so a change during it is seen as a change by a later pass. A lot no longer noticed is forgotten. A look that throws isn't recorded, and is retried and logged as before.
  - `claimGroup` always keeps the oldest lot, so each new seal has fewer lots and the loop ends.
  - 30 random orders of the sequence pass. Undoing the three answers, the record of looks, the new outcome rule, its exception to the limit or the oldest lot's place each fails a unit test.
  - What was tried: an attachment and an undecoded photo, each on a lot that fits and on one already too large; a change made during a pass; a change twice within 20 seconds; two lots too large for their group behind a small oldest one, and one of them as the oldest.

**Round 5 (`9ee3d4b1d`):** the coordinator then split the change. The grouping defect is delivered in [#1661](https://github.com/MitchReyno/InvenTree-Importer/pull/1661), and this change keeps the rest.

- **Fixed (Introduced for finished lots, Pre-existing for unfinished ones):** Start fresh sealed the lot without its group, so a lot within about 80 bytes of the limit was accepted and then failed unlisted. This was one more case of a size check that differs from the claim's, so there is now one rule (DA-6). It also closes two more ways they could differ: Start fresh for a lot that no session ever took was sealed without its Match outcome, and Processing's offer used the identity revision the attempt was sealed with.
- **Fixed (Introduced, docs):** the architecture guide left out the exception for a new Match outcome.
- **Fixed (Introduced):** a failed restart was never forgotten when something else took the lot, so a later failure of the same lot wasn't logged.
- **Fixed (Introduced):** `lotClaimRuns` and `restartLooks` took a clock as a parameter, against the backend guidelines.
- **Fixed (Introduced, tests only):** the sequence excused a hidden lot whenever its session had failed with the lot too large, even if recovery had finished it. It now reads how recovery ended the lot's part.
- **Every place that decides whether a lot fits** (search: `git grep -nE "input_capacity|MAX_PROCESSING_INPUT_BYTES|MEDIA_INPUT_MAX|prepareSessionAttempt\(|sealLotAlone\(|sealClaimInput\(|instanceof MediaInputUnavailableError" -- intake-server/src`, tests left out):
  - By the size of the sealed input:
    - The claim (`sealGroup`): `sealClaimInput`, the shared rule.
    - The pass for finished lots (`fitsSession`): `sealLotAlone`.
    - The Start fresh command, for a lot with an attempt and for one with none: `sealLotAlone`, twice.
    - Processing's offer of Start fresh (`jobEligibility`): `sealLotAlone`.
    - `prepareSessionAttempt` itself holds the limit. Its other callers seal the batch's Examine session, which is no lot and has no group: Start fresh, its offer, and `createSessionAttempt`.
  - By the lot's media, before anything is sealed: every one of the above reserves or reads the lot's own scope through `scopeMediaInputs`, which holds those limits. The claim also counts the combined versions of a group, which only decides who joins it.
  - Not a decision about a lot: `model.ts` checks the media manifest inside the sealing. `brief-pages.service.ts` limits a brief's pages, also inside it. `brief-read.service.ts` answers a tool's page read. `examine-trigger.service.ts` handles the batch's Examine.
  - Match (`settleOutcomeStages`), Processing's Start and recovery of an unfinished lot queue without asking. That is #1644.
- **Impact check before round 6:**
  - The claim's input is unchanged: its tests pass as they were, and a new one compares it byte for byte with what `sealLotAlone` gives.
  - `sealLotAlone` reads Match again after its callers have. All callers hold the batch's Capture lock or a read snapshot, so the answers agree.
  - The Start fresh command still locks the agent settings, and its offer and the pass don't.
  - `KeyedFailureRun.keep` is new (search: `git grep "KeyedFailureRun"`): only the pass calls it, with its scan's own key kept.
  - What was tried: the longest note Start fresh accepts, found by bisection through the real routes, then one character more, for a finished lot and for one that failed unfinished; a lot no session ever took; a retained mode under the same and an earlier identity; its own step text. Having `sealLotAlone` seal without the group, as Start fresh did, fails unit tests for the rule, the offer and the command.

**Round 6 (`f7a1286f4`):** one blocking finding and three others.

- **Fixed (Pre-existing for the lot, Introduced as a wrong claim in the spec):** the pass took an output as in force unless it had a stale row or its own Match revision had moved. Processing also shows an output as stale once a note it cites was replaced, which writes no row. Such a lot stayed Done with an unread notice, as on `main`. The operator could see the stale output and, with this change, start the lot fresh. This was one more rule that differs from the one the operator sees, so the pass now uses that one (DA-1).
- **Fixed (Introduced, tests only):** the sequence let any lot whose Match outcome changed while its media couldn't be used wait for Processing's Start, a finished one included. Only a lot that isn't Done at that moment may.
- **Fixed (Introduced, tests only):** the claim input test paired a clear outcome with Research identifying the lot, which Match never records.
- **Fixed (Introduced):** a parameter type was taken from another function's argument position.
- **Every place this change decides whether an output is in force** (search: `git grep -nE "readsStaleSql|finishedIn\(|proposalCurrentnessFacts\(" -- intake-server/src`, tests left out):
  - The pass, for its list and again under the lock (`selectNoticedFinishedLots`): `readsStaleSql`.
  - What Processing shows (`proposalCurrentnessFacts`): the same causes. After every step the sequence checks that Processing shows output it expects in force as current.
  - `finishedIn`, which settling a group, a group's turn and Match's queueing use, is as on `main`. It decides whether work was finished, and leaving a lot Done there hides nothing: the pass looks at it next.
- **Impact check before round 7:**
  - `movedOutcomeSql` moved from Match's repository to `inputs.repository.ts` unchanged, and `STALE_AMENDMENT` has the same two parts.
  - `proposals.repository.ts` is as on `main` again.
  - More lots now count as out of force, so more can reach the limit or the size check. Both keep the lot's attempt, and the output is already shown as stale.
  - Going back to the old rule in the pass fails the new case and the sequence. 30 random orders of the sequence pass.
  - Considered: sessions whose output is stale at once. They can't go on without end, because the limit counts the failures.

**Round 7 (`800a24c3c`):** clean, with three points below the bar.

- **Fixed (Introduced, tests only):** the claim input test's identifying lot had an operator's identity and a full search. The fake now gives it Examine's identity, a local search and Images waiting, as Match does.
- **Fixed (Introduced, tests only):** the sequence decided whether a lot may wait for Start after a call that runs a pass itself. A lot that was Done before that call may no longer.
- **Recorded (Pre-existing, out of scope):** a Done lot with no unread notice isn't queued for an outcome that came while its media couldn't be used. DA-5 now says so. It has the cause of [#1652](https://github.com/MitchReyno/InvenTree-Importer/issues/1652), which now names it.

**Round 8 (`13c0715d1`):** clean, with two test points of the kinds round 7 found. Both now follow the rule and not the case.

- **Fixed (Introduced, tests only):** the identifying lot's search kept the default's strong key and generation. Its request and result now come from one place, with the weak key Examine's identity gives.
- **Fixed (Introduced, tests only):** a lot that was Done, and that Match can't queue for its media, is never excused in the sequence: not for its size (`outgrew`), nor to wait for Start (`needsStart`).

**Round 9 (`df3a350f6`):** clean, with two test points.

- **Fixed (Pre-existing helper, relied on by a new test):** the fake's Examine identity cited another lot's observation set.
- **Fixed (Introduced, tests only):** two new helpers took the batch type from an argument position and now name `FakeMediaBatch`.

**`main` taken in with `revalidate-stale-lots-in-session` ([#1645](https://github.com/MitchReyno/InvenTree-Importer/pull/1645)):** a live session now keeps its lot through a new identity.

- **The pass and a kept lot.** `selectNoticedFinishedLots` takes only a lot whose membership `finished` in a `failed` attempt. A kept lot's membership is `active`, so the pass leaves it. When its session fails, `finishedIn` asks for output under the identity revision now, so a lot not yet published again is unfinished and is requeued once. A new case covers both, and the sequence now changes the identity of held lots at every point in a turn, and checks that the session keeps the lot and is told.
- **Start fresh** (search: `git grep -n "restartMatch\|sealLotAlone" -- intake-server/src`). The offer and the command both take the match from `restartMatch`, set the identity revision to the lot's now, and seal with `sealLotAlone`.
- **#1652 is smaller.** A held lot is told of its outcome whatever its media, and Start fresh accepts a lot whose outcome has moved. The sequence no longer excuses a lot that waits for Start.
- **The spec.** That change removes "Lots leave a group individually", which this one modified. This change's rules are now requirements of their own, so the two can be archived in either order.
- **Impact check:** `finishedIn` no longer looks at pins. It decides only Done or requeued, and the pass asks what Processing shows, as before.
- **Tried on the merged tree:** 30 random orders of the sequence, with identity changes landing between a held lot's delivery, acknowledgement, publish and failure. No lot was started twice for one item.

**CI on `a56508b2b`:**

- **Fixed (Introduced, tests only):** `claim-input.service.test.ts` was over its time budget. Its size-limit case is gone: the offer, the command and the claim each have one at the exact limit. The case that stays compares the two inputs byte for byte, and fails if the lot is sealed without its group.
- **Recorded (Pre-existing, out of scope):** the preview pictures test over the VM relay lost its PostgreSQL connection once ([#1684](https://github.com/MitchReyno/InvenTree-Importer/issues/1684)).

**Round 11 (`56b715b24`):** no defect in the code. One blocking wording and one minor one, both Introduced by the merge and fixed.

- The new kept-lot text promised the next session a notice its last session may have acknowledged. An acknowledged item isn't delivered again, and the next session's input already has the new identity. Every other "is given the notice" in the spec is about an unread one (search: `grep -n "given the notice"`), or says so.
- Shortening `ARCHITECTURE.md` had dropped that a lot with a new Match outcome stays Done until it fits. It is back.

**Round 12 (`786b59a8e`):** clean, with three points below the bar, all Introduced and fixed.

- The kept-lot text left out the retry limit: a lot whose group before failed too stays Failed.
- Two unit tests failed a session without failing its attempt, which a real failure does together. Both now fail both (search: `git grep -n "session_state = 'failed'" -- intake-server/src/processing`).
- A test comment still said Start fresh refuses work of an earlier outcome.

**Round 13 (`6e6c4846d`):** clean, with two points of round 12's kinds, both Introduced and fixed.

- DA-5's exception for the retry now says that only an earlier group that failed without finishing the lot counts.
- The same two unit tests still set a failure's result by hand. They now run `settleFailedGroup` itself (`failSession` in the fake), so the state is what recovery leaves.

**Round 14 (`1431952c1`):** one finding against the bar, accepted as a known limit by the manager of this work.

- Cancelling a lot that a notice queued, before a session claims it, takes it off Processing's lists. The gap is Pre-existing ([#454](https://github.com/MitchReyno/InvenTree-Importer/issues/454)) and any lot queued again can meet it. The route through a notice is Introduced: before, such a lot stayed Done and couldn't be cancelled. It takes the operator's own Cancel, loses nothing, and Start queues the lot again. Limiting which lots restart wouldn't avoid it, because it doesn't depend on size. The fix is planned next, with the other lots Processing doesn't show.

**Round 15 (`27700bd25`):** one blocking wording and one test point, both Introduced and fixed.

- The known limit read as if Start brought the earlier output back. Start brings back only the lot's place in the list. The design says so now.
- The sequence drew at most six gaps in a pass, and one that recovers, restarts and claims a lot has eight steps, so nothing landed between the restart and the claim. The gaps now start at any step.

**Round 16 (`2bbc16048`):** one finding against the bar, of round 14's class, and one test point.

- **Accepted as a known limit by the manager of this work:** a regroup or a skipped stage also ends a waiting lot's job with no attempt, so Processing doesn't list it. The shared cause is that every end of a wait before a claim leaves no attempt. The four ends are in the design (search: `git grep -n "endUnclaimedLot\|endUnclaimedStages" -- intake-server/src`).
- **Checked before accepting it:** a temporary PostgreSQL test ran the same events with and without the restart, and compared the stored output and the lot's records. The output stays stored. The records were the same after a regroup, and while the lot waited when no value had been confirmed. While it waited with a confirmed value, that value was credited to the operator, without its sources. That is [#1682](https://github.com/MitchReyno/InvenTree-Importer/issues/1682), also accepted. The test goes to the change that fixes the listing and the credit, which is next.
- **Fixed (Introduced, tests only):** the sequence noted unread notices only after a whole pass, so one that came and was lost within a pass went unseen. It now notes them after each event.

**Round 17 (`e6ccd2069`):** one finding against the bar, and one test point.

- **Held for the read to be fixed first, as the manager of this work decided:** Research can give an amendment and then its output in one session. A count correction then stales the output and leaves the amendment current. Queueing the lot for the notice hides that amendment, and it stays hidden after the next session finishes. A PostgreSQL test showed that Start fresh does the same on main. The cause is that Processing reads only the current attempt's outputs, as for the limits accepted in rounds 14 and 16. The change that fixes the read goes first. This one then takes it in and drops those limits.
- **Fixed (Introduced, tests only):** the sequence didn't check for lost notices after its closing passes. It now checks after each one.

**`main` taken in with `show-outputs-that-still-count` ([#1703](https://github.com/MitchReyno/InvenTree-Importer/pull/1703)):** Processing now shows a lot's newest outputs whichever session published them, and lists a lot whose wait ended.

- **The limits accepted in rounds 14, 16 and 17 are gone.** A lot started again for a notice stays listed, with its stale output and any amendment that stands, while it waits, when that wait is cancelled and when it fails for its size. The sequence checks Processing against that change's rule after every step, with no exception. Round 16's temporary test isn't needed: that change covers the credit.
- **The pass asks about the newest output only.** It looked for any output in force of the failed session, so an older one, which was replaced, could keep the lot Done beside an unread notice. It now shares its query with `finishedIn`. A new case fails without it.
- **Settling a failed group asks what the pass asks,** so an output citing a replaced note no longer counts as finished work there.
- **Readers checked** (search: `git grep -n "readsStaleSql\|newestStageOutputSql\|finishedIn" -- intake-server/src`): each takes the newest output first.

**Round 18 (Codex):** one blocking finding and three others, all Introduced and fixed. The spec said such a lot reads as Done, but Processing shows any job as superseded while its photos can't be used. A comment still said a restart hides output, a case didn't read the notices it named, and the tasks left out #1703 as a prerequisite. Searched the change and the architecture guide for every other "Done": the rest have usable photos or name the stored state.

**#1703's last round left one point for here:** its fake Processing read took a kept output's identity revision when it was read, not when the output was published. Fixed, and the test now changes the revision in between. The copied-helper check then found that two PostgreSQL tests read a lot's first observation with the same code, so they share `observedOf`.

**Round 19 (Codex), on `5cd833bde`:** nothing blocking. Two low points, both Introduced and fixed: a unit test used a session state that doesn't exist, and comments said only Start fresh restarts a lot left Failed, though Start does too.

**Round 20 (Codex), on `9156147d1`:** one blocking point in the text and one low, both Introduced and fixed. The guide and a comment said an unfinished lot stays Failed when its previous group failed, but only a failure before finishing it counts, so a lot started again for a notice gets its one retry. A fake named a query by its old name. Searched the package, the main specs and this change for every other statement of the limit: the rest agree with the code.

**Round 21 (Codex), on `5b8c6a70d`:** one blocking point in the text and one low, both Introduced and fixed. The guide no longer said that Start fresh resets the limit. The design said the sequence changes photos and notes between a session's calls, but it did so only within passes. It now does both, and 8 random cases pass.

**Round 22 (Codex), on `aa67b6c69`:** one blocking point in the spec, Introduced and fixed: it said a finished lot keeps its attempt while its input can't be sealed, but Match queues it for a new identity even while its Part has a selected attachment.

**Rule for the text:** rounds 18 and 20 to 22 each found a sentence wider than the code. The pass decides only what a notice does, and Match, Start and Start fresh queue a lot by their own rules. Each requirement, decision and risk was checked against that:

- Only what a notice does: the first five requirements, DA-1, DA-2, DA-4 and DA-5. A short requirement now says that they limit nothing else, and the sealing requirement and DA-5 name the notice.
- Also what others do: Start fresh (DA-3, DA-6), the kept lot (Match) and the state table, which lists each of them.

A PostgreSQL case covers the combination the round named.

**Round 23 (Codex), on `d354242e7`:** asked for every remaining mismatch of that class at once, it found three, and two low points, all Introduced and fixed. Each text stated an outcome and left out a condition that the code checks. Every requirement, scenario, decision and risk was then reread against the code's conditions: a paused batch, Match's gate, sealing, size, the failure limit, Start fresh since, an unchanged outcome, and the output in force. That added the missing conditions to the first, the limit and the kept-lot requirements, DA-1, DA-2, the goals, two risks and the state table. Scenarios now say that the failed session was the lot's first.

**Round 24 (Codex), on `cdc322cfd`, the commit that merged:** no fault in the code. Four points of wording, all Introduced and corrected in the archive PR before the specs were synced, as the manager of this work decided: a changed Capture binding lifts the limits as a new Match outcome does, a provisional output is in force too, a scenario left out that its session was the lot's first, and the sequence's outputs cite the growing note only while their session's input holds it.

**Archive PR, round 1 (Codex), on `87215f25d`:** four points about the synced text and one about the tasks, all Introduced and fixed in both the archived deltas and the main specs. The output rule left out provisional outputs, the rule on confirmed fills left out that the confirmed output mustn't be stale, the failed-session rule left out the retry limit, and a scenario here said that a lot stays in its session, which the main specs will say only once `revalidate-stale-lots-in-session` is synced. The scenario now starts from a session that kept its lot. That change's own copy of the failed-session rule still leaves out the limit.

**Archive PR, round 2 (Codex), on `4d359a2f0`:** two more rules said "current" where a provisional output counts too, the same class as round 1's. Every use of "current" for an output in both changes' deltas was then checked and reworded, in the archive and in the main specs.

**Archive PR, round 3 (Codex), on `b5e2ddbfc`:** a scenario promised that an earlier output stays as it was beside a new amendment, though merging the amendment can make it stale. Introduced and fixed. The outcomes of the other scenarios were then checked against what can happen after them: none promises more than the read at that moment.

**Archive PR, round 4 (Codex), on `8a7e554ca`:** the rule on confirmed fills called an output that was only replaced "not stale", though Processing shows it as stale. Introduced and fixed. Every other "stale" in both deltas was checked: one in the kept-output scenario had the same fault, and the rest mean what Processing shows.

**Archive PR, round 5 (Codex), on `f43a977ce`:** the main spec's list of what a Research or Images output is pinned to left out the Capture binding (Pre-existing), which the synced rule on outputs in force names. Added there. `revalidate-stale-lots-in-session` has a copy of that requirement, which it copies again from the main specs when it is archived.

## Final open items

None belongs to this change. Each has its own issue, and all are Pre-existing:

- [#1638](https://github.com/MitchReyno/InvenTree-Importer/issues/1638): nothing shows a notice that waits beside an output in force.
- [#1639](https://github.com/MitchReyno/InvenTree-Importer/issues/1639): a lot over the media limit reads as superseded.
- [#1644](https://github.com/MitchReyno/InvenTree-Importer/issues/1644): a queued lot that grows too large fails with no reason shown.
- [#1652](https://github.com/MitchReyno/InvenTree-Importer/issues/1652): a lot whose photos couldn't be used when its outcome changed isn't always queued.
- [#1637](https://github.com/MitchReyno/InvenTree-Importer/issues/1637): Match can start a lot once more past the limit.
- [#1677](https://github.com/MitchReyno/InvenTree-Importer/issues/1677) and [#1684](https://github.com/MitchReyno/InvenTree-Importer/issues/1684): faults in tests only.
