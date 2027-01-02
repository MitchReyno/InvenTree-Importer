# Implementation notes

Implementation started on 2027-01-01.

## Changes to the plan

- **2026-12-22T23:39+11:00, planning:** Recorded Mitch's decisions: priority Medium, and one change with three PRs.
- **2026-12-23T00:03+11:00, review round 1:** Adopted the rule that a hook moves only as a contiguous run called where the run was.
  - Kept App's two runs (`useBootstrapLifecycle` at 155–428, which owns `prepared`; `useFeatureClients` at 429–536), Batch's store memos (`useBatchStores`) and plain decisions.
  - Dropped `useSessionDrawer`, `useAnswerFocus`, `useSavedBatch`, the redirect hook and the queue and drawer components.
  - JSX-returning helpers stay in the TSX file.
  - The update-required rule now has two forms: render-time comparisons and live reads.
  - The unit-test gap entries stay.
  - Size L to M.
- **2026-12-23T00:29+11:00, review round 2:** Changed the plan's form. Two rounds found the same class: line-by-line inventories of what a moved body needs miss entries. The design now keeps only decisions (owners, dependency direction, state ownership, invariants, known traps). Each PR's first task derives the inventories with tools and states when the PR stops.
  - Replaced the latch regression with one matching today's behaviour (B8).
  - Named the hook's imports and the `HistoryChanged` propagation as invariants (B9).
  - Dependency lists follow `updateRequired`; `SAVED_VALUES_RETRY_MS` moves with its hook; the `blocked()` case comes before `updateRequired()`'s (N8).
- **2027-01-01T18:46+11:00, before PR-A:** Refreshed the plan against `main` at `e52955ec7`.
  - Dropped the prerequisite on BI-028's PR-B4, PR-B5 and PR-C. It was there to avoid conflicts, and none of them has started. Mitch asked for this change now. BI-011 PR-E has merged.
  - App's first run now starts at `refetchBootstrapRef`, not `bootstrapSeq`, and so includes the write gate and `useAccess`. #1394 had put sign-in access between them. The shorter run needs 15 inputs and would change dependency lists; the longer one needs 2 and changes none.
  - Batch's route decisions go to `stage-route.ts` instead of `batchState.tsx`, which holds the Batches list's pills.
  - The whole frontend suite runs in CI rather than locally.

## Unexpected challenges

- **2027-01-01T19:05+11:00, PR-A:** A full screenshot check can't finish: the `header-disclosure` fixture page throws on `main` too. Filed as #1782. The other 13 pages are compared, in groups with `--only`.
- **2027-01-01T19:05+11:00, PR-A:** The `changes` pages can differ by up to 28 pixels between captures of one commit on a busy machine. A difference there counts only when captures of the base never show it.
- **2027-01-02T13:47+11:00, PR-A, `main` at `046a3c003` taken in:** BI-028 and other changes had edited all three files. The plan still holds, with three differences.
  - Start fresh now also waits for the read a decision came from and for the agent settings it used (`freshEligibility`), so `StartFreshContext` carries both. The archive flag and the retired lots come from the newest read.
  - Batch keeps three stores by batch ID, not four: the sharper-photo requests moved to the shared pending sends.
  - Adopting a restored history now also forgets the keys of messages a receipt lookup didn't find (`forgetNotFound`), inside the run `useBootstrapLifecycle` takes.
- **2027-01-02T14:11+11:00, PR-C, same `main` taken in:** `useBootstrapLifecycle` calls `forgetNotFound` where App did, just before the gate adopts the history. No test on `main` noticed without it, so the hook's suite gained one.
- **2027-01-02T14:11+11:00, all three PRs:** #1782 is fixed, so the screenshot check covers all 14 fixture pages. Captures of `main` differ from its own baseline on the `changes` pages and `evidence-viewer`, and the PRs are judged against repeated captures of both.

## Decisions made during implementation

- **2027-01-01T19:05+11:00, PR-A, derivation at `e52955ec7`:**
  - Moved as they were: `isAgentStage`, `lotStage`, `onStep`, `liveRead`, `refusedFrom`, `refusalAfterLeaving`, `unreadAfterFailureMessage`, `RECOVERABLE`, `NOT_CONFIRMED` and the `CommandRefusal` type. None read anything from the component.
  - `freshUnavailable` read `client.replaceSession`, `batch.archived`, `offline`, `runnerDisabled` and `waitReason`, now passed as one `StartFreshContext` built once all five exist. `lastingRefusal` also takes the retired lots.
  - `nextFocusAfter` read `view`, `sessionPageJobId` and the listed questions, now arguments read when the answer is sent, as before.
  - No hook or dependency list changed. The new file imports nothing from a component.
  - Reaching tests: the six `ProcessingWorkspace.*` suites, `ProcessingStage`, `AnsweredQuestions`, `OperatorSurfaces`, `ProcessingSessionRows`, `ProcessingShell.feature`, and through `Batch` the `Batch.*` and `App.*.feature` suites.

