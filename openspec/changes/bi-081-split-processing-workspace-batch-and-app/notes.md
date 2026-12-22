# Implementation notes

Planning only; no PR has been delivered yet.

## Changes to the plan

- **2026-12-22T23:39+11:00, planning:** Recorded Mitch's decisions: priority Medium, and one change with three PRs.
- **2026-12-23T00:30+11:00, review round 1:** Adopted the rule that a hook moves only as a contiguous run called where the run was.
  - Kept App's two runs (`useBootstrapLifecycle` at 155–428, which owns `prepared`; `useFeatureClients` at 429–536), Batch's store memos (`useBatchStores`) and plain decisions.
  - Dropped `useSessionDrawer`, `useAnswerFocus`, `useSavedBatch`, the redirect hook and the queue and drawer components.
  - JSX-returning helpers stay in the TSX file.
  - The update-required rule now has two forms: render-time comparisons and live reads.
  - The unit-test gap entries stay.
  - Size L to M.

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
- **2026-12-23T00:30+11:00, after review round 1, aimed at inputs, failures, dependencies and order:**
  - Traced App's two runs by script. Inputs to 155–428 are ten values, all declared before 155. Outputs are the eight values App uses after 428.
  - The feature-client run reads seven values and returns six.
  - Neither run holds a hook from outside its responsibility. App's only later Effect (546) stays after both.
  - Found that three `update_required` sites read `writeGate.blocked()` live while four compare the render snapshot. Replacing one with the other would change timing, so the design keeps two forms.
  - Checked that `freshUnavailable` reads values declared after it (`waitReason`, `runnerDisabled`). As an argument-taking function it is called where it is today, after they exist.

## Review rounds

- **Round 1, Codex, on `2bf05460`:** this change's findings:
  - **Finding 9 (blocking, valid):** hooks called at their first state move Effects. Fixed with the contiguous-run rule and by dropping the hooks it rules out. The remaining App move gets a restore-handoff regression.
  - **Finding 10 (blocking, valid):** `prepared` had no owner, and the two refetches differ. Fixed: `useBootstrapLifecycle` owns `prepared`, and both refetch calls are kept.
  - **Finding 14 (non-blocking, valid):** JSX helpers, and the Batch coverage wording. Fixed.
  - **Finding 15 (non-blocking, valid):** coordination with BI-011 PR-E. Fixed.
  - Rejected: none.
