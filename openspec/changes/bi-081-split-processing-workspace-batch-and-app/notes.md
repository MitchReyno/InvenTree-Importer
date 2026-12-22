# Implementation notes

Planning only; no PR has been delivered yet.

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

## Unexpected challenges

None.

## Decisions made during implementation

None yet.

## Open items

None.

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