- **2027-01-01T19:35+11:00, PR-B, derivation on top of PR-A:**
  - `useBatchStores` takes `id` and returns the four stores. They were four adjacent memos, and the hook is called in their place. It imports the sharper-request store from `ExamineView` and the other three from `processing/`, as `Batch.tsx` did.
  - `useSavedValuesRetry` and its interval moved unchanged. It takes `savedValuesUnavailable` and `retrySavedValues`, returns nothing and imports only React. Its call stays where it was.
  - `manualStage` and `stageRoute` read only their arguments.
  - Dependency lists are as before: `[id]` on the four memos and `[unavailable]` on the retry Effect.
  - Reaching tests: the `Batch.*` component suites, the thirteen `App.*.feature` suites and `ProcessingShell.feature`.

- **2027-01-01T19:55+11:00, PR-C, derivation on top of PR-B:**
  - `useBootstrapLifecycle` takes `hasUnsavedInput` and `onDirtyChange`, and returns the eleven values App reads afterwards. Every hook from `refetchBootstrapRef` to `refreshBootstrap` is inside, in its old order.
  - `useFeatureClients` takes the bootstrap, history, history epoch and gate. It returns the scope, the clients App passes on itself and the set it provides.
  - Compared line by line with `App.tsx` before the move, only the update-required comparisons and the bootstrap type's name differ. Dependency lists are as before and still name `writesBlocked`.
  - The gate's own `blocked()` and `latch()` keep their direct comparisons. They are the rule's definition, not readers of it.
  - Reaching tests: the thirteen `App.*.feature` suites, `ProcessingShell.feature`, `write-gate.dom`, `IntakeConnection` and `ServerState`.

- **2027-01-01T19:55+11:00, PR-C:** BI-028's PR-B4 opened as #1791 during this work, so the plan now says whichever lands second takes the other in. A trial merge had no conflict.

## Open items

- Introduced: none.
- Pre-existing: #1914, `Batch.follow.test.tsx` runs near its time budget, so Test speed can fail. It fails on `main` too.

\#1782, the pre-existing `header-disclosure` fixture failure (from #194), is fixed on `main`.

## Pre-review adversarial pass

- **2026-12-22T23:39+11:00, planning, on main `765e9c8a` merged:**
  - The merge changed no frontend file, so the counts hold: 13, 9 and 5 `useState`, and 11 `update_required` sites (4 latch calls and 7 comparisons).
  - Every named hook, function and test file exists. The `use*` hooks, `workspace-rules.ts` and `updateRequired()` are new names this plan introduces.
  - Each PR covers one file and its own tests.
- **2026-12-23T00:03+11:00, after review round 1, aimed at inputs, failures, dependencies and order:**
  - Traced App's two runs by script. Inputs to 155–428 are ten values, all declared before 155. Outputs are the eight values App uses after 428.
  - The feature-client run reads seven values and returns six.
  - Neither run holds a hook from outside its responsibility. App's only later Effect (546) stays after both.
  - Found that three `update_required` sites read `writeGate.blocked()` live while four compare the render snapshot. Replacing one with the other would change timing, so the design keeps two forms.
  - Checked that `freshUnavailable` reads values declared after it (`waitReason`, `runnerDisabled`). As an argument-taking function it is called where it is today, after they exist.
- **2026-12-23T00:29+11:00, adversarial pass against the invariants:**
  - `hasInvalidConfiguredHistory` and the bootstrap types are used only inside the run and by App's `useState` types, so moving them to `lifecycle/` creates no import from App.
  - Hook order: both runs are contiguous at `765e9c8a`, and the derivation rechecks this at each PR's base.
- **2027-01-01T19:05+11:00, PR-A, before review:**
  - Readers: the component was the only reader of every moved name. Siblings: no other file holds a copy of these rules.
  - Order: `StartFreshContext` is built after `runnerDisabled`, and every caller runs after that in the render or in a handler.
  - Tried flipping four conditions (session page, archive, attempt-only refusal, unclaimed attempt). Each failed a new test.
