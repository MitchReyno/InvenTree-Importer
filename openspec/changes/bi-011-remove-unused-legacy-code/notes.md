# Implementation notes

BI-011 is planned as sixteen tasks across PR-A to PR-O and PR-Z. PR-A ([#1144](https://github.com/MitchReyno/InvenTree-Importer/pull/1144)) has merged; the rest is not started. This file is written at planning because the plan departs from the brief in places.

## Changes to the plan

- **2026-12-22T01:57+11:00, plan:** The guest-protocol rule (PR-A) admits earlier versions only, not "another version" as the brief said: a newer greeting means the server is the stale side. The brief's section now records it as delivered.
- **2026-12-22T01:57+11:00, plan:** The brief's capture candidates name "Part assignments"; the field omitted is the Part `location`, and the snapshot omits more fields than the brief lists (forming fields, `stock`, `evidence_observations`, `catalogue_drafts`, `creation_notices`, `group_locations`). Task 9 covers them all.
- **2026-12-22T01:57+11:00, plan:** Found beyond the brief and added: the `manual-subject-review/3` wrap fork in `review/model.ts` (task 8); `synthetic-research/1`, `/2` and `restricted-research-stub/1` in the profile CHECK (task 2); the agent settings rollback columns (`legacySelection`, task 4); four more contract fields marked absent from older servers (task 15); the header's Inventory row, the Locations ask box and the `processing-match` "Approval checks the latest search" scenario among the `/6` requirements.
- **2026-12-22T01:57+11:00, plan:** BI-042 PR-E ([#1145](https://github.com/MitchReyno/InvenTree-Importer/pull/1145)) no longer moves retained targets to `/4` or rewrites the cutover policy, and it deletes `dev/effects-migration.ts` itself. The effects work is therefore two PRs: the cutover and activation machinery (PR-K, the follow-up its notes estimate) and the versions (PR-L). #1145 also edits this change's README and `.openspec.yaml` conditions; whichever lands second rebases.

- **2026-12-22T23:44+11:00, plan:** Merged `main` after #1144 (PR-A), #1145 (BI-042 PR-E), #1150 and #1151. The `.openspec.yaml` conflict was resolved by keeping this plan's fields and restating #1145's facts in `conditions`; the README merged cleanly with #1145's text kept.
- **2026-12-22T23:44+11:00, plan:** PR-K and PR-L now wait for BI-042 PR-Z, not PR-E. BI-042's `apply-execution` delta still keeps the `/2`→`/3` switch scenarios, so deleting the code before it syncs would leave BI-042 syncing requirements for removed code. After #1150 and #1151, BI-042 has left only the task 8 evidence, its review boxes and PR-Z.
- **2026-12-22T23:44+11:00, plan:** `owned-fake-media/1` is no longer needed by `/4` (`apply.service.ts:85-88`); it survives as a required field of the `pnpm dev` profile (`dev/state.ts:259`). PR-L removes it, and the developer starts a fresh mock namespace. The `/3`-named stage-effects code stays, because `/4` runs through it.
- **2026-12-22T23:44+11:00, plan:** PR-M no longer folds `bench-intake-view/1`. It is the current question-figure recipe, renders at view size, and "Questions carry pictures" bounds it at 15°.
- **2026-12-22T23:44+11:00, plan:** PR-O waits for BI-040 to sync, not for its task 19.5: 19.5 is done, and its `app-settings` scenario "A tab left open across the update" still requires the read level.
- **2026-12-22T23:44+11:00, plan:** Added to PR-J: the `settings` and `defaults` capture change kinds and their `settings_intent_superseded` refusal, which only tests send (found in the adversarial pass below).

## Unexpected challenges

- **2026-12-22T01:57+11:00, plan:** The OpenSpec validator refuses a MODIFIED block that drops a scenario. Retired scenarios keep their headings and state the behaviour after the removal, as BI-069 did.
- **2026-12-22T01:57+11:00, plan:** Most effects and many `/6` requirements sit in other active changes' deltas (BI-042, BI-043, BI-077, BI-071, BI-040, BI-029, BI-034, `revalidate-stale-lots-in-session`). The design's "Deferred spec deltas" lists them for PR-Z rather than editing those changes.

## Decisions made during implementation

- **2026-12-22T01:57+11:00, plan:** BI-011 owns the lane check (`bench-lane/1`, `noteOutdatedLane`) as an outdated-VM-image guard, but only its version constant goes (PR-C). The outdated report stays because the main spec and BI-040's delta require it. Rejected: deleting the report, which needs a spec change BI-040 must sync first.
- **2026-12-22T01:57+11:00, plan:** The plain provider route goes in BI-011 PR-F, following BI-077's design D7. BI-078 expects BI-077 to delete it (design Q1).
- **2026-12-22T01:57+11:00, plan:** `media-inputs/2` needs no replacement signal: Processing already refuses any `part_attachment` destination, so the version test is redundant (design D4).

- **2026-12-22T23:44+11:00, Mitch:** Q1, BI-011 PR-F removes the plain provider route. Q2, extend `bench-intake-view/2` with arbitrary rotation and remove `documentary-rotated-region/1` (design D10, `capture-media` delta written). Q3, the `legacy` server mode in the frontend feature tests stays; this differs from the plan's recommendation, and PR-O now keeps it and the history handling it tests (design D9). Q4, the old-link redirects stay. Q5, BI-043's rework drops `/1`–`/3`, and PR-L does not wait for BI-043 to sync. Q6, BI-078 waits for PR-A, PR-C and PR-F and moves `noteOutdatedLane`.

## Adversarial pass on the plan

- **2026-12-22T23:44+11:00, before the first external review.** What was tried:
  - **Paths and lines.** Every backticked path in the proposal, design, tasks, README and notes was resolved against `git ls-files`. Every `path:line` range was printed and read against its claim. Fixed `ProcessingProposalV5`/`V6` (`:417`, `:474`), the `runner-config.ts` blob line (`:125`), task 8's manifest names (`MediaInputManifestV1`/`V2`), task 13's decoder lines (`:387-395`), and task 15's file list (no read-level code in `api/server.ts`; `ProcessingJobCard.tsx` reads `continuation.ts`). The only paths that do not exist are `dev/effects-migration.ts`, which the text cites as already deleted, and the `-main.ts` suffix.
  - **Requirement and scenario names.** Checked by search: "Media immutable derived crops" (free, now held here), "Questions carry pictures", "Every surface renders the session's continuation" with "A build that doesn't read continuations" (BI-032), "Model list read again by hand" with "A tab left open across the update" (BI-040), and "Target effect capability gating" and "Apply supported capability scope" (held by BI-042 and BI-043).
  - **Readers of each removal re-searched for PR-H and PR-M**, which come first.
    - PR-H: the review versions are named only in `review/model.ts`, with no decoder. The manifest readers are `processing/model.ts`, `media/input-manifest.ts` and tests. A Part attachment with context is already `/3` today, so `/3` admits every case. Neither has a `minItems` that blocks empty parts. The selection's `/2` carried no field, only the version.
    - PR-M: `documentary-crop/1` has no producer outside tests. The derive command, decoder and bounds helper are its only readers.
  - **Retained requirements against deletions.**
    - PR-L deletes capabilities that the main `apply-execution` and `inventory-target-protection` specs still name. This is the accepted BI-043 lag, recorded in design D8 and "Deferred spec deltas". No other PR deletes what a retained requirement needs.
    - PR-O leaves the history path the `legacy` tests drive.
    - PR-N keeps `/1` for question figures.
  - **Cross-artifact agreement.** Prerequisites and starts-now were compared across the proposal table, the tasks map and delivery map, the design and `.openspec.yaml`.
- **Found and fixed:**
  - PR-K and PR-L must wait for BI-042's sync.
  - PR-O must wait for BI-040's sync.
  - The pre-intent `settings`/`defaults` change kinds were added to PR-J.
  - D10 swaps the unturned-box bounds check for a centre check, because a turned window can lie on the page while its unturned box does not.

## Open items

- None for Mitch. BI-078's own plan is being updated in #1143 (Q6).
