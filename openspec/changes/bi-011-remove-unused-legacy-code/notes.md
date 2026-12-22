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

- **2026-12-23, review round 1:** PR-J's derivation is now a question (Q8): the plan recommends keeping the stored batch context. PR-N is conditional on Q7: the plan recommends keeping `documentary-rotated-region/1` and dropping PR-N; if Q2 stands, D10 Option B replaces the version planned on 2026-12-22. PR-O also removes the Inventory model selection. PR-L, not PR-K, makes deployments unique per target. Seven requirements gained deltas here, five rows were added to "Deferred spec deltas", and three deltas are left for PR-K and PR-O to write at their start (round 1 table below).

## Unexpected challenges

- **2026-12-22T01:57+11:00, plan:** The OpenSpec validator refuses a MODIFIED block that drops a scenario. Retired scenarios keep their headings and state the behaviour after the removal, as BI-069 did.
- **2026-12-22T01:57+11:00, plan:** Most effects and many `/6` requirements sit in other active changes' deltas (BI-042, BI-043, BI-077, BI-071, BI-040, BI-029, BI-034, `revalidate-stale-lots-in-session`). The design's "Deferred spec deltas" lists them for PR-Z rather than editing those changes.

## Decisions made during implementation

- **2026-12-22T01:57+11:00, plan:** BI-011 owns the lane check (`bench-lane/1`, `noteOutdatedLane`) as an outdated-VM-image guard, but only its version constant goes (PR-C). The outdated report stays because the main spec and BI-040's delta require it. Rejected: deleting the report, which needs a spec change BI-040 must sync first.
- **2026-12-22T01:57+11:00, plan:** The plain provider route goes in BI-011 PR-F, following BI-077's design D7. BI-078 expects BI-077 to delete it (design Q1).
- **2026-12-22T01:57+11:00, plan:** `media-inputs/2` needs no replacement signal: Processing already refuses any `part_attachment` destination, so the version test is redundant (design D4).

- **2026-12-22T23:44+11:00, Mitch:** Q1, BI-011 PR-F removes the plain provider route. Q2, extend `bench-intake-view/2` with arbitrary rotation and remove `documentary-rotated-region/1` (design D10, `capture-media` delta written). Q3, the `legacy` server mode in the frontend feature tests stays; this differs from the plan's recommendation, and PR-O now keeps it and the history handling it tests (design D9). Q4, the old-link redirects stay. Q5, BI-043's rework drops `/1`–`/3`, and PR-L does not wait for BI-043 to sync. Q6, BI-078 waits for PR-A, PR-C and PR-F and moves `noteOutdatedLane`.

## Review round 1 (Codex, at `a182da1a`)

16 blocking and 3 non-blocking findings. Every finding was checked against the code before it was acted on; none was rejected. Fixes are grouped by the class the coordinator named, so each class is fixed as a rule and not only in the cases found.

| # | Finding | Verdict and evidence | Fix |
| - | ------- | -------------------- | --- |
| 1 | PR-H misses tests and docs | Valid: `stage-preparation.functional.test.ts:1574-1665` parses unwrapped facts; `model.operator-review.test.ts:122-129` expects `/1` bytes; `intake-server/ARCHITECTURE.md:118`, `capture/README.md:76` | Task 8 reader table (A) |
| 2 | PR-B breaks the lane lock; misses `workSummary.ts:289` | Valid: `GRANT UPDATE(attempt_id)` (`processing/grants.ts:144`) is the only `UPDATE` grant the `FOR UPDATE` lock (`lanes.repository.ts:21-27`) relies on | `UPDATE(actor_id)` plus an immutability trigger; restricted-role lock test; task 2 reader table, which also found `selectActorLanes` (A) |
| 3 | PR-B misses "Bounded eligible delivery" | Valid: the scenario names unready predecessors; `stable-identity.integration.test.ts:38` reads `processing_dependency` | Delta on "Processing durable command dispatch" (B) |
| 4 | PR-C test and D5 premise | Valid: `shared-vm-policy.functional.test.ts:173-216` passes a `legacy` preview; `coordinator.ts:407` checks release support only | D5 rewritten; task 3 reader table and RED (A) |
| 5 | PR-N cannot encode negative origins | Valid (checked at 44°: the window lies on the page, origin x = −10) | D10 Options A and B; Q7 |
| 6 | PR-N loses sub-pixel frames | Valid (60.6 px; x = 75.8 at 30° rounds off the page) | Same |
| 7 | PR-I would require Part `location` | Valid: `withoutAssignedLocation` (`processing/model.ts:206-212`) strips it from a reused schema | Stays optional (C) |
| 8 | PR-J's derivation loses identity, attribution and presence | Valid (`capture/context-input.ts:9-39`, `settings-intent.service.ts:305-327`) | Recommend keeping the row; Q8 |
| 9 | PR-K FK order and uniqueness | Valid (`0065_effects_cutover.sql:7-10,101-104`) | Drop order; uniqueness moved to PR-L with a duplicate check (D) |
| 10 | PR-K drops the claim grants | Valid: `ifRelation: 'executor_effects_cutover'` (`execution/grants.ts:131-146`) | Grants made unconditional first; restricted-role test (A) |
| 11 | E and G miss requirements; wrong capability for "Processing › Match" | Valid | Five deltas added; unaffected list corrected (B) |
| 12 | Inventory model selection | Valid: `AGENT_SETTINGS_STAGES` (`contracts/src/agents.ts:36`) and stored `stage_selections` survive the wipe | PR-O removes it with a key strip and two deltas; BI-040, BI-029, BI-034 and BI-032 rows added (B, D) |
| 13 | "Apply single physical writer"; BI-042's `owned-fake-effects/3` | Valid (`verification-entry.service.ts:120`) | PR-K writes the first; PR-L the second after BI-042 syncs (B) |
| 14 | PR-O would require meaningful optional fields | Valid (literal-`true` flags omitted when false) | Rule in D9 (C) |
| 15 | Rollout's FK claim is false | Valid: a `/6` input under `synthetic-session/1` survives | D6 table; PR-G's explicit check; wipe as manual prerequisite (D) |
| 16 | PR-Z can archive with unresolved deferrals | Valid: the overlap check does not detect an omitted delta | Task 16.2 resolution table; only BI-043's lag stays open (B) |
| NB1 | D4's RED test exists | Valid | New RED case: an input with no context is `/3` |
| NB2 | Keep the quarter-turn rendition test | Valid | Task 13 keeps its sizes on a 90° rotated region |
| NB3 | PR-F should prohibit plain provider lanes only | Valid | Task 6 acceptance keeps `none none plain` |