- **2027-01-01T19:35+11:00, PR-B, before review:**
  - Readers: `Batch.tsx` was the only reader of the stores' memos, the retry hook and the two route functions. Siblings: no other page keys stores by batch this way.
  - State: each store is still made when the page mounts or `id` changes. The retry timer still starts when saved values become unreadable and stops on recovery or unmount.
  - Tried a store that ignores `id`, a retry that goes on after unmount, and swapped Changes screens. Each failed a new test.
- **2027-01-01T19:55+11:00, PR-C, before review:**
  - Readers: App was the only reader of the moved code. Other files that compare with `update_required` are listed in the proposal as out of scope.
  - Order: both hooks are called where their runs were, so the Effects keep their order, route-chunk preloading last.
  - Tried each rule the tests name: a retry that joins, a refresh that replaces, a handoff offered after a needed update, and media without the capability each failed a test. Three guards did not fail alone, because the code checks the generation twice; removing each pair is recorded on the PR.
  - A prepared read left over after a restore ends can't be seen from outside the hook, so the test checks what the operator sees: the next restore offers nothing until its own bootstrap is read.

## Review rounds

- **2026-12-23T00:03+11:00, round 1, Codex, on `2bf05460`:** this change's findings:
  - **Finding 9 (blocking, valid):** hooks called at their first state move Effects. Fixed with the contiguous-run rule and by dropping the hooks it rules out. The remaining App move gets a restore-handoff regression.
  - **Finding 10 (blocking, valid):** `prepared` had no owner, and the two refetches differ. Fixed: `useBootstrapLifecycle` owns `prepared`, and both refetch calls are kept.
  - **Finding 14 (non-blocking, valid):** JSX helpers, and the Batch coverage wording. Fixed.
  - **Finding 15 (non-blocking, valid):** coordination with BI-011 PR-E. Fixed.
  - Rejected: none.
- **2026-12-23T00:29+11:00, round 2, Codex, on `06dc1937`:** this change's findings:
  - B8 and B9 (blocking): both valid, verified at `write-gate.ts:225–237`, `App.tsx:284–289` and `App.tsx:377–415`.
  - N8 (non-blocking): valid.
  - Rejected: none.
- **2026-12-23T00:42+11:00, round 3, Codex, on `d6c5e63f`:** this change's findings: B5 (blocking) and N1 (non-blocking). Both valid. Rejected: none.
  - B5: a derived `updateRequired` value in dependency lists would stop Effects that rerun today on `writesBlocked` changes that leave the predicate false (for example the effect at `App.tsx` 272–281). The plan now centralises only the comparison, as a plain exported predicate `requiresUpdate(writesBlocked)`; the lists keep `writesBlocked`. A dependency list losing an entry is now a stop condition, because `exhaustive-deps` accepts a narrower list.
  - N1: reaching tests as in BI-078.
  - Pre-review pass: checked "`prepared` … cleared only when the history boundary ends" against `App.tsx` 283–289 (the only `setPrepared(null)`), and the handoff's generation check at 307–308. Both hold.
- **2026-12-23T00:51+11:00, round 4, Codex, on `77cb484b`:** N3 (non-blocking), valid: review entries now carry timestamps. No other finding for this change. Rejected: none.
  - Pre-review impact check: the round changed review metadata in this file only.
- **2026-12-23T00:57+11:00, round 5, Codex, on `5a56af4f`:** N3 (non-blocking), valid: dropped the claim that timestamps match commits, and recorded round 4's impact check. Rejected: none.
  - Pre-review impact check: review metadata only.
- **2026-12-23T01:02+11:00, round 6, Codex, on `f2bc91d8`:** N2, valid: added round 5's impact check. Rejected: none. Impact check: notes only.
- **2027-01-01T19:30+11:00, PR-A round 1, Codex gpt-6.2-sol, on `6e80c8f0`:** 3 blocking, 3 non-blocking.
  - Fixed: what a contiguous run is (the App span has derived values between its hooks); the App suite count; the screenshot exclusion; a second lasting refusal in the `lastingRefusal` test.
  - Rejected: that `client.replaceSession`, `batch.archived` and the question list are now read earlier. Each is a plain value fixed for the render, so no caller can see a different one.
