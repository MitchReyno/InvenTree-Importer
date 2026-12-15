# Implementation and delivery tasks

## Plan context

Change `load-inventory-details-on-demand` builds on [BI-003](../../../docs/PLANNED_FUNCTIONALITY.md#bi-003--batch-settings-overhaul). See the [proposal and dependency assessment](proposal.md), [design](design.md), [picker acceptance](specs/capture-reference-selection/spec.md) and [Records acceptance](specs/review-records/spec.md).

## Completion and commit ordering

Verify each action, check it and stage the task update with its implementation commit. Keep incomplete actions pending. Put measured request counts and verification outcomes in the PR description. Record design departures in implementation notes as they arise.

## Task map and dependencies

Tasks 1, 2, 4, 5 and the route baseline in 6 can start independently. Task 3 uses task 2. Task 7 exercises the affected views after their query changes.

## PR delivery map

The UI and API delivery PR contains tasks 1–7, including their tests and affected architecture references. Together they deliver the requested on-demand reads, with one compatible server/client rollout and one review. Base `main`, branch `feat/load-inventory-details-on-demand`, subject `feat(load-inventory-details-on-demand): load screens and inventory reads on demand`. Verify contracts, app suites, request counts, independent exact-head review and selected CI before merge.

A second cohesive PR covers tasks 8–11 on `perf/load-inventory-details-on-demand-server-reads`, targeting `main`, with subject `perf(load-inventory-details-on-demand): reduce repeated server reads`. Prioritize 8, 9, 10, then 11. These optimizations can start independently of the UI delivery. Coordinate the Records reader boundary with task 2 and re-run the combined contract and owned PostgreSQL tests on integration. Compare identical scoped synthetic inputs before and after, recording query counts, blob bytes, elapsed times and payload parity as applicable. Use the same independent review and CI gates.

## 1. Request reference candidates when an enabled menu opens

- [x] 1.1 Extend Capture and Settings tests with counting catalogue clients. Establish failures for cold mount, disabled fields, clearing a saved choice, keyboard and pointer opening only the selected model, and deduplication across default and parent location.
- [x] 1.2 Forward menu lifecycle through SearchablePicker and SearchableReferencePicker. Bind useCatalogue to scoped demand, keeping the saved selection renderable in idle, fetching and failed states.
- [x] 1.3 Exercise fresh reopen, stale reopen, retry after failure, immediate typing and delayed responses after changing scope. Run the catalogue, reference-picker, Capture and Settings tests under the frontend test runner and verify exact call counts.

## 2. Serve targeted existing-value lookups from authorized batch mappings

- [x] 2.1 Extend the record route integration and existing-reader tests with a counting synthetic transport. Expect one call for the sixtieth mapped record and zero for foreign/unmapped keys or a rejected input.
- [x] 2.2 Add the bounded request schema, typed client and additive lookup operation. Validate the expected revision against the same projection that supplies the mappings. Resolve and order mapped records before reading through the existing target fences and limits. Preserve omitted, not-found and unavailable outcomes. Keep the legacy GET supported.
- [x] 2.3 Regenerate with `pnpm contracts:generate` and verify `pnpm contracts:check`. Exercise bad keys, length and count boundaries, duplicate keys, same-key remapping before a request and between chunks, target rotation, legacy truncation and a failing upstream record in intake tests and the owned PostgreSQL route fixture. Update the intake architecture's endpoint description.

## 3. Request the details and paths needed by Review

- [x] 3.1 Add failing frontend request assertions for opening Records with empty demand, selecting a late record, switching filters and displaying a draft location whose path needs its parent. Cover a selected detail outside the filtered list.
- [x] 3.2 Replace the boolean batch-wide lookup with scoped keys derived from the rendered rows and selection. On stale revision discard partial details and refresh the projection. Implement bounded sequential lookups and per-chunk progress/failure. Update the frontend architecture's Records read description.
- [x] 3.3 Exercise more than 50 required location keys, overlapping parent keys, partial failure, changing batch/revision mid-read and stale versus fresh caches. Verify lookup identities and maximum concurrency, plus UI states and retained edits.
- [ ] 3.4 Run `pnpm test`, frontend typecheck/lint/build, intake typecheck, contract checks and applicable owned PostgreSQL route tests. Record synthetic before/after request counts for both surfaces and disclose any unverified environment behavior in the PR.

## 4. Supply Agents display data with session-list pages

- [x] 4.1 Add contract and owned database tests for bounded group titles, rows outside the summary cap, live/retired lots, shared Parts, missing subjects and actor/target isolation.
- [x] 4.2 Add the opt-in display response and client cache identity. Resolve labels and link eligibility in bulk in the scoped list transaction. Verify the legacy closed-schema format still validates.
- [x] 4.3 Switch AgentSessions to the enriched pages. Test opening, filtering and Load more with multiple groups and zero browser Capture calls. Record server query counts at increasing group sizes.

## 5. Gate Settings and Ask observers by demand

- [x] 5.1 Test direct links, scrolling across overlapping visible subsections, a hidden polling interval and returning to Sessions after a live hint. Keep draft forms mounted and verify Pause all waits for a fresh read.
- [x] 5.2 Bind Sessions polling and Web research readiness to their own visible regions. Exercise failures and unrelated active observers using synthetic clients.
- [x] 5.3 Gate Ask reads for selected details and parameter conflicts. Verify cold ordinary lists and archived batches make zero Ask-related reads, eligible controls appear, and a fresh session is required after invalidation.

## 6. Measure and defer route JavaScript

- [ ] 6.1 Capture the same production inbox and first-navigation flows before and after splitting Settings, Agents and Batch. Compare compressed initial JS, module requests, time to first useful inbox and first destination content.
- [x] 6.2 Keep navigation and guards mounted across route-level Suspense. Exercise keyboard and direct entry, back, failed chunk retry and dirty-form navigation. Document the measured split decision and accepted first-navigation cost.

## 7. Render independent page regions progressively

- [x] 7.1 Write delayed-promise tests for the UI design-system scenarios. Resolve each pair of reads in both orders, fail one and retry. Assert what is visible and actionable before releasing the pending read.
- [x] 7.2 Add an opt-in ten-row inbox identity response and fetch it independently of the existing enriched inbox GET. Verify stable keyboard and pointer destinations while the contextual Continue action becomes available. Preserve search/order and cache scope, handle mismatched revisions or membership, and verify no per-row HTTP fan-out. Show the Processing activity card independently of the jobs snapshot.
- [x] 7.3 Give slow or failed auxiliary regions in Agents, Settings and Records local loading, failure and recovery states. Preserve navigation, accessible status, focus, drafts and command freshness. Exercise narrow and wide layouts.
- [ ] 7.4 Verify regional arrival with a throttled synthetic browser flow and a delayed/failing auxiliary endpoint. Record time to first usable region separately from time to full content, plus transferred bytes and request counts. Verify the existing warm-cache refresh behavior. Run the owning checks and update both application architecture references.

- [x] 7.5 Reproduce inbox → batch → live-ready invalidation with the real query client, a mounted masthead and Capture availability hook. Assert the owning connection reader runs, no missing-query-function error or degraded banner appears, and no extra health polling is introduced. Implement the passive cache subscription, then exercise a failing scoped read, paused/offline state, scope change, stale timestamps and recovery. Verify edit availability remains fenced.

## 8. Reuse the Processing snapshot within attention

- [x] 8.1 Count Processing reads for one configured attention request and assert the attention projection, including Records-derived decisions, on the same fixture.
- [x] 8.2 Share the read within that request. Verify one successful build, standalone Records fallback, unchanged failure handling and isolation across concurrent batches or targets.

## 9. Derive inbox and masthead counts with bounded summary reads

- [ ] 9.1 Compare the current and proposed summaries on a ten-batch inbox and five counted header batches, including paused, superseded, retired and held-slot jobs, stale questions and truncated work lists.
- [x] 9.2 Implement the summary reader inside the existing transaction. Assert identical counts, work rows and truncation, zero full-snapshot builds on the replaced paths, and zero proposal-body or answer-history reads for those counts. On the same oversized-detail fixture verify detail refuses and valid summary succeeds. Exercise scope and summary-specific refusals. Record database work and response timing.

## 10. Batch the full snapshot’s per-job queries

- [ ] 10.1 Instrument proposal, question and figure statements at 1, 10 and 100 jobs. Include empty jobs, per-job overflow, stale proposals and missing/removed figures.
- [x] 10.2 Use bounded grouped reads and verify statement growth follows chunks, plus no figure query for a batch without questions. Compare ordered DTOs, validation failures, answer budgets and capacity refusals against the baseline.

## 11. Reduce blob work when a preview validator matches

- [ ] 11.1 Trace lookup, bytes read and hashes for cold 200, warm 304, mismatched validator, missing/corrupt file, removed evidence, rendition fallback and foreign target.
- [x] 11.2 Implement the safe lookup/body split. Verify equivalent status, cache headers, body and authorization in each case. Record measured disk and CPU savings and any path that still requires full verification.

## 12. Sync specs and archive

- PR delivery: the change's final pull request, after tasks 1–11 have merged.

- Outcome: the delta specs are merged into the main specs, every `tasks.md` box is checked, the change is moved to `openspec/changes/archive/`. The change is fully archived only after this pull request has merged into `main` and the worktrees and local branches used by the change have been removed.

- Prerequisites: Every other task is complete and its pull requests have merged.

- [ ] 12.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this pull request. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.

- [ ] 12.2 Run `pnpm openspec:overlap --change load-inventory-details-on-demand`, then sync the delta specs into the main specs.

- [ ] 12.3 Record the final open items in `notes.md`, archive the change and update any index links to the archived path.

Keep the following removal rules in every change. Do not drop them when rewriting the plan. Do not make this removal a checkbox. An unchecked box blocks the archive, and the removal happens only after the archive pull request has merged.

Do this only after the sync-and-archive pull request has merged into `main`. Do not remove these checkouts before that merge. Leave remote branches in place; the archive pull request keeps its remote branch. The change is fully archived only once these removals are done.

A local branch belongs to this change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active directories under `openspec/changes/` and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

A worktree is safe to remove when it is unlocked and `git status --porcelain` is empty. A local branch is safe to remove when every commit reachable from its tip and absent from an up-to-date `origin/<base>` is in the commit list of a merged pull request for that branch, and `<base>` is that pull request's base branch. A tip already contained in `origin/<base>` has nothing ahead of its base. Fetch that base before judging. This covers a squash, a rebase, and a merge commit, because that commit list is the set that landed and it stays fixed after the merge.

Remove a safe worktree with `git worktree remove` and no `--force`, then delete its safe local branch with `git branch -d`. Use `git branch -D` only after that proof, and only when `-d` refuses because a squash did not put those commits on the base. Leave remote branches, the repository's integration branch, and another change's checkout.

Leave a checkout that has uncommitted or untracked files, commits outside that merged pull request, no merged pull request, a locked worktree, or a base that cannot be fetched. Report its path, its branch, and which of those it is. Remove it only after the user says to. The change is not fully archived while such a checkout remains, until the user says to leave it. If `gh` or the base cannot be checked, remove nothing.

Run the removals from a checkout that is not being removed. After the pull request has merged, remove every safe belonging worktree and local branch from the main checkout. If you are in one of those checkouts and it is safe, remove the others first, then from the main checkout remove that last worktree and its local branch. A belonging checkout that remains, or one left because its name is ambiguous, means the change is not fully archived until the user says to leave it.