Class D also found that PR-D and PR-O were missing from the migration table; both are added (neither refuses anything or needs a wipe). Class C found that `locationDraft` in lot facts is read by presence (`review/runs.service.ts:59-66`), which round 1 did not name; D2 now keeps it optional.

### Pre-review impact check for round 2

- **Readers of the changed plan state.** Each class A table was built by searching names (tables, columns, fields, types and functions), not version strings: `processing_lane`, `processingLanes`, `heldLaneJob`, `selectActorLanes`, `lane_occupied`, `occupies_lane`, the five dropped tables and their camel-case names, `ifRelation`, `evidenceFormat`, `LEGACY_OFFER`, `outdatedOfferRoute`, `bench-lane/1`, `dependency_bytes`, `lotFactsVersion`, the document versions, `LegacyMediaRecipe` and `documentary-crop/1`. Every match is in the task 2, 3, 8 or 13 table with its action.
- **Siblings of each rule.** Locks: every `.for('update')` and `FOR UPDATE` in `intake-server/src` (two: the lane lock, and `rendition-backfill.repository.ts:150`, which PR-B does not touch). Conditional grants: every `ifRelation` (`execution/grants.ts`, `review/grants.ts`, `operations/effects-activation.service.ts:370`); only `executor_effects_cutover`'s blocks name a table a PR drops. Presence: every presence test on review facts (one, `usesLocationDraft`). Migrations: every PR with one (B, D, G, K, L, O) is in D6's table.
- **What moved.** Deployment uniqueness moved from PR-K to PR-L, after PR-L deletes the `/1`–`/3` builds. The Inventory model selection moved to PR-O, which already waits for BI-040's and BI-032's syncs. PR-J's scope now waits for Q8 and PR-N's for Q7.
- **Set and clear.** Agent settings are set by the settings save and kept by the wipe; only PR-O's migration clears the `inventory` key. The lane row is inserted at start and never updated or deleted.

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

- **2026-12-23, after review round 1, aimed at classes A to D.** What was tried:
  - **A, readers.** For PR-B, PR-C, PR-H and PR-M, searched by name and read each hit for its role. Found and added `selectActorLanes` (the lane read behind `lane_occupied`). Checked that the lane lock still works under the new grant: `ON CONFLICT DO NOTHING` needs no `UPDATE` grant, and a row lock does not fire an `UPDATE` trigger. Confirmed no test writes a lane row directly.
  - **B, requirements.** Re-ran the behaviour search (Inventory step, earlier inputs and profiles, plain route, read levels, legacy formats, lanes, cutover, effects versions, rotated regions, predecessors) over the main specs, every active delta and the BI-077 and BI-078 to BI-081 branches. Each hit is now a delta, a deferred row with its holder, a delta a waiting PR writes, or in "Unaffected hits" with its reason.
  - **C, always present.** Tried each field D2 makes required against its readers: only `usesLocationDraft` reads presence. Tried Part `location` against Processing's projection, and PR-O's flags against their producers.
  - **D, refusals.** For each migration, asked which old rows survive it. Found the `/6` input under `synthetic-session/1`, the earlier and `/3` deployments of one target, and the saved Inventory selection. Each now has an explicit check, a move or a strip.
  - **The new deltas.** Re-read the seven new MODIFIED blocks against the code they describe: Processing's tabs end with Match (`navigation/batch-route.ts:28-35`), and the overview's lot table drops Inventory when no lot has it (`LotTable.tsx:20`). The two stage-pipeline rewrites name no consumer, and PR-G's first task checks them against `currentness.service.ts`.
- **Found and fixed:** the `selectActorLanes` reader; `locationDraft`'s presence read; PR-D and PR-O missing from the migration table; the task 10 numbering after PR-J shrank.

## Open items

- **Q7 (Mitch):** keep `documentary-rotated-region/1` as the operator recipe and drop PR-N (recommended), or keep Q2 with D10 Option B.
- **Q8 (Mitch):** keep the stored batch capture context (recommended), or build the history-based derivation in PR-J.
- BI-078's own plan is being updated in #1143 (Q6).