- **2027-01-01T19:40+11:00, PR-A round 2, Codex gpt-6.2-sol, on `82f3fb0a`:** 0 blocking, 1 non-blocking, fixed: the failure message had no case for a retry refused after the lookup. It also agreed that the earlier reads declined in round 1 change nothing.
- **2027-01-01T19:42+11:00, PR-B round 1, Codex gpt-6.2-sol, on `394577d4`:** 0 blocking, 3 non-blocking. Fixed: routes without an ID are compared exactly, and the notes record the dependency lists. The third asked whether the request-target check had run: it had, and the PR lists it.
- **2027-01-01T20:10+11:00, PR-A round 3, Codex gpt-6.2-sol, on `da38441c`:** 0 blocking, 3 non-blocking, all plan wording and all fixed: a partial list of the bootstrap hook's outputs, a check list that read as if CI's part had run, and a missing suite in the proposal.
- **2027-01-01T20:12+11:00, PR-B round 2, Codex gpt-6.2-sol, on `9adc3f8e`:** 0 blocking, 2 non-blocking, both fixed: the retry test now checks the full five seconds after an attempt ends, and the notes list every import and input.
- **2027-01-01T20:14+11:00, PR-C round 1, Codex gpt-6.2-sol, on `036ea8c5`:** 0 blocking, 2 non-blocking, both fixed: the health reply in the restore-handoff cases is now valid apart from its history header, and the design describes the guarantee the test can see.
- **2027-01-01T20:40+11:00, final round over all three PRs, Codex gpt-6.2-sol, on `c6d8bc8c`:** 0 blocking, 1 non-blocking, fixed: task 3's acceptance said suites that gain cases pass unchanged. That wording fix was not reviewed again.
- **2027-01-01T20:20+11:00, PR-C, after CI:** Coverage showed no unit test ran four moved lines. The access, bootstrap, restore-boundary and restore-handoff feature suites cover two of them. They passed with either of the others disabled, which read bootstrap again after a reply naming no history. That gap is from before the move. Hook tests now cover all four.
- **2027-01-01T20:45+11:00, PR-C, Codex gpt-6.2-sol, on the tests added after CI (`8ec37009`):** 1 blocking, 2 non-blocking, all fixed: the access-check test now proves the session check is sent before bootstrap is read, the refusal uses the server's message, and the entry above names the suites.
- **2027-01-01T20:50+11:00, PR-C, Codex gpt-6.2-sol, on `1ce6213c`:** 0 blocking, 1 non-blocking, fixed: bootstrap in the access test now reports the refusal until the check completes, as the server's shared session access does. With that reply the test hung: a refused read waits for access and is then sent again, so the test now starts the read, restores access and sees it succeed.
- **2027-01-02T14:22+11:00, PR-A, Codex gpt-6.2-sol, on `fd29c14c` (`main` taken in):** 0 blocking, 1 non-blocking, fixed: the screenshots had not been repeated. They now have been, on PR-A and on PR-C's head, with no change beyond what repeated captures of `main` show. Merged as #1787.
- **2027-01-02T14:22+11:00, PR-B and PR-C, Codex gpt-6.2-sol, on `e8110f7b` (`main` taken in):** 1 blocking, 2 non-blocking, all fixed. The feature-client test passed with a client missing, so it now names each one. The design said tests are unchanged where two cases were added. The screenshots were still running.
- **2027-01-02T14:26+11:00, PR-C, Codex gpt-6.2-sol, on `f8130e7e`:** 1 blocking, fixed: the same test passed without the inbox half of the batch client. That client is the only one built from two, and the test now checks both.
- **2027-01-02T14:30+11:00, PR-C, Codex gpt-6.2-sol, on `eac8164f`:** 1 blocking, fixed: the same test passed with the batch client's halves in the wrong order. Three rounds found the same kind of gap, so the test no longer checks which clients exist. It sends one read through each and checks the address.
- **2027-01-02T14:33+11:00, PR-C, Codex gpt-6.2-sol, on `dc3d367d`:** 1 blocking, fixed: the reads were sent only with media enabled. They are now sent with it on and off.
- **2027-01-02T14:37+11:00, PR-C, Codex gpt-6.2-sol, on `26462ae3`:** 0 blocking, 1 non-blocking, declined: a wrong CSRF token given to the media client would pass the hook test. The browser test that uploads a photo would catch it. PR-B merged as #1794.
- **2027-01-02T14:51+11:00, PR-C merged as #1797, which closed #1193.** Test speed was red on PR-B and PR-C for `Batch.follow.test.tsx` alone (#1914, pre-existing: it also fails on `main`).
- **2027-01-02T14:53+11:00, PR-Z, Codex gpt-6.2-sol, on `2049e290`:** 2 blocking, both fixed: #1914 was missing from the open items, and BI-078's archived proposal still linked to BI-077's old directory.
