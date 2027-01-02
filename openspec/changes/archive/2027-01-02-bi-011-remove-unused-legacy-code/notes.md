# Implementation notes

BI-011 is planned as fifteen tasks across PR-A to PR-O and PR-Z. The checkboxes in `tasks.md` say what is implemented. This file is written at planning because the plan departs from the brief in places.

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

- **2026-12-23, review round 2:** The plan changed form. Both rounds found reader and test lists that missed entries, so the design and tasks no longer list readers, tests, docs or lines. The design keeps decisions, invariants, field meanings, prerequisites, spec dispositions, migration refusals and a "Known traps" section; each task's first box derives the rest with tools and names stop conditions (design, "Derived, not planned"), following #1143's BI-078 and BI-079 designs.

- **2026-12-23, plan:** BI-077 retires the synthetic bridge (its D6), so PR-F removes every plain lane, and PR-G also removes the test-only `bridge` route and moves the fixtures to `/7`. BI-080 is cancelled into BI-031 task 9.

- **2026-12-23, plan:** Tasks renumbered after PR-N was dropped: read levels are task 14, the archive task 15.

- **2026-12-23T00:30+11:00, review round 3:** D9's write-level rule now follows BI-028's active `live-updates` delta and BI-034: any change to a non-GET operation's effective request or 2xx response schema, or to what a write means, moves `CLIENT_LEVEL`. The per-PR table is gone; each derivation compares the regenerated `openapi.json` and stops on an unmatched difference. Expected outcomes were derived by trial for the next two PRs and the trial discarded: PR-H no move (`openapi.json` identical after removing `media-inputs/1` and `/2`), PR-M move (`MediaEdit`, `MediaSnapshot`, `MediaReceipt` on the media commands and originals POSTs).

- **2026-12-23T00:40+11:00, plan:** deferred resolutions remove only an earlier-version condition, never live `/7` behaviour sharing its sentence or scenario.

- **2026-12-23T00:59+11:00, review round 4:** D9 and the derivation point at BI-034's effective write-contract projection, which includes `ErrorDto`, instead of restating it. "Writes from an outdated client are refused" is cited as BI-028's active `live-updates` delta; it is not in main yet.

- **2026-12-23T01:06+11:00, review round 5, form change:** "Deferred spec deltas" no longer prescribes wording. Rounds 3 to 5 each found a hand-written resolution that was wrong, the same class as the reader lists, and the holders' text can still change. The table now holds requirement, holder, removed family and PR; one rule above it says how the owning task re-reads the whole requirement and the holder's whole delta, what it keeps, and its stop conditions. What those rounds learned is in the design's "Spec traps".

- **2026-12-23T01:06+11:00, Mitch (via the coordinator):** Q6 revised. BI-078 is only the three guest services (#1143 at `88383ae1`); it waits for nothing beyond PR-A and leaves `noteOutdatedLane`, turn lanes and turn running in `coordinator.ts`.

- **2026-12-23T01:13+11:00, review round 6:** the deferred-delta rule now has four outcomes (already resolved, MODIFIED, REMOVED, not a requirement), and holders are derived by search rather than trusted from the table. Merged `origin/main` (#1143 as `b36dfb30`) without rebasing.

- **2026-12-23T01:20+11:00, review round 7, form change:** only PR-Z resolves "Deferred spec deltas" rows, and only once every holder is archived. Rounds 5 to 7 each found a sync-order case between holders; removing code PRs from the resolution removes the ordering question. Accepted limit: main's specs can lag the code for these rows until PR-Z. Outcomes are recorded per requirement.

## Unexpected challenges

- **2026-12-22T01:57+11:00, plan:** The OpenSpec validator refuses a MODIFIED block that drops a scenario. Retired scenarios keep their headings and state the behaviour after the removal, as BI-069 did.
- **2026-12-22T01:57+11:00, plan:** Most effects and many `/6` requirements sit in other active changes' deltas (BI-042, BI-043, BI-077, BI-071, BI-040, BI-029, BI-034, `revalidate-stale-lots-in-session`). The design's "Deferred spec deltas" lists them for PR-Z rather than editing those changes.

## Decisions made during implementation

- **2026-12-22T01:57+11:00, plan:** BI-011 owns the lane check (`bench-lane/1`, `noteOutdatedLane`) as an outdated-VM-image guard, but only its version constant goes (PR-C). The outdated report stays (design D5). Rejected: deleting it.

- **2026-12-22T01:57+11:00, plan:** The plain provider route goes in BI-011 PR-F, following BI-077's design D7. BI-078 expects BI-077 to delete it (design Q1).

- **2026-12-22T01:57+11:00, plan:** `media-inputs/2` needs no replacement signal: Processing already refuses any `part_attachment` destination, so the version test is redundant (design D4).

- **2026-12-22T23:44+11:00, Mitch:** Q1, BI-011 PR-F removes the plain provider route. Q2, extend `bench-intake-view/2` with arbitrary rotation and remove `documentary-rotated-region/1` (design D10, `capture-media` delta written). Q3, the `legacy` server mode in the frontend feature tests stays; this differs from the plan's recommendation, and PR-O now keeps it and the history handling it tests (design D9). Q4, the old-link redirects stay. Q5, BI-043's rework drops `/1`–`/3`, and PR-L does not wait for BI-043 to sync. Q6, BI-078 waits for PR-A, PR-C and PR-F and moves `noteOutdatedLane`.

- **2026-12-23, Mitch:** Q7, keep `documentary-rotated-region/1` as the operator recipe; PR-N, its `capture-media` delta and Option B are dropped (this reverses Q2). Q8, keep the stored batch context row; no derivation.

## Review round 1 (Codex, at `a182da1a`)

16 blocking and 3 non-blocking findings. Every finding was checked against the code before it was acted on; none was rejected. Fixes are grouped by the class the coordinator named, so each class is fixed as a rule and not only in the cases found.

| #   | Finding                                                              | Verdict and evidence                                                                                                                                                                                    | Fix                                                                                                                                      |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | PR-H misses tests and docs                                           | Valid: `stage-preparation.functional.test.ts:1574-1665` parses unwrapped facts; `model.operator-review.test.ts:122-129` expects `/1` bytes; `intake-server/ARCHITECTURE.md:118`, `capture/README.md:76` | Task 8 reader table (A)                                                                                                                  |
| 2   | PR-B breaks the lane lock; misses `workSummary.ts:289`               | Valid: `GRANT UPDATE(attempt_id)` (`processing/grants.ts:144`) is the only `UPDATE` grant the `FOR UPDATE` lock (`lanes.repository.ts:21-27`) relies on                                                 | `UPDATE(actor_id)` plus an immutability trigger; restricted-role lock test; task 2 reader table, which also found `selectActorLanes` (A) |
| 3   | PR-B misses "Bounded eligible delivery"                              | Valid: the scenario names unready predecessors; `stable-identity.integration.test.ts:38` reads `processing_dependency`                                                                                  | Delta on "Processing durable command dispatch" (B)                                                                                       |
| 4   | PR-C test and D5 premise                                             | Valid: `shared-vm-policy.functional.test.ts:173-216` passes a `legacy` preview; `coordinator.ts:407` checks release support only                                                                        | D5 rewritten; task 3 reader table and RED (A)                                                                                            |
| 5   | PR-N cannot encode negative origins                                  | Valid (checked at 44°: the window lies on the page, origin x = −10)                                                                                                                                     | D10 Options A and B; Q7                                                                                                                  |
| 6   | PR-N loses sub-pixel frames                                          | Valid (60.6 px; x = 75.8 at 30° rounds off the page)                                                                                                                                                    | Same                                                                                                                                     |
| 7   | PR-I would require Part `location`                                   | Valid: `withoutAssignedLocation` (`processing/model.ts:206-212`) strips it from a reused schema                                                                                                         | Stays optional (C)                                                                                                                       |
| 8   | PR-J's derivation loses identity, attribution and presence           | Valid (`capture/context-input.ts:9-39`, `settings-intent.service.ts:305-327`)                                                                                                                           | Recommend keeping the row; Q8                                                                                                            |
| 9   | PR-K FK order and uniqueness                                         | Valid (`0065_effects_cutover.sql:7-10,101-104`)                                                                                                                                                         | Drop order; uniqueness moved to PR-L with a duplicate check (D)                                                                          |
| 10  | PR-K drops the claim grants                                          | Valid: `ifRelation: 'executor_effects_cutover'` (`execution/grants.ts:131-146`)                                                                                                                         | Grants made unconditional first; restricted-role test (A)                                                                                |
| 11  | E and G miss requirements; wrong capability for "Processing › Match" | Valid                                                                                                                                                                                                   | Five deltas added; unaffected list corrected (B)                                                                                         |
| 12  | Inventory model selection                                            | Valid: `AGENT_SETTINGS_STAGES` (`contracts/src/agents.ts:36`) and stored `stage_selections` survive the wipe                                                                                            | PR-O removes it with a key strip and two deltas; BI-040, BI-029, BI-034 and BI-032 rows added (B, D)                                     |
| 13  | "Apply single physical writer"; BI-042's `owned-fake-effects/3`      | Valid (`verification-entry.service.ts:120`)                                                                                                                                                             | PR-K writes the first; PR-L the second after BI-042 syncs (B)                                                                            |
| 14  | PR-O would require meaningful optional fields                        | Valid (literal-`true` flags omitted when false)                                                                                                                                                         | Rule in D9 (C)                                                                                                                           |
| 15  | Rollout's FK claim is false                                          | Valid: a `/6` input under `synthetic-session/1` survives                                                                                                                                                | D6 table; PR-G's explicit check; wipe as manual prerequisite (D)                                                                         |
| 16  | PR-Z can archive with unresolved deferrals                           | Valid: the overlap check does not detect an omitted delta                                                                                                                                               | Task 16.2 resolution table; only BI-043's lag stays open (B)                                                                             |
| NB1 | D4's RED test exists                                                 | Valid                                                                                                                                                                                                   | New RED case: an input with no context is `/3`                                                                                           |
| NB2 | Keep the quarter-turn rendition test                                 | Valid                                                                                                                                                                                                   | Task 13 keeps its sizes on a 90° rotated region                                                                                          |
| NB3 | PR-F should prohibit plain provider lanes only                       | Valid                                                                                                                                                                                                   | Task 6 acceptance keeps `none none plain`                                                                                                |

Class D also found that PR-D and PR-O were missing from the migration table; both are added (neither refuses anything or needs a wipe). Class C found that `locationDraft` in lot facts is read by presence (`review/runs.service.ts:59-66`), which round 1 did not name; D2 now keeps it optional.

### Pre-review impact check for round 2

- **Readers of the changed plan state.** Each class A table was built by searching names (tables, columns, fields, types and functions), not version strings: `processing_lane`, `processingLanes`, `heldLaneJob`, `selectActorLanes`, `lane_occupied`, `occupies_lane`, the five dropped tables and their camel-case names, `ifRelation`, `evidenceFormat`, `LEGACY_OFFER`, `outdatedOfferRoute`, `bench-lane/1`, `dependency_bytes`, `lotFactsVersion`, the document versions, `LegacyMediaRecipe` and `documentary-crop/1`. Every match is in the task 2, 3, 8 or 13 table with its action.
- **Siblings of each rule.** Locks: the `.for('update')` and `FOR UPDATE` sites that lock a table PR-B or PR-K changes (only the lane lock; others, such as `rendition-backfill.repository.ts:150`, `db/targets.repository.ts:23` and `execution/guards.repository.ts:32`, lock tables no PR here changes). Conditional grants: every `ifRelation` (`execution/grants.ts`, `review/grants.ts`, `operations/effects-activation.service.ts:370`); only `executor_effects_cutover`'s blocks name a table a PR drops. Presence: every presence test on review facts (one, `usesLocationDraft`). Migrations: every PR with one (B, D, G, K, L, O) is in D6's table.
- **What moved.** Deployment uniqueness moved from PR-K to PR-L, after PR-L deletes the `/1`–`/3` builds. The Inventory model selection moved to PR-O, which already waits for BI-040's and BI-032's syncs. PR-J's scope now waits for Q8 and PR-N's for Q7.
- **Set and clear.** Agent settings are set by the settings save and kept by the wipe; only PR-O's migration clears the `inventory` key. The lane row is inserted at start and never updated or deleted.

## Review round 2 (Codex, at `477525f4`)

21 blocking and 6 non-blocking findings. Each was checked against the code. One was rejected and one became moot.

| #   | Finding                                                                | Verdict                                                                                                                                                                                       | Fix                                                                                  |
| --- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1   | PR-H misses consumers and independent digest pins                      | Valid (`review/model.vectors.test.ts` pins `materialize` output)                                                                                                                              | Derivation task; trap: independent expectations; digest-equality trap                |
| 2   | PR-M misses readers through enclosing schemas and the decoder protocol | Valid                                                                                                                                                                                         | Derivation searches enclosing schemas; trap: refusal at the decoder protocol         |
| 3   | A 90000 rotated region turns the wrong way                             | Valid (`decode.ts` rotates clockwise after extraction; `rotated-region.ts` inverts the window)                                                                                                | Trap: 270000, assert orientation                                                     |
| 4   | PR-B misses mixed tests                                                | Valid                                                                                                                                                                                         | Derivation classifies dedicated, mixed and pinning tests                             |
| 5   | PR-B misses `laneAttempt` and an orphaned helper                       | Valid                                                                                                                                                                                         | Trial removal and typecheck                                                          |
| 6   | PR-B's RED test already passes                                         | Valid (`lane_occupied` is always false)                                                                                                                                                       | RED is the field and column removal; the lock test is a characterisation             |
| 7   | PR-C loses delivery coverage; socket closes after a refusal            | Valid (`coordinator.ts` destroys the socket in the catch)                                                                                                                                     | Traps                                                                                |
| 8   | PR-I would change `lot.excluded`'s meaning                             | Valid (`brief.service.ts` tests `!== undefined`)                                                                                                                                              | D2 meaningful absence; task 9 RED                                                    |
| 9   | PR-D lacks a delta for "Older image after an upgrade"                  | Valid                                                                                                                                                                                         | Delta on "Status reads never change the guest"                                       |
| 10  | PR-G's RED case already refuses                                        | Valid (422 for an Inventory-only `/7` start)                                                                                                                                                  | `['research', 'inventory']` → 400                                                    |
| 11  | PR-G's check names a nonexistent column                                | Valid (`value_bytes` is `bytea`)                                                                                                                                                              | D6: decode bytes; missing `schema_version` refused                                   |
| 12  | PR-J overstates which kinds are refused                                | Valid (only location and context after intent)                                                                                                                                                | D7 trap; task 10 maps each field to a writer                                         |
| 13  | PR-K and PR-L misdescribe refusals                                     | Valid; also the previous wipe table deleted immutable shared claim rows                                                                                                                       | D6 and D8: PR-K refuses nothing; no duplicate check; claims and origin bindings kept |
| 14  | PR-L understates `owned-fake-media/1`                                  | Valid                                                                                                                                                                                         | D8 lists each path to remove or justify                                              |
| 15  | Option B's geometry guarantees fail                                    | Moot: Q7 dropped Option B                                                                                                                                                                     | —                                                                                    |
| 16  | PR-O must wait for BI-077's cutover                                    | Valid                                                                                                                                                                                         | Prerequisite added everywhere                                                        |
| 17  | Narrowed writes need the client write level                            | Valid (the route checks the level before parsing)                                                                                                                                             | D9 rule and per-PR table                                                             |
| 18  | The rollout still guarantees reader refusal                            | Valid (`usesLocationDraft` accepts an unwrapped subject)                                                                                                                                      | D6 and rollout state only enforced refusals                                          |
| 19  | 26 test callers of `batches`                                           | Valid (27 `batches={` in the test)                                                                                                                                                            | Trap                                                                                 |
| 20  | BI-028's deferred scenario contradicts target isolation                | Valid                                                                                                                                                                                         | Row rewritten; header delta scoped to the target context                             |
| 21  | The `/7` Start request sends `inventory`                               | Valid (`ProcessingWorkspace` sends it)                                                                                                                                                        | PR-E drops it before PR-G narrows                                                    |
| NB1 | CHECK order                                                            | Valid                                                                                                                                                                                         | Delete rows, then narrow                                                             |
| NB2 | Orphan dependency-order function                                       | Valid                                                                                                                                                                                         | Dropped in PR-B                                                                      |
| NB3 | Rollback-column grants                                                 | Valid                                                                                                                                                                                         | Derivation covers grants; named in task 4                                            |
| NB4 | Wrong sender path                                                      | **Rejected:** `agents/shared-vm/tools/server.ts` does not exist; the sender is `agents/tools/server.ts`, the session tool server built with the coordinator. The design now names it that way | —                                                                                    |
| NB5 | Malformed delivery table and counts                                    | Valid                                                                                                                                                                                         | Tables rewritten; counts corrected                                                   |
| NB6 | Lock claim too broad                                                   | Valid                                                                                                                                                                                         | Round 1 impact note narrowed                                                         |

### Pre-review impact check for round 3

- **Readers of the plan.** `openspec validate`, `overlap.mjs`, `backlog.cjs` and `docs:check` read these files. The removed `capture-media` delta leaves `capture-media` with no pending operation; the new `shared-vm-execution` requirement is held by no other change.
- **Siblings of each rule.** The write-level rule was applied to every PR (D9 table). The meaningful-absence rule covers every field PR-H and PR-I make required, through the derivation. The migration-refusal table covers every PR with a migration (B, D, G, K, L, O).
- **What moved.** The Start producer moved into PR-E. Deployment uniqueness stays in PR-L without a duplicate check. PR-O gained BI-077 PR-D as a prerequisite.
- **Set and clear.** Claims and origin bindings are never cleared. Agent settings are changed only by PR-O's migration.

## Review round 3 (Codex, at `18b9b571`, 2026-12-23T00:20+11:00)

3 blocking and 4 non-blocking findings. All verified against the code and specs; none rejected.

| #  | Finding                                                        | Verdict                                                                                                                                       | Fix                                                                                                                                                                                                                                                                                                                                               |
| -- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 | D9 applies the wrong write-level rule (responses count)        | Valid (BI-028's `live-updates` delta "Writes from an outdated client are refused"; BI-034 design; client validates 2xx at `client-policy.ts`) | D9 rule replaced; derivation compares `openapi.json`; PR-H and PR-M outcomes derived by trial into tasks 8 and 13                                                                                                                                                                                                                                 |
| B2 | "Typed stage outputs" still promises earlier proposal versions | Valid (unaffected list was wrong)                                                                                                             | MODIFIED delta (PR-G). Repeat search for "earlier profile", "earlier input", "existing proposal version", "earlier pipeline", "earlier proposal", `/6` and `native-agent/2` across main specs and active deltas: every hit has a delta or a named holder; one new hit, BI-040's `app-settings` "Host profile API key", added to the deferred list |
| B3 | Deferred re-queue edit would drop the lead re-queue            | Valid (`session-replacement.service.ts` supersedes and creates the next attempt for a lead)                                                   | Resolution removes only the earlier-input condition and rewrites the scenario as a lead restart. Same mistake found in the BI-077 row ("No Inventory session" is `/7` behaviour) and the BI-071 "Estimated count only" row; both corrected, and the rule now heads the deferred table                                                             |
| N1 | D4 overstates the `/2` schema                                  | Valid (the schema admits `/2` without attachments)                                                                                            | D4 states a producer invariant                                                                                                                                                                                                                                                                                                                    |
| N2 | Proposal's effects text contradicts D6 and D8                  | Valid                                                                                                                                         | `owned-fake-media/1` paths, K/L roles, column count and PR-B's conditional wipe corrected                                                                                                                                                                                                                                                         |
| N3 | README and proposal keep superseded decisions                  | Valid                                                                                                                                         | Context-row instruction, synthetic bridge, #506 wording, BI-080 and PR-D prerequisite corrected                                                                                                                                                                                                                                                   |
| N4 | Retired profiles have no stage instructions                    | Valid (`stage-policy.service.ts` `stagePacks`)                                                                                                | State and wipe tables and task 7 corrected                                                                                                                                                                                                                                                                                                        |

### Pre-review impact check for round 4

- **Readers of the plan.** Validate, overlap, backlog and docs:check read the files; the new `processing-agent-sessions` requirement is held by no other change (checked with the holder search).
- **Siblings.** The write-level rule now has one statement (D9) that the derivation, the stop conditions, tasks 7, 8, 13 and 14 and the proposal's Impact all point at; no other place predicts a move. The "remove only the earlier-version condition" rule was applied to every row of "Deferred spec deltas".
- **What moved.** Level outcomes moved from a design table into each PR's derivation; only PR-H and PR-M carry a derived expectation.
- **Set and clear.** No persisted-state row changed meaning; the PR-G profile row lost a wrong clause.

## Review round 4 (Codex, at `dfb5bf38`, 2026-12-23T00:58+11:00)

2 blocking and 1 non-blocking finding, all verified; none rejected. The coordinator added a fourth correction.

| #  | Finding                                                       | Verdict                                                                                     | Fix                                                                                                                                                                                                                                                                                                                                                                       |
| -- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 | D9 omits `ErrorDto`                                           | Valid (BI-034's projection adds it once; the client validates errors in `client-policy.ts`) | D9, the derivation, the stop condition, tasks 7, 8, 13 and 14 and the proposal point at BI-034's projection. PR-H and PR-M outcomes unchanged: round 3's trial showed `ErrorDto` unchanged for both                                                                                                                                                                       |
| B2 | BI-071's "earlier pipelines SHALL keep it" clause left behind | Valid                                                                                       | Row split: remove the clause and the scenario, keep the `/7` outcome rules. Checked every other deferred row's requirement text (holder version where held) for a normative clause left behind: BI-029's "on both VM routes" and "on the host or a direct VM guest" were; row now restates them. The BI-071 `review-records` and `processing-lot-forming` texts have none |
| N1 | PR-O's GET change described in the wrong direction            | Valid (`read-level.ts` withholds fields; PR-O sends them)                                   | D9 now says PR-O adds fields an older tab rejects                                                                                                                                                                                                                                                                                                                         |
| C  | "Writes from an outdated client are refused" cited as main    | Valid (only in `bi-028-push-agent-activity-live/specs/live-updates/spec.md`)                | Design and notes cite BI-028's delta                                                                                                                                                                                                                                                                                                                                      |

### Pre-review impact check for round 5

- **Siblings.** Every mention of the write-level comparison (`grep -n "openapi\|non-GET\|2xx"` over the change) now points at BI-034's projection; no remaining one restates the projection.
- **Readers.** The new BI-071 row split leaves one row per requirement; PR-Z's resolution table follows the rows.

## Review round 5 (Codex, at `df44701a`, 2026-12-23T01:02+11:00)

2 blocking and 2 non-blocking findings, all verified; none rejected.

| #  | Finding                                                                        | Verdict                                                                             | Fix                                                         |
| -- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| B1 | BI-029 edit would drop API-key tool turns' raw text                            | Valid (`rawOutputRoute` keeps text for `api_key`; the trailer's `keepsText` agrees) | Spec trap; the row rule requires restating surviving routes |
| B2 | BI-034 defines manifest revisions by `/6` schemas in normative text; 15 s wait | Valid (`peerWaitMs` 15 s, `toolWorkerPeerWaitMs` 45 s in `coordinator.ts`)          | Spec trap; both BI-034 requirements in the table            |
| N1 | D9 lists methods differently from BI-034                                       | Valid                                                                               | D9 leaves the definition to BI-034                          |
| N2 | Removing scenarios conflicts with D3                                           | Valid                                                                               | The row rule keeps retired headings                         |

### Pre-review impact check for round 6

- **Siblings.** No row prescribes wording now; D3's "Deferred" bullet and task 15.2 point at the one rule. BI-078 mentions searched (`grep -n "BI-078\|noteOutdatedLane\|Q6"`): design "Effect on other changes" and Q6, proposal, task map PR-C row and notes open items corrected; the notes entry of 2026-12-22 stays as history with the revision recorded.

## Review round 6 (Codex, at `0cf3b48a`, 2026-12-23T01:09+11:00)

3 blocking and 2 non-blocking findings, all verified; none rejected.

| #  | Finding                                                                      | Verdict                                                                                                                                                                                | Fix                                                                                                                                                  |
| -- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 | The rule forces MODIFIED on BI-034's wholly `/6` stale-storage requirement   | Valid (`/7` refuses stale publication before storage)                                                                                                                                  | REMOVED outcome; spec trap                                                                                                                           |
| B2 | The rule cannot close rows the holder already fixed; Purpose; launcher count | Valid (BI-077 at `07b18661`: its five launcher requirements and the session, capacity, web-instruction and guest-access deltas name no retired profile; its task 6.3 owns the Purpose) | "Already resolved" and "not a requirement" outcomes; Purpose row names BI-077 task 6.3; launcher row is the one main requirement naming the profiles |
| B3 | Connection-wait requirement has a second holder                              | Valid (BI-032 modifies it and adds the pre-send failure rule; `coordinator.ts` checks `socket.destroyed` before sending)                                                               | Holders derived for every row; BI-032 added; spec trap                                                                                               |
| N1 | PR-D's row conflates credential stores with protocol refusals                | Valid                                                                                                                                                                                  | Moved to "Unaffected hits"; the older-store change stays under "Status reads never change the guest"                                                 |
| N2 | Task 7 omits holders                                                         | Valid                                                                                                                                                                                  | Tasks 2, 4, 6, 7, 11, 12 and 14 point at their PR's rows instead of listing holders                                                                  |

Holder search, 2026-12-23T01:10+11:00: every `### Requirement:` block in `openspec/changes/*/specs` (excluding archive and this change) and on BI-077's plan branch at `07b18661`, matched by capability and exact name. Only the connection-wait row changed (BI-032 added). Also found: BI-077 adds `native-agent/3`, so host routes survive (spec trap).

### Pre-review impact check for round 7

- **Siblings.** Every task's spec obligations now point at the table by PR; D3's "Deferred" bullet points at the rule. The PR-D older-image checks moved to "Unaffected hits", and task 4 points there.
- **What moved.** #1143 merged; proposal and design say so.

## Review round 7 (Codex, at `3cd77942`, 2026-12-23T01:16+11:00)

2 blocking and 1 non-blocking finding, all verified; none rejected.

| #  | Finding                                                                     | Verdict                                                                                                                     | Fix                                                                                            |
| -- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| B1 | BI-034 admits the older relay the plan calls refused                        | Valid (BI-034 "Relays start guests only on demand"; `runner_lane_unbound` in `coordinator.ts`; BI-040 task 12.2 reconciles) | "Unaffected hits" names the conflict, keeps the implemented refusal and names BI-040 task 12.2 |
| B2 | Holder discovery misses BI-077's conditional archive edits (tasks 6.3, 6.4) | Valid                                                                                                                       | Only PR-Z resolves rows, after every holder is archived; holder search includes archive tasks  |
| N1 | One outcome per row cannot hold mixed outcomes                              | Valid                                                                                                                       | Outcomes per requirement                                                                       |

Checks for the new rule: PR-Z's prerequisites name every holder known today; none of them waits for BI-011's PR-Z (searched each holder's plan for BI-011: BI-077 says BI-011 follows it, BI-034, BI-040 and BI-042 mention BI-011 only as owner of removals); the overlap check compares deltas, not code, so the lag does not fail it.

### Pre-review impact check for round 8

- **Siblings.** The spec obligations of tasks 2, 6, 7, 11, 12 and 14 now say code PRs record new hits as rows; tasks 3, 4, 5, 8 and 13 keep their wording and follow the same rule in the design's "Deferred spec deltas". No task resolves a row. D1 and D3 state the lag. Task 12.3 no longer writes the effects deltas.

## Review round 8 (Codex, at `b03867b5`, 2026-12-23T01:22+11:00)

0 blocking and 4 non-blocking findings, all verified; none rejected. Merged `origin/main` with #1146 (BI-077's plan, `a309cd6a`); BI-077's D6, D7, PR-D and tasks 6.3 and 6.4 checked against main and unchanged.

| #  | Finding                                              | Verdict                       | Fix                                                                       |
| -- | ---------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------- |
| N1 | PR-Z's maps omit the archive prerequisites           | Valid                         | Both maps cite task 15's prerequisites                                    |
| N2 | Holder index misstates BI-077's conditional edits    | Valid (BI-077 tasks 6.3, 6.4) | Credential and VM-wait rows and the trap name BI-077's conditional edits  |
| N3 | BI-034's dropped requirement needs an absent outcome | Valid (BI-034 notes)          | "Already resolved" covers an absent requirement; REMOVED needs it in main |
| N4 | Impact record overstates updated tasks               | Valid                         | Narrowed to tasks 2, 6, 7, 11, 12 and 14                                  |

- **2026-12-23T01:25+11:00, adversarial pass.** Tried a holder whose requirement never reaches main (already resolved), BI-077's conditional edits in each sync order (PR-Z waits for its archive), and stale BI-077 citations after its merge (none). Nothing new found.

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

- **2026-12-23, after review round 2, aimed at invariants, prerequisites and spec dispositions.** What was tried:
  - **Invariants.** For each row of the state table, asked which PR sets and clears it and whether any other PR reads it in between. Found that the earlier wipe table deleted `executor_target_claim` rows, which are immutable and shared by every deployment of a target, and fixed it. Checked that PR-B's lock grant cannot let a row change, and that PR-O's key strip leaves other selections and the revision meaning unchanged.
  - **Prerequisites.** Walked each write narrowing back to its producer. PR-G's Start narrowing needed PR-E to change the producer first; PR-O's settings narrowing needed BI-077's cutover. Checked that no PR waits for a change that waits for it: PR-E, PR-F, PR-G and PR-O follow BI-077 PR-D, which does not wait for BI-011.
  - **Spec dispositions.** Re-ran the behaviour search for the synthetic route and the plain route after BI-077's D6, and for the older-image scenarios after PR-D's delta. Checked that the dropped `capture-media` delta leaves its main requirement true: its "Rotated region" scenario names the kept recipe. Checked that the header delta's target scoping and the BI-028 row agree.
  - **The new form.** Checked that each task's first box, plus the design's traps, give PR-H and PR-M enough to start: the outcome, the D2 table and its absence rule, the traps, the RED cases and the starting points for the derivation.

- **Found and fixed:** the claim-row deletion in the wipe table; the NB4 path, corrected to `agents/tools/server.ts`.

- **2026-12-23T00:55+11:00, after review round 3, aimed at invariants, prerequisites and spec dispositions.** What was tried:
  - Whether PR-H could still change a non-GET contract through a path the trial missed: the review fact, subject and selection versions are built in `review/model.ts` and are not contract schemas, and digests stay plain strings in responses. None found.
  - Whether PR-M's level move needs a frontend change: the crop dialog already sends only rotated regions, so only the constant moves; the fake intake and server test helpers use it symbolically.
  - Whether PR-E's Start change could need a level move alone: it changes no schema, so it should not; its derivation still runs the comparison.
  - Every deferred row against the new removal rule; corrected three rows (BI-077, `revalidate-stale-lots-in-session`, BI-071).
  - Prerequisites: unchanged by round 3.

- **Found and fixed:** the two deferred rows beyond B3 that removed live behaviour.

- **2026-12-23T01:00+11:00, after review round 4.** Tried: an error-only contract change slipping past the comparison (now covered by the projection); a deferred row whose scenario is handled but whose requirement text still promises earlier behaviour (found BI-029's route clauses, fixed); a citation to a spec that has not synced (only BI-028's requirement; `live-updates` "Protocol mismatch" is in main). Prerequisites and invariants unchanged.

- **2026-12-23T01:07+11:00, after review round 5.** Tried: a deferred row whose holder syncs after its owning PR (PR-Z applies the rule); a holder delta hit outside the named requirement (whole-delta search adds a row); a trap stated without code evidence (each now cites its file); BI-078 overlap with PR-C and PR-F (none after its narrowing). Invariants and other prerequisites unchanged.

- **2026-12-23T01:14+11:00, after review round 6, every row walked through the four outcomes on today's text** (main plus the holders' current deltas; the outcome is final only when the holders sync):
  - Already resolved once BI-077 syncs: "Session tool boundary", "Waiting does not hold capacity", "Instructions describe the VM web tools", "Scoped guest execution and tool access", "Host sessions keep no built-in tools", "Processing switches select the profile". BI-072's "Resume idle sessions" already states no drain fence exists.
  - Not a requirement: the `processing-coordination` Purpose (BI-077 task 6.3).
  - REMOVED: BI-034's "A `/6` proposal with a superseded source is stored stale".
  - MODIFIED: "Examine stage and parallel successors" (BI-077 keeps a `/6` paragraph), "Processing job and attempt identity", "Selective rework" (if its `/6` scenario survives), "Agent values fill records" ("Retained earlier proposal"), "Doubtful values block approval", "Agent-attributed lot writes", "Provider default sealed at queue time", "Credential changes held" (unless BI-077's rename suffices: then already resolved), both BI-029 raw-output requirements, "Outcome reports", the connection wait, BI-034's manifest revision requirement, "API keys kept in the guest", the effects rows, "Every surface renders the session's continuation", "Model list read again by hand", BI-028's lane scenario.
  - No row fits none of the four. Found nothing new beyond round 6's findings.

- **2026-12-23T01:21+11:00, after review round 7.** Tried: a holder that syncs but has a pending conditional archive edit (PR-Z waits for archive); a holder that never archives (row stays open and blocks PR-Z, except BI-043); a cycle with a holder waiting for BI-011 (none found); a grouped row with mixed outcomes (per requirement); a code PR finding a new hit (recorded as a row, not resolved). Nothing new found.

## PR-H derivation (task 8.1)

Prerequisites: none. Base: `45cd9fda`. Found by the trial removal and `pnpm typecheck:intake`, a search for each version string, field and type, and the presence search on each field D2 makes required.

| Hit                                                                                                                                                                                                                                                                  | Disposition                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `review/model.ts` lot, Part, subject and selection producers                                                                                                                                                                                                         | One version each; absent parts written                                                                                         |
| `ManualMaterial.locations` and `companies`, with readers in `selection`, `prepare-selection`, `effects-plan` and `media-material`                                                                                                                                    | Required arrays; every reader tests length or iterates, so empty means the same as absent did                                  |
| `usesLocationDraft` (`review/runs.service.ts`), presence reader of `locationDraft`                                                                                                                                                                                   | Key stays optional. The branch for unwrapped facts goes: a review without `facts` is refused as `retained_preparation_corrupt` |
| Readers of review bytes by equality or digest (`authority`, `review-state`, `impact`, `runs`, `manual`, `approve-preparation`)                                                                                                                                       | Keep: they compare whole documents of the one version                                                                          |
| Dismissal readers (`operator-review.service`, `projection.service`, `currentDisposition`)                                                                                                                                                                            | Keep: they already use the fact digest, not the review digest                                                                  |
| `contracts/src/media.ts` manifest union                                                                                                                                                                                                                              | One schema; `context` required                                                                                                 |
| `media/inputs.service.ts`, `media/input-manifest.ts`                                                                                                                                                                                                                 | Always `/3` with context                                                                                                       |
| Context readers (`processing/model.ts`, `session-input.ts`, `brief.service.ts`, `brief-read.service.ts`, `synthetic-lead.ts`)                                                                                                                                        | `context` is no longer optional; none told an absent context from an empty one                                                 |
| `sessionCaptureFields` version test                                                                                                                                                                                                                                  | Removed (D4); the Part-attachment refusal stays. An earlier manifest now fails decoding with `invalid_media_input_manifest`    |
| Other readers of whole documents: preparation publication and currency (`prepare-selection.service.ts`, `manual.service.ts`), locked media command replay (`locked-inputs.service.ts`), retained preparation media (`media-preparation.service.ts`), `provenance.ts` | Keep: they compare or decode the one version                                                                                   |
| Frontend, tooling, e2e, grants                                                                                                                                                                                                                                       | No hit                                                                                                                         |
| `manual_review.dependency_bytes` CHECK (240 KiB)                                                                                                                                                                                                                     | Raised to 256 KiB by migration `0082` (review rounds 1 to 3)                                                                   |

- **Tests.** Pinning, rewritten: `review/model.vectors.test.ts` (digests computed from hand-built documents by a separate Python script, not by this code), `model.operator-review.test.ts`, `processing-model.test.ts`, and one case in each of `stage-preparation.functional` and `media-removal-processing.integration`. Fixtures moved to `/3`: six files. None was dedicated to a retired version.
- **Specs.** `approval-preparation` holds: a review is current only while its facts are byte-identical, and a dismissal still binds to the fact digest. No delta, and no new hit in another change's delta.
- **Write level.** `contracts/generated/` is unchanged by regeneration, so `CLIENT_LEVEL` does not move.
- **Migration, not planned in D6.** The parts always written add about 150 bytes to a lot's facts, which already repeat most of a snapshot of up to 240 KiB and add images, fills and dismissals. A nearly full batch could therefore fail the row's CHECK. `0082` raises that limit to 256 KiB, the JSON reader's own limit (`MAX_REVIEW_BYTES`). It refuses no row.
- **Fills are held by digest, not planned in D2.** `stageInputs` holds `fillsSha256` in place of the fill values. A lot keeps the fills confirmed for every Part it was matched to, so their number has no limit. Nothing reads them back from a review, and `capture_fill_confirmation` is append-only, so the values stay on record.
- **Wipe.** Batches: nothing refuses an older document at startup; an older review reads as changed after review, and an older media manifest fails to decode.
- **Adversarial pass before review.** Tried: a dismissal on a Part and its lot (the lot dismissal still holds, the lot review goes stale); a lot with a draft location against one without at apply; group notes with no photo versions (still no media digest); a declined Part attachment; an empty brief context when the scope is unreadable. Found the unwrapped branch in `usesLocationDraft`, removed.

## PR-H review round 1 (Codex, at `40f9fabc`)

3 blocking and 1 non-blocking, all verified against the code; none rejected.

| #  | Finding                                                           | Verdict                                      | Fix                                                                                |
| -- | ----------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------- |
| B1 | A nearly full batch's lot facts can exceed the review row's limit | Valid; the margin was already thin on `main` | Migration `0082` and a boundary test on the real table (sizing settled in round 3) |
| B2 | Capture README still says legacy fact bytes are unchanged         | Valid                                        | States the null source                                                             |
| B3 | Task 8.4 ticked before review and CI                              | Valid                                        | Unticked until both are done                                                       |
| N1 | Derivation omits several whole-document readers                   | Valid                                        | Row added                                                                          |

Outside scope, pre-existing: a selected Part attachment stalls lot claims (#1156); this file's task count (corrected).

- **Pre-review check of the round 1 fixes (at `1ab734bf`).** Tried a document exactly at the limit and one byte over, the test with and without the migration, and the JSON reader's inclusive bound. It checked the chosen limit, not whether the limit was enough, which round 2 found.

## PR-H review round 2 (Codex, at `1ab734bf`)

1 blocking and 1 non-blocking, both valid.

| #  | Finding                                                                          | Verdict                                                                           | Fix                                                                                      |
| -- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| B1 | 24 confirmed fills on a full batch still exceed 256 KiB, in the row and at apply | Valid; same class as round 1 B1, because the limit was picked rather than derived | Raised to 512 KiB for the row and the reader, with a capacity test (replaced in round 3) |
| N1 | Notes omit the pre-review check of the round 1 fixes                             | Valid                                                                             | Recorded above                                                                           |

- **Pre-review check of the round 2 fixes.** Siblings, every other document that grew: a selection without record drafts gains 42 bytes and one with them gains none; a media manifest without context gains 43 bytes and one with it gains none, and an oversized manifest is refused as `media_input_capacity`. Readers of review rows: only `usesLocationDraft` parses them; the rest compare bytes.

## PR-H review round 3 (Codex, at `a169715d`)

3 blocking and 1 non-blocking, all valid. Third round running with a review over its limit, so the design changed instead of the number.

| #  | Finding                                                        | Verdict                          | Fix                                                                                 |
| -- | -------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------- |
| B1 | Fills confirmed for several Parts in turn still exceed 512 KiB | Valid: their number has no limit | Fills held by digest; limit back to 256 KiB                                         |
| B2 | Notes give fixed size increases that only some documents have  | Valid                            | Corrected in the round 2 check above                                                |
| B3 | No test covers the raised limit in the production reader       | Valid                            | No longer applies: the reader keeps its default limit, which the capacity test uses |
| N1 | Capacity fixture uses counts the system cannot reach           | Valid                            | 10 predecessors, 9 images, 100 fills a Part, and the longest dismissal reason       |

- **Rule for the class.** Anything a review takes from outside the snapshot has a small fixed bound. Today that is up to 9 images, one fills digest, up to 10 predecessor IDs and one dismissal reason per warning. Together they come to under 9 KiB of the 16 KiB between the snapshot's limit and the review's. The capacity test's stress fixture measures 253,392 bytes; a chosen location, which a review holds twice, adds about 150.
- **Pre-review check of the round 3 fixes.** Readers: a search for `dependency_bytes`, `dependencyBytes`, `fills` and `stageInputs` found only byte or digest comparisons, `usesLocationDraft`, and one test that reads `images`. Holding the fills in full fails the capacity test; dropping them fails the test that each fill change alters the review.

## PR-H review round 4 (Codex, at `817419bd`)

1 blocking and 1 non-blocking, both valid. The round confirmed the digest design: outside parts are bounded, no reader needs the values, and fills are sorted before hashing.

| #  | Finding                                                                         | Verdict | Fix                                                                |
| -- | ------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------ |
| B1 | 253,392 bytes is not the largest lot review: a chosen location makes it 253,544 | Valid   | Called the stress fixture's size, with the bound stated separately |
| N1 | The capacity fixture combines states no real lot has together                   | Valid   | Labelled as a stress case                                          |

- **Pre-review check of the round 4 fixes.** Wording, a test name and a comment only. Searched the change's notes, the test and the migration for other claims of a largest size; none remain.

## PR-H coverage fix, after review round 5

- **The written-lines rule failed in CI.** Unit tests ran 10 of the 31 written lines (the rule is 80%), because this PR's services are mostly reached by database tests. The local checks before review did not include the rule, which needs `pnpm coverage`.
- **What was added.** Unit tests for the group and evidence notes in the brief and in a lead's input, the location source fact, planned records and their logo, and the check for a new-location draft. That check moved from `runs.service.ts` to `model.ts`, beside the fact it reads; its behaviour is unchanged. Two files left the gap list.
- **Pre-review check.** `runs.service.ts` is the check's only caller. Each new test was shown failing against a deliberate break in the code it covers. The lines still not run need a database.

## PR-H review round 6 (Codex, at `59e2b8d1`)

8 blocking and 1 non-blocking, all valid. The moved check was found unchanged.

| #     | Finding                                                                                                                            | Fix                                                                                                                                                                                                                          |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1–B4 | The notes fixtures had notes on absent evidence, no matching instruction, a note by another actor, and versions no edit could give | One fixture, `tests/support/noted-media.ts`, starts from the contracts' checked builders and is scoped by `scopeMediaInputs`; the brief's scope comes from `briefScope`. The draft and group location versions are reachable |
| B5–B7 | The plan fixture had invalid IDs, drafts no lot used, media off, and drafts on a deployment that refuses them                      | The drafts are chosen in the batch's settings and materialised, and each plan is read back with `decodeEffectsPlan`. The `/1` case has no drafts                                                                             |
| B8    | The design said the draft check chooses each lot's location at apply                                                               | It decides only whether a read receipt is needed. The same claim in two code comments is corrected                                                                                                                           |
| N1    | The corruption test ignored the status                                                                                             | It asserts the code and 409                                                                                                                                                                                                  |

- **Shared cause.** B1 to B7 are one class: hand-built states no writer produces. The rule applied to every fixture this PR's tests add is to build it from a checked builder or the real producer, and to pass the result through its real reader.

## PR-H review round 7 (Codex, at `cb4bad40`)

4 blocking and 1 non-blocking, all valid and all in fixtures or tests.

| #  | Finding                                                                    | Fix                                                                                    |
| -- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| B1 | The notes fixture used one counter for Capture, media and the event stream | `nextCapture` steps the Capture revision and cursor; media revisions are counted apart |
| B2 | A chosen supplier draft lacked the batch context its save writes           | Derived with `legacyContextFromIntent`                                                 |
| B3 | Two review snapshots lacked the batch's creation note                      | Added in the tests; the frozen vector is unchanged                                     |
| B4 | A lot's group had no evidence behind it                                    | One media snapshot gives the digest, linked subject and groups                         |
| N1 | The processing tests no longer checked a lot note's subject                | The fixture has a noted lot, and both tests check its subject                          |

- **Not converging, and the change made.** Rounds 6 and 7 found one class: fixture values that disagree with each other. The Capture revision and cursor, the media inputs, the supplier context, and each lot's digest and groups are now computed by the checked step builder or the shipped function. The media revision and photo note versions are still typed in, with the edits behind them listed on the fixture.
- **Pre-review check.** The support file has three users, the changed tests; all read it only through its exports. Ten deliberate breaks each failed one test. The fixture's lot has no Match row, because it has no Part, identifiers or earlier search. An operator's lot can have one without any agent work: confirming its identifiers opens a search.

## PR-H review round 8 (Codex, at `3470e711`)

1 blocking and 5 non-blocking, all valid. Four were fixed in `d6ce2963`; the decoder build and the pre-review record were only partly fixed there and are finished after round 9. The blocking point was this file claiming that every dependent fixture value was computed. The others: a lot without its formation time, a decoder build name the worker never writes, lot A's digest passed with lot B, the batch note's text no longer checked, and round 7's missing pre-review check.

- **Pre-review check of these fixes.** Blanking batch notes in a lead's input, which passed before, now fails its test.

## PR-H review rounds 9 and 10 (Codex, at `d6ce2963` and `c1efc9a4`)

Round 9 had 2 blocking and 2 non-blocking findings; round 10 had 1 blocking. All are valid, and none is in the code or in what a test proves.

| #     | Finding                                                                         | Fix                                                                 |
| ----- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 9-B1  | These notes said a lot without agent work never has a Match row                 | Narrowed to the fixture's lot, here and in the brief test's comment |
| 9-B2  | The round 8 record said every finding was fixed                                 | It says which two were not                                          |
| 9-N1  | The decoder build still differed from the worker's                              | It uses the worker's constants (`c1efc9a4`)                         |
| 9-N2  | The pre-review records omitted the sibling search                               | Below                                                               |
| 10-B1 | `c1efc9a4` recorded round 9 from an interim answer, as one non-blocking finding | This record replaces it                                             |

- **Sibling search for the fixture fixes.** `grep -rl noted-media` over `src` and `tests` gives three files. `brief.service.test.ts` and `session-input.lead-manifest.test.ts` use `notedMedia()`, so the separate counters, the lot, its formation time and the batch note's text apply to both. `model.operator-review.test.ts` uses only `decodedPhoto()`, so only the decoder build applies to it. The creation note applies to that file and to `effects-plan.service.test.ts`, and the supplier context only to the latter.

## PR-H merged with `main` (#1161)

\#1161 took migration `0081` first, so the review limit's migration is now `0082`. Its statements are unchanged. The merge had no text conflict.

- **Pre-review check.** The two migrations alter CHECKs on different tables. Three files changed on both sides: `effects-plan.service.ts`, `runs.service.ts` and `gaps.txt`; each keeps both changes. #1161's new plan builder and unit fakes build effects plans directly, without Review material, so the fields this PR makes mandatory don't reach them.

## PR-M derivation (task 13.1)

Searched `documentary-crop`, `LegacyMediaRecipe`, `MediaRecipe`, `MediaDerivedRecipe`, `requireMediaRecipeBounds`, `assertMediaRecipe` and `quarter_turns` in every package, `docs` and the main specs.

| Site                                                                                                                                    | Outcome                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `contracts/src/media.ts`                                                                                                                | `LegacyMediaRecipe` removed. `MediaRecipe` is the rotated region; `MediaDerivedRecipe` adds the lit crop |
| Schemas that hold a recipe: `MediaVersion`, `MediaSnapshot`, `MediaReceipt`, `MediaEdit`, `MediaInputVersion`, the decoder input header | Narrow with it                                                                                           |
| `requireMediaRecipeBounds` (edit service, crop dialog model)                                                                            | Rotated check only                                                                                       |
| `media-decoder/src/decode.ts`                                                                                                           | Extract-and-turn path removed. `decodeRotatedRegion` checks the bounds itself, so the second check goes  |
| Decoder protocol (`checkedInput`, header)                                                                                               | Refuses the old version through the narrowed schema                                                      |
| `projection.ts`, `worker.service.ts`                                                                                                    | Keep: they validate retained recipes against the schema                                                  |
| Frontend                                                                                                                                | Keep: it only makes rotated regions                                                                      |
| `quarter_turns` on views and lit crops                                                                                                  | Keep: `bench-intake-view/1` and `/2` own it                                                              |
| `contracts/src/evidence-observations.ts` comment, `intake-server/media.md`                                                              | Reworded: both described the old recipe                                                                  |

- **Write level moves, 3 to 4.** Resolving every reference in `openapi.json` before and after gives three changed operations: `POST …/media/commands` (request and 200), `POST …/media/originals` (200) and `GET …/media` (200). `ErrorDto` is unchanged. This matches D9. BI-034's ledger has not landed, so there is no entry to add.
- **Wipe.** Batches: a derived version holding the old recipe makes its batch's media read fail, and so does a derivation of a photo that has not been removed.
- **RED.** The old recipe was accepted by both unions, the edit, the decoder header and `checkedInput`.
- **Core flow: `capture-media-pipeline`.** `media.functional.test.ts` makes a crop through the edit, the worker and the real decoder, and checks its pixels. It is now registered for the flow, beside the journey, busy-decoder and renditions tests.
- **Moved tests.** Six crops became rotated regions with the same window, size and content; a clockwise quarter turn is `270000`. The decoder test's source is now four colours, so it checks orientation. Setting `90000` fails it.
- **Pre-review pass.** Tried the old recipe at each boundary, a region outside its source, a recipe for other bytes, and a wrong turn. Checked that every reader of the level uses the constant, and that the removed bounds check in `decode` still runs in `decodeRotatedRegion`. Nothing further found.

## PR-M review round 1 (Codex, at `20aa03ea`)

2 blocking and 1 non-blocking, all valid. No finding in the code.

| #  | Finding                                                                  | Verdict                                                                        | Fix                                 |
| -- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ----------------------------------- |
| B1 | `intake-server/media.md` still says the quarter-turn recipe is supported | Valid: the search used the recipe's names, and the guide describes it in words | Reworded                            |
| B2 | The wipe note ignores that a removed photo's derivations are not read    | Valid                                                                          | Qualified                           |
| N1 | The derivation names no evidence for its core flow                       | Valid                                                                          | Named, and the crop test registered |

- **Pre-review check of the round 1 fixes.** Searched every guide and main spec for "quarter turn", "original recipe", "legacy recipe" and "crop recipe". The other hits describe views, lit crops, parity fixtures, or behaviour a rotated region still gives.

## PR-M review round 2 (Codex, at `ec4d22b7`)

1 blocking, valid. Round 1's findings are resolved.

| #  | Finding                                                                                                             | Verdict                                                                                             | Fix                                                     |
| -- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| B1 | `capture-media` "Media full-resolution crop source" still says an odd quarter turn swaps a documentary crop's sides | Valid: round 1's check saw this line and wrongly passed it. A rotated region states its output size | Delta added, with the proposal, design and task entries |

- **Pre-review check of the round 2 fixes.** Compared the delta with the main requirement: only that clause differs. No other active change modifies the requirement. Its other scenario and "Crop then rotate" hold for rotated regions and lit crops. The impact report for `ec4d22b7` was run after that commit rather than before it; it named the flow register's readers, and their tests pass.

## PR-M merged with `main` (#1161 and PR-H)

One text conflict, in this file: both PRs' records are kept, PR-H's first. The rest merged without edits.

## PR-C derivation (task 3.1)

Searched `legacy`, `evidenceFormat`, `evidence-format`, `expectedDigest`, `bench-lane` and `outdatedOfferRoute` in every package, the deployment tooling, the guides, the main specs and the active deltas.

| Site                                                                                                             | Outcome                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `TurnEvidenceReleases.prepare`, `stageEvidence`                                                                  | Accept only `current`, now one constant that the tool server also sends                                            |
| `expectedDigest` (`stage-evidence.ts`)                                                                           | Removed. It chose between the delivered digest, the source digest and none; only the delivered digest is left      |
| `LEGACY_OFFER` (`lane-offers.ts`)                                                                                | Replaced by `isEarlierVersion`, the rule PR-A wrote for the guest services. An earlier offer still names its route |
| `coordinator.ts`, `mcp-proxy.ts`                                                                                 | Keep: they pass the label on and log the outdated route                                                            |
| Session tool server                                                                                              | Keep: it labels every reply `current`, and both fetch results state `delivered`                                    |
| `relay.mjs`, `bench-lane/1` in the lanes and credential command tests                                            | Keep: the relay writes `/2`, and the tests are refusal controls                                                    |
| `legacy` in `decoder-dispatch.sh`, `runner.Dockerfile`, `keeper/install.sh`, the frontend's keys and server mode | Not this family                                                                                                    |

- **No persisted state or migration, and no contract change.** No wipe. `contracts/src/sessions.ts` only names a schema it already had inline, so `contracts/generated/` is untouched.
- **Tests.** Dedicated and removed: "a guest updated before its host still stages an older host's deliveries". Mixed, moved to `current` with a delivered digest: repeated large files and failed writes. Rewritten: the paired bridge test, in two turns, because the coordinator ends the turn on a refused label. New: `stage-evidence.test.ts` and `lane-offers.test.ts`, which take two entries off `gaps.txt`; the offer case moved from `shared-vm-startup.test.ts`.
- **RED.** On the old code a `legacy` reply crossed the paired bridge, was staged and earned a citation grant.
- **Specs.** The three deltas match the code. Main specs still allow `legacy` until PR-Z syncs them.
- **Core flows: `agent-turn`, `agent-web-tools`.** For lanes, `agent-turn`'s registered `concurrent-relay-turns.functional.test.ts` runs a real relay and coordinator. For evidence, `agent-web-tools`' registered `stage-profile-vm.functional.test.ts` already fetches a photo through the real tool server, coordinator and guest, and refuses one whose staging fails. The refused label is proved in `shared-vm-policy.functional.test.ts`.
- **Pre-review pass.** Tried `legacy`, unknown, empty and missing labels at both ends; a current reply with no digest, page sizes only, another image's digest or another type; and earlier, current, later, zero and padded lane versions, and an unknown provider. Reintroduced each of six defects, and a unit test failed for each. Nothing further found.

### PR-C review findings that changed the work

Counts and outcomes per round are on the PR.

- **Requests the guest couldn't read (rounds 1 to 3).** The proxy passed on the provider's raw text, so a batch or a byte order mark was unreadable to `evidenceRequest` but not to the tool server, and its image skipped every check. The proxy now forwards only the message `singleMessage` parsed with `strictJson`. This predates the change.
- **Rendition metadata (round 1).** Staging now checks `delivered` against its contract schema, as the delta asks.
- **Scale of zero (rounds 6 and 7).** That check would have refused a source so long that its scale rounded to zero; `deliveredScale` gives such a source its exact ratio.
- **Records (rounds 3 to 6).** What asks for each outdated-lane refusal is stated once, in design D5.
- **Filed, all older than this change:** #1202, #1203 and #1207.
- **Not verified:** what the pinned Claude Code and Codex clients send on the wire.

### PR-C impact checks

- **Request path.** `startMcpProxy` has one production caller, `native-turn.ts`. `singleMessage` has one caller, the proxy. API-key turns still run `safeToolRequest` on the original text first.
- **Delivered image.** `isSessionDeliveredImage` has one production reader, `stageEvidence`. `deliveredScale` has one caller, `boundedImage`, whose scale is read by `fetchEvidenceImage` and one image tool reply. Both accept an unrounded ratio.
- **Unread shapes.** Nine malformed evidence calls were sent to the installed MCP server; none that `evidenceRequest` skips returned an image.
- **Fixtures.** The shared VM tests were searched for made-up evidence identifiers and missing `delivered`.

## PR-B derivation (task 2.1)

Searched every package, the tooling, the guides, the main specs and the active deltas for the tables, `attempt_id` on the lane, `lane_occupied`, `occupies_lane`, the retired profile and stage names, and the `batches` prop.

| Site                                                                                                                | Outcome                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processing_dependency`, its order function, `research_receipt`, the three drain tables                             | Dropped with their grants and ownership entries. Nothing wrote them. Dispatch read the first one for predecessors that never existed                             |
| `processing_lane.attempt_id`                                                                                        | Dropped. The row stays as the lock, now immutable, with `UPDATE(actor_id)` granted. Only the API role locks it, so the runner and agent writer lose their grants |
| `lane_occupied` on the header and activity reads                                                                    | Removed                                                                                                                                                          |
| `occupies_lane` on **jobs** in both reads                                                                           | Removed too, which the plan did not name. It came only from the dead column, so it was always false. Sessions keep theirs, from `agent_slot`                     |
| Six retired profile rows and the stages `reading` and `identifying`                                                 | Deleted, and refused by the two narrowed CHECKs. The Match state `identifying` is another field and stays                                                        |
| `AgentSessions`' `batches` prop                                                                                     | Removed. Fixtures carry the display names the server sends                                                                                                       |
| Refusals of earlier profiles, protocols and answers in `config.test.ts`, the brief, session and live contract tests | Keep: the specs require them                                                                                                                                     |
| Tests that only exercised retired versions                                                                          | Removed: the earlier proposal and answer versions, and the stored `/2` and `/3` profile rows                                                                     |

- **Frontend.** With the job flag gone, the phone chip's "Slot held", the panel's "slot held" and the note about a lane with no listed session had no reachable cause, so they went. That fixes #590. A cancelled session that holds a slot still counts as working, from its session row.
- **Wipe scope.** Batches go only if an attempt is bound to a retired profile or a job is at a removed stage; the migration refuses otherwise. The six profile rows and any drain-fence row go with the migration.
- **Open tabs.** An older tab refuses these two reads until it reloads (D9). Nothing it writes changes, so the client write level stays.
- **Wipe script.** Before `0088` the lane links to attempts, so the wipe empties it with them; afterwards nothing links it, so the wipe leaves it. The drain fence leaves the kept list.
- **RED.** On the old code the contract refusals and all four migration cases failed. The lock test's three commands waited for the lane on the old code too; only its immutability case failed.
- **Core flows: `processing-start`, `workflow-status`.** `routes.start.integration.test.ts` and `ProcessingShell.feature.test.tsx`, whose fixture now shows the slot on the session row.
- **Pre-review pass.** Tried the migration on a database with a fence, a lane row and a current attempt; an attempt on a retired profile; a job at `reading`; then, once applied, a new job at each removed stage, a changed lane row and a deleted current profile. Tried another actor's lane, and each of Start, Cancel and Start fresh against a held one. Checked that every `lockLane` caller runs as the API role and that `pnpm dev` on a kept database migrates, then refreshes its grants. Nothing further found.

### PR-B review findings that changed the work

Counts and outcomes per round are on the PR.

- **Wipe before `0088` (round 1).** The lane was first added to the kept tables, which blocked the very wipe `0088` can ask for. A test now plans at both schemas.
- **Dispatch limit (round 1).** Each lot of a group returned its shared command, so a pass could send fewer than ten. The delta already promised the ten oldest. Older than this change.
- **"+N more" (rounds 1 to 6).** It left out a slot held by another batch, then one held behind the batch's own import, and hid the badge when the headline had no bars. These were one class, so one rule replaces the cases: every open entry, less those the headline and bars show. Working out the headline's and the bars' entries apart dropped a second working batch and counted a named import twice, so one function now finds both. Away from a batch some headlines did not say what they were about; now each one does. A batch the read counts also counts when those counts have work; counting its rows instead made every paused batch look busy. Seeded tests cover the open batch and away from one. The first fault is older than this change.
- **Truncated work list (round 1).** The delta repeated a main spec rule from before the header counted steps. It now separates counted and uncounted batches, in both requirements that say it; the code is unchanged.
- **Fixtures (round 2).** The first test for a slot the headline names drew no badge, so it passed with the fault restored. It now shows other work beside it. The shell fixture was a state the server can't produce; it is now a cancelled lead whose session still runs.
- **Upgrade steps (round 2).** They now name the agent writer role too.
- **Rows with no session (round 2).** The Agents row test for one is gone, since the read joins the session. The contract and screen still allow for it: [#1296](https://github.com/MitchReyno/InvenTree-Importer/issues/1296).
- **Before round 2.** Searched every reader of `processing_lane`, `lockLane` callers, `otherOpenJobs` callers and lot-group attempts. Tried a slot held by another batch with no job, with a job, and as the headline itself, which counted twice until fixed; a grouped attempt against the limit; both schemas for the wipe; and a retained runner role, which now loses its lane grants.
- **Before round 3.** Put the slot double count back to see its test fail; read the row order in `session-list.repository.ts` against the guide; checked that each rewritten fixture is a state its cited read can return. Only tests, documents and one comment changed.
- **Before round 4.** Listed what the chip can lead with (own bars, own import, another batch's job, a session alone, a held slot, nothing) against each kind of open entry. Dropped held slots, then the badge's own condition, and saw the tests fail each time.
- **Before round 5.** The seeded test failed on round 4's code. Paired each headline (own Processing, an import, a held slot) with bars from the batch, an import and another batch, in both session orders. Checked the lock comment against every caller of `lockProcessingAttempt`.
- **Before round 6.** Listed every headline `workSummary` returns: each names Processing, an import run, a held slot or no work. Ran the seeded test counted and uncounted, away from the batch and with only a cancelled session left. The new cases fail on round 5's code.
- **Earlier-attempt limit (round 6).** The contract still allowed for a lane row beside the eight slots, so its limit drops by one, to 28.
- **Before round 7.** Compared the count with `main` for every kind of batch the header can count: paused with nothing started, paused with queued lots, searching, all done, and past the cap. The seeded test now adds such batches, and fails on round 6's code.
- **Merged with `main` (#1292).** It took `0087`, so this migration is now `0088`. The two touch different tables. The BI-033 plan lists grants this change removes, so it now says to derive them again.
- **Seeded fixtures (round 7).** Its Match batches no longer have Inventory jobs, and the other batches it counts are all paused, as the server would send them.
- **Before round 8.** Ran the seeded test on 60,000 seeds. One showed that a researched lot sent back to Match was not counted, as `main` counts it; now it is.
- **Lot waiting for a choice (round 8).** A paused batch whose lot was answered "Something else" now counts too. The seeded neighbours are built from lots, so their counts are ones the server sends.

## PR-E derivation (task 5.1)

Searched `frontend`, `e2e` and the guides for `inventory` as a step or stage, `pipeline`, `match_batches`, the `/5` to `/7` names and "brief", then removed the union members and followed the type errors.

| Site                                                                                                             | Outcome                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ProcessingInventory.tsx`, its session drawer, the two banners that pointed between Inventory and Match          | Removed                                                                                                                                          |
| `inventory` in the step, stage and view unions, the header rows, the lot table, the step tabs and the inbox line | Removed. Match is always the fifth tab                                                                                                           |
| The Start request's `inventory`                                                                                  | Removed. The fingerprint and retry key are unchanged                                                                                             |
| Locations' ask box                                                                                               | Removed with its `pipeline` prop. The other records keep theirs                                                                                  |
| `pipeline` gates on field questions and Examine's records                                                        | Removed: every configuration seals `/7`, a setup without a runner included. The reads now start with the page instead of after Processing's read |
| `pipeline` in the stored Processing snapshot                                                                     | Removed. Nothing read it                                                                                                                         |
| Catalogue rows in `ProposalDetails.tsx`                                                                          | Removed. Only `/5` and `/6` proposals have a `catalogue`                                                                                         |
| Web pages in `ProcessingSources.tsx`                                                                             | Keep: Research proposals cite them too                                                                                                           |
| Examine's and the job card's "Candidate" lines                                                                   | Keep: they show a `/7` identity that names nothing                                                                                               |
| Inventory in Settings' model picker                                                                              | Keep until PR-O                                                                                                                                  |
| Import runs' `inventory` segment                                                                                 | Keep: another meaning                                                                                                                            |
| `activity-words.ts`, and `steps.inventory` in fixtures                                                           | Keep until PR-G: the contract still requires them                                                                                                |

- **Tests.** The session drawer and stepped question tests used Inventory only as a step with a session, so they now run on Research. Tests of the earlier pipeline are gone.
- **RED.** The Start stages, the batch header's step tabs and the old `/processing/inventory` link failed first.
- **[#790](https://github.com/MitchReyno/InvenTree-Importer/issues/790).** The routes journey left Match out because only a `/7` batch showed it. Every batch shows it now, so the journey opens it against the real server.
- **Left for PR-G.** Listed under its traps in `tasks.md`.
- **Core flows: `processing-start`, `workflow-status`.** `ProcessingWorkspace.commands.test.tsx` and `ActivityPopover.test.tsx`.
- **Archived BI-022 notes.** A formatter renumbered the findings of its rounds 6 and 10, so later references named the wrong ones. They are bullets now, with their original numbers.
- **Before round 1.** Traced old Inventory step, question and session links through the route parser: each opens on Overview, where a missing question says so. Checked the header with no counts, no jobs and only a session. Checked the tabs before the attention read arrives: they show Match at once, where they used to show Inventory first. Read each caller of the removed gates for a client with no field-question or record read, and for a failed Processing read. Searched for frontend readers of `pipeline` and `match_batches`: none are left. Ran the browser journeys. Nothing further found.
- **Round 1.** Removed three leftovers: `CompareTable`, which only the Inventory step used; the Processing read that opening a location made for its ask box; and a popover test of an earlier-pipeline batch.
- **Before round 2.** `needsAskSessions` has one caller, Records; a location has no fields, so nothing on its page used the read. Conflicting parameters and proposed fields still ask for it. Searched the frontend for other uses, comments and test names of the earlier pipeline: the rest are the fixtures left for PR-G. Review’s field question gate had no test, so one now covers its questions filter; it and the location test fail with the old code back.

## PR-F derivation (task 6.1)

Searched the server, the relay, the keeper, the launcher and the guides for `plain`, `builtinTools`, `toolWorker`, `isolated`, `guestTools`, `INTAKE_VM_BUILTIN_TOOLS`, `INTAKE_VM_TOOL_WORKER` and `bench-turn-<run>`, then followed the type errors.

| Site                                                                                     | Outcome                                                                           |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `plain` lane offers, current and earlier                                                 | Refused: the coordinator closes the connection                                    |
| A guest that greets without `builtinTools`                                               | Refused with `runner_lane_mismatch` and sent no command                           |
| `shared-vm-agent/1` in the coordinator, the guest and the session worker's drivers       | Refused. The profile entry, its database row and the contract stay until PR-G     |
| The 15 s connection wait, and `agent_login_required` for a route with no connection      | Removed. Every turn waits 45 s, then fails with `agent_vm_unavailable`            |
| The supervisor's own provider run and provider proxy                                     | Removed. `nativeTurn` stays: the tool worker runs it                              |
| `guestTools` on the native host and in the Codex policy                                  | Removed: a guest always has tools. `guest` alone says where the CLI runs          |
| The preview refusal for `shared-vm-agent/1`                                              | Removed with the lane that could not carry a preview                              |
| `INTAKE_VM_BUILTIN_TOOLS`, `INTAKE_VM_TOOL_WORKER`                                       | Removed. A relay that still gets the first ignores it                             |
| The keeper's plain launch, its container and its key policy                              | Removed. `bench-turn launch` keeps its arguments and refuses any kind but `tools` |
| `bench-turn-<run>` in the keeper's sweep, the installer, the launcher and the smoke runs | Removed. The launcher never started one                                           |
| `:tools` in route keys and offers                                                        | Keep: it is the wire format, and BI-034 plans the next one                        |
| `VM_PROFILES` in `worker-profiles.ts`                                                    | Keep `/1` until PR-G, so a host worker never claims a retained attempt            |

- **RED.** The refused plain offer, a guest without `builtinTools`, a `/1` manifest and the keeper's refused kind failed first or fail with the check taken out.

- **Test support.** Every VM functional test now runs a `/4` Examine lead on a tool lane. The two-provider cases that differed only by tools are gone.

- **Integration fixtures.** Tests that used `/1` as “a VM configuration” now use `/4`: credential routes and cleanup, model lists, provider status and agent settings. `/1` no longer counts as a VM profile, so several failed until they moved. The refused-preview test went with its refusal.

- **[#806](https://github.com/MitchReyno/InvenTree-Importer/issues/806).** Only a `/1` command could take several lanes while looking for a receipt. No guest is asked about one now, so a retained one is never confirmed reaped. The cutover to `/7` wiped the batches that had any.

- **[#1229](https://github.com/MitchReyno/InvenTree-Importer/issues/1229).** Each refused greeting now lacks one capability only.

- **Keeper reinstall.** The keeper's files changed, so the next `pnpm dev` or `pnpm vm:setup` reinstalls it.

- **Limit.** A plain container left by an older keeper is no longer swept. Only a relay started by hand without the tools flag made one.

- **New spec delta.** `development-launcher` "Launcher brings up the VM, tunnels and relays" named the tools flag. No other active change holds it.

- **Other plans.** BI-036 and BI-037 no longer mention plain relays.

- **Core flows: `agent-turn`, `agent-web-tools`.** `guest-route.test.ts`, `lane-offers.test.ts`, `turns/guest-turn.test.ts` and `shared-vm-lanes.functional.test.ts`.

- **Before round 1.** Took out the lane-offer, guest-profile and keeper-kind checks in turn: a test failed each time. Read every reader of `vmAgentProfile` for the lost `/1`, which showed the integration fixtures above. Searched for tests that write their own offers or greetings: three wrote a `plain` offer as a working lane, and one now lacks only its provider. Traced a run an older keeper journaled as `plain`: it is cleared, without its container. Checked each launch directory, reap receipt and cleanup step for a plain branch: none is left.

- **Round 1.** No behaviour finding. Fixed two guides and BI-036's draft spec that still described a plain guest, and two launcher test names that no longer matched their checks.

- **Before round 2.** Searched the guides and open plans for "plain", "tool-less", "tool-capable" and "without tools". What is left is the requirements PR-Z owns. The `guest` rename reaches every reader of the Codex policy and changes no value.

- **Round 2 (`bebc188e`).** 0 blocking, 4 non-blocking: an outdated PR text, a `guestTools` harness option and six comments that implied a guest without tools, all fixed; and two harmless leftovers, kept: `install.sh`'s wider `bench-t` prefix and `turnPolicy`'s second profile check.

- **CI on round 2's commit.** Every functional and integration job passed. Coverage failed: unit tests ran 21 of the 39 lines written, because only functional tests reach the coordinator. The turn greeting's checks, the lane check and the reason a turn got no connection moved to `bridge/turn-peers.ts`, the tool reply to `evidence/tool-reply.ts`, and the Codex thread check to `codex-thread-policy.ts`, each with unit tests. The tool worker's own turn has one too. The coordinator otherwise keeps its order and state. BI-031 still owns its turn lanes.

- **Before round 3.** Compared each moved check with the code it replaces, in order. A refused greeting now notes no abilities, and nothing reads them: its connection closes. A thread with no sandbox still fails as `agent_protocol_invalid`. Tried every pair of route flags, a lane whose route differs from its greeting's, and each way a wait can end. Took out the `builtinTools` check, the lane check, the busy case and the fetch-only release in turn: a unit test failed each time.

- **Round 3 (`f2547dc1`).** 0 blocking, 4 non-blocking: the PR text, round 2's missing entry above, two tool-reply cases and a greeting that names no route. All fixed.

- **Before round 4.** `main` moved most VM functional tests to the unit and integration tiers (#1309), so this branch's changes to them followed each test to its new file. Compared the lanes test names before and after: the same. `main` changed nothing inside the moved lanes tests. The sign-in refusal test, now in the integration tier, uses profile 4 and an Examine lead. Searched the merged tree for plain offers and `/1` configurations: refusal and retained-profile tests are left, the profile PR-G removes, and the usage-limit case in `session-failures.integration.test.ts`. That case still runs a `/1` turn with a replaced driver; PR-G moves it with its `native-agent/2` sibling.

- **Round 4 (`ae26614e`).** 1 blocking: the sentence above left that case out. Corrected. 1 non-blocking: the PR text.

- **Before round 5.** Merged `main` again after a day of changes. Its new `native-turn.test.ts` (#1423) still passed the removed tools flag, to `nativeTurn` and to its stand-in tool server, so the merge would have broken `main`. Dropped both. Searched the rest of what `main` added for the removed names, plain offers and `/1` configurations: none.

New rows for the design's "Deferred spec deltas", for PR-Z:

| Requirement                                                                                                             | Holder | Removed family |
| ----------------------------------------------------------------------------------------------------------------------- | ------ | -------------- |
| `processing-agent-sessions` "Synthetic sessions run only on the host" (its refused `none none plain` offer still holds) | None   | Plain lanes    |
| `shared-vm-execution` "The oldest plain guest" and "Cumulative fallback on the plain route" (scenarios)                 | BI-034 | Plain lanes    |

## PR-G derivation (task 7.1)

Searched the packages, guides, specs and open plans for the version, profile and proposal names, `inventory`, `pipeline`, `match_batches`, `bridge` and "earlier input", then followed the type errors.

| Site                                                                                                                     | Outcome                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `bench-intake-input/6`, proposals without a version, `/5` and `/6`                                                       | Removed from the contracts and every reader. A proposal must name a typed version                                                     |
| `native-agent/2`, `shared-vm-agent/1`                                                                                    | Removed. The app and worker refuse to start on them, as on any unknown profile                                                        |
| The Inventory stage                                                                                                      | Removed. Start refuses it with 400 `invalid_request`                                                                                  |
| `pipeline`, `match_batches`, `steps.inventory`, `inventory_waiting`                                                      | Removed from reads                                                                                                                    |
| The `bridge` route                                                                                                       | Removed. `INTAKE_SYNTHETIC_ROUTE` accepts `local` only                                                                                |
| `onLeadIdentity` queueing Research and Images itself                                                                     | Removed. Match queues them once it settles                                                                                            |
| Observation correction sent when an observation joins a lot                                                              | Removed. Regrouping already tells the lot                                                                                             |
| The synthetic lead's untyped estimate and its last-read checks                                                           | Removed. `examine-facts/1` carries the count                                                                                          |
| Supplier, `not_reused` and `required_missing` in `CatalogueProposal`, and Records' reader of tags                        | Kept: Records still reads them, though nothing fills them now ([#1447](https://github.com/MitchReyno/InvenTree-Importer/issues/1447)) |
| Inventory in the Settings model picker                                                                                   | Kept until PR-O                                                                                                                       |
| The synthetic lead's older checkpoint shapes (`readFrom` or `fromNote` unset, an identity key with the set version only) | Kept: the plan names them nowhere. Added to PR-O                                                                                      |

- **Departure.** An Examine identity is now published even while another photo of its lot is still being prepared. It used to be refused, because an earlier input queued Research and Images in the same step. Match reserves the media when it settles; if a photo is still not ready then, the stages wait for Start, as they already did after any other Match result. Publishing therefore takes no media lock, so a decode settling meanwhile cannot delay it.

- **RED.** Start with `inventory`, a proposal without a version, and each case the migration refuses.

- **Migration `0111`.** It refuses an input before `/7` and an untyped proposal by name, then narrows the checks and deletes the two profile rows. The development database (1 batch, all `/7`) has neither, so it needs no wipe.

- **Client level.** Start's request no longer allows three stages, so the write level moves to 7. Read fields were removed too: a tab left open across the upgrade shows failed reads until it reloads (design D9).

- **Fixtures.** `formedBatch` now always runs Match, so tests that formed a batch and skipped Match settle it first.

- **Known issues.** `/6` was the only way to reach [#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386), [#411](https://github.com/MitchReyno/InvenTree-Importer/issues/411), [#412](https://github.com/MitchReyno/InvenTree-Importer/issues/412), [#1043](https://github.com/MitchReyno/InvenTree-Importer/issues/1043), [#1165](https://github.com/MitchReyno/InvenTree-Importer/issues/1165) and [#1091](https://github.com/MitchReyno/InvenTree-Importer/issues/1091). [#393](https://github.com/MitchReyno/InvenTree-Importer/issues/393) is gone as well: every notice names the proposal it makes stale, and 300 seeded runs pass without its exemption. [#394](https://github.com/MitchReyno/InvenTree-Importer/issues/394) and [#410](https://github.com/MitchReyno/InvenTree-Importer/issues/410) still happen on `/7`.

- **Found: [#1446](https://github.com/MitchReyno/InvenTree-Importer/issues/1446)** (Pre-existing). The synthetic lead can leave a lot with no identity when Undo lands before it fetches the photo.

- **Other plans.** BI-034's section 8 stored stale `/6` proposals, so it is marked not needed.

- **Core flows: `processing-start`, `processing-examine`, `processing-stages`, `processing-match`.** Their tests now run the typed pipeline only.

- **Before round 1.** Read each removed branch in the claim, Start, replacement, Start fresh, currentness and publication code against what `/7` did there: apart from the departure above, `/7` keeps its path. Searched for every reader of the media lock an identity used to take: photo removal locks the batch, as publishing does, so a removed photo is still refused. Compared the write contract before and after, which gave the client level. Searched for leftover versions, profiles and `inventory`: refusal tests and the exceptions in the table are left. The changed database tests found eight that relied on the old pipeline without naming it; each now tests the rule `/7` has.

- **First CI run of the full tiers**, on the draft's first commit: 31 tests failed, none on a product fault. Most were fixtures that started a lot Match had not cleared, or tests of what only an earlier session did, which are gone. Two show rules that now hold everywhere. A chat that arrives between the claim and the opening puts the turn back unsent, so those tests wait for the opening. A Codex turn reports its start only once its opening is sent, so nothing can fail between the two; the effort test now covers a turn refused before its opening. A Part has no Research job, so the header's stage counts are tested without one. The table-ownership map was also out of date.

- **#516** goes with the Inventory stage; its TODO is removed.

- **Departure.** The scripted profile's opening is now the short one every other profile gets. It used to repeat the lead, ask and catalogue rules, which its stage packs carry. The scripted driver reads none of it.

- **Round 1** (`e104b1430`, two Opus 5.6 reviewers: server; client, contracts and docs). No fault in what a user gets. Nine blocking findings, all in records or fixtures, all valid:
  - The Records projection tests used Research outputs the contract refuses, on Parts, which have no Research job. Every output is now validated and belongs to a lot. Values no step can fill have their own helper, marked #1447.
  - Three guides still named Inventory or a retired profile. `stages.md` said the scripted opening had not changed. A comment and two lines of these notes were wrong.
  - Most preparation and approval tests skip Match, on a server with no Processing profile, which can't exist. They skipped it before too, through `bridge`. Recorded as [#1455](https://github.com/MitchReyno/InvenTree-Importer/issues/1455) (Pre-existing), as it takes a settled Match for the lots of about 60 files.
  - Of the smaller findings, the stale comments, test names and the unused read-level entry are fixed. Left as they are: `lotSession` seeds only a session's rows and says so, and a replaced lot session's history is covered by the claim, history and replacement tests.

- **Before round 2.** The fixes change comments, guides, fixtures and tests only. Searched the guides, sources and tests again for Inventory's prerequisites, pipeline versions, the retired profiles and earlier batches. Projected the frontend's batch with its Match read as well as without: the records are the same. Ran the Records tests with every output validated, which also caught a price the contract refuses and a list longer than one proposal may hold.

- **Round 2** (`dc1dd8ec3`, one fresh Opus 5.6 reviewer). No runtime fault. Two blocking findings, both valid: the agents guide still said a stable identity queues Research and Images, and the PR's review and verification text was not filled in. Of five smaller ones:
  - Introduced: no test covered a reading from a label once the operator writes that photo's note, as the removed count tests had. One does now. Four comments are wrapped again.
  - Pre-existing, fixed here: the simulated batch kept a replaced identity current, and the processing guide left Match out of regrouping.
  - The older checkpoint shapes stay with PR-O.

- **Before round 3.** Took out the comparison the new test covers: only that test failed. The simulated batch now makes earlier records of the same kind stale, as `retireEarlierIdentities` and `supersedeEarlierFacts` do; one expected state changed, and all 159 scripted-lead tests pass, the seeded sequences included. Read `settleOutcomeStages` for the guide's new sentence.

- **Round 3** (`7f5cd69c2`, one fresh Opus 5.6 reviewer). No runtime fault. Two blocking findings, both valid and Introduced: the regrouping comment and guide still said an identity queues work, and two entries in `tests/placement.json` described removed code. One smaller finding, Pre-existing and fixed here: the simulated batch kept records current after their lot was regrouped.

- **Descriptions left behind.** Rounds 1 to 3 each found sentences describing removed behaviour, so this was searched as a class instead of case by case:
  - Every compound name this PR takes out of the code, looked for in guides, comments, JSON and open plans. Outside other changes' plans, one placement entry and one main spec (left for PR-Z) still had one. The plans of BI-034, BI-048, BI-072, BI-079 and `revalidate-stale-lots-in-session` name code as it was when they were written.
  - Every sentence joining an identity or a successor to queueing or starting. Besides the reviewer's two, five comments and one line of `stages.md` said the identity queues work. They now say Match does.
  - The placement entry of every test file this PR changes. Five, the reviewer's two included, were out of date. Two test titles named a switch that is gone.

- **Before round 4.** The simulated batch now makes what relied on a regrouped set stale, as `lotRegrouped` does: all 159 scripted-lead tests pass with no expected state changed. Checked the reason the lead writes as `agent_writer` against its grants: it needs them for Match's search.

- **Round 4** (`8bfd4e14a`, one fresh Opus 5.6 reviewer). No runtime fault. Two blocking findings, both valid:
  - Introduced: four sentences about removed behaviour were left, three of them in tests, which the search above had skipped, and one that named Inventory only. Six more were older or only awkward. All are corrected.
  - The simulated batch said a lead that moves an observation gets no notice. The server tells it once for each proposal that cited the observation (`observationRemoved`). The simulation now does so, with a test of its own.

- **Before round 5.** Repeated the identity-and-queue search over test files, and read every other mention of Inventory in Processing, agents, guides and contracts: the rest are Settings, import runs, the InvenTree target or tests that Inventory is refused. Compared the simulated move with `bumpObservationSet` step by step: citing proposals first, then the set left, then the set joined. All 159 scripted-lead tests still pass.

- **Round 5** (`d87cf91d7`, one fresh Opus 5.6 reviewer). Nothing blocking. Four small suggestions, all taken: the new test moved where the placement register sees it and checks which proposals the notices name, the older-set identity test also checks the stale row and that no search was requested, and three comments say a waiting session is superseded.

- **Before round 6.** Merged `main`, which had taken migration `0099`, so this change's is now `0100`. The two touch different tables. `CLIENT_LEVEL` moved only here and `READ_LEVEL` only on `main`. Searched what `main` brought for names this change deleted.

- **Round 6** (`9734b4fb0`, one fresh Opus 5.6 reviewer). No runtime fault and the merge is sound; it also ran four integration files where `main`'s new code meets this change (102 tests, all passed). Two false records, both fixed: these round 5 and 6 entries had gone into PR-B's list, and the PR text said nothing but tests, comments and guides had changed since an earlier CI run.

- **Before round 7.** Merged `main` again for #1463, which reads a batch's profile from any of its sessions when it has no Examine lead. Its fix stays. Its `/6` branches and the version check go, because every input is `/7`, and the lead's profile and the batch's now share one reader. Start still asks for the lead's profile, since it checks whether Examine has yet to run. #1463's own two integration tests pass here, as do the unit tests of both readers.

- **Round 7** (`19cdd96aa`, one fresh Opus 5.6 reviewer). No runtime fault and the merge is sound. One blocking finding: two test fakes still described how a batch's version used to be chosen. One is reworded and the other's route, which nothing used, is gone. A comment #1463 left out of date is corrected too.

- **Before round 8.** Merged `main` again for #1399, without conflicts. It moves session tests into the integration tier and removes nothing this change relies on. The removed fake route had no reader: the two unit files that use that fake pass without it.

- **Round 8** (`b97ca16f8`, round 7's reviewer again, for the small difference). No runtime fault and the merge is sound. Three blocking findings, all text: the round 7 entry was in PR-B's list, the comment on `effectiveJobStates` claimed states for a batch that has none, and the PR text misdescribed the reviewers and which commit some tests ran on. All fixed, in a commit that changes only that comment and these notes.

- **Before round 9.** Merged `main` for #1468. It merged without conflicts but would not have compiled: its new `startup-timeouts` test used `lotSession`, which this change had replaced throughout that file. The test now uses `leadSession`, as its siblings do. Searched the rest of what #1468 adds for names and versions this change removed: none.

- **Round 9** (`d20dad02f`, the same reviewer, for this merge). No runtime fault and the merge is sound. One blocking finding, a wrong count of test files in the round 8 entry above, now corrected.

- **Before round 10.** Merged `main` for #1453, which moves every non-functional server test into `src`. The one conflict was `tests/placement.json`, where `main`'s side stands. This change's two new tests moved by the same rules: the migration's to `src/processing/`, beside `0088`'s, and the simulated batch's to `src/agents/`. Compared this change's added and removed lines file by file, by name, before and after the merge: identical outside the register and these notes.

- **Round 10** (`a37c60899`, the same reviewer, for this merge). No runtime fault, the merge is sound and both tests are in the right place. The reviewer repeated the comparison with the same result. One blocking finding, a wrong file count in the entry above, now removed.

- **Before round 11.** Merged `main` for #1470, #1474 and #1486. #1486 splits seven test files this change edits, so each of those edits was put back where its case went, and every line this change had added to them was checked for in the new files. The session-rows case for an input the app would refuse stays out: this change had already moved it to `lot-claim.service.inputs.integration.test.ts` ("Start fresh is refused for a claimed lot whose inputs no session can take now"). #1470's batched reads keep their code, and the to-do comment for #1097, which it closes, is gone. Its query-count test no longer names the removed `stageInputs` option. Merged again for #1450, which lists batches by field question in the header: its branch for a batch of an earlier pipeline, the test of that branch and its `stageInputs` options are gone, and its counts are otherwise as `main` has them. Its new scenario in the `header-workflow-status` main spec still says "a `/7` batch"; PR-Z rewords it, since no delta here changes that requirement. #1475, the InvenTree 1.7 recordings, merged with no conflict.

- **Round 11** (`d3bfdddcc`, the same reviewer, on the merges only). No fault in code or tests. The note above quoted a to-do marker for a closed issue, which stopped CI before its suites, and the PR body still called round 10's commit the code to merge. Both are reworded.

- **Before round 12.** CI passed on `6b12f92e6`, but `main` had taken #1462, #1479, #1493 and #1494. #1462 took migration `0100`, so this change's is now `0101`; the two change different tables. `CLIENT_LEVEL` moved only here and `READ_LEVEL` only there. #1494 splits the proposed-records and driver-mapping test files, so this change's edits to them moved with their cases. #1462's new tests came without the removed synthetic route and test options, and the two `ARCHITECTURE.md` lines both sides changed have `main`'s new rule without naming `/7`. #1497 then moved the Match cases; they lost the same options, and the cases this change removed stay removed.

- **Round 12** (`261873cd9`, the same reviewer, on the merges only). No runtime fault, and no case lost. The merge had dropped this change's edit to the "Observation corrections" line of the Processing guide, and a new test from #1462 gave its reads the removed `pipeline` field. Both are put right.

- **Round 13** (`260e4568b`, the same reviewer). It confirmed round 12's fixes and found nothing new.

- **Before round 14.** Merged `main` for #1467, #1498 and #1499. #1467 took migration `0101`, so this change's is now `0102`; `0101` only adds a column to `agent_session`. #1498 splits the stage brief, output and profile test files, so each case this change edits, renames or removes was matched by name where it went. Every test title and every line was then counted across the old base, both sides and the result. On `260e4568b` the speed check failed for `start-fresh-eligibility.service.test.ts`: the first of its cases to read eligibility compiles the contract schemas, as in the files listed under #1101, so it is listed there too. #1471, frontend only, merged with no conflict.

- **Round 14** (`9ea36312c`, the same reviewer, on the merges only). No fault in code, tests or the migration, and nothing lost in the split. The note above named the wrong slow case and left out #1471. Both are put right.

- **Before round 15.** Merged `main` for #1485 (releasing claims). It took migration `0102`, so this change's is now `0103`; the two alter different tables. The only conflict was a comment in `approve-preparation.service.ts`. In each of the 19 files both sides changed, this change's edits are line for line what they were before the merge. This change moves the client level to 7 and #1485 the read level to 13, so neither replaces the other. #1485 names no input, profile or stage this change removes.

- **Round 15** (`f6b3ef997`, the same reviewer). No findings. CI passed. Coveralls marked three levels as failed for falling by 0.3% or less; Mitch approved merging with them red.

- **Before round 16.** Merged `main` for eleven more commits: #1469, #1495, #1496, #1500, #1508, #1509, #1512, #1515, #1520, #1521 and #1523, then #1519 and #1533 with no conflict. Migrations `0103` to `0110` are theirs, so this change's is now `0111`. Eighteen files conflicted. What #1469, #1520 and #1523 add is kept, with its version checks removed:
  - `valueNotices` asked whether the lead's input was `/7`, which also skipped a batch with no lead. It now asks `leadInputProfile` whether the batch has a lead, so a batch without one is still skipped (`TODO(#1490)`).
  - `read_vocabulary` and the relied-value checks no longer check the input or accept the untyped proposal. The case that an earlier input's output names no values is gone with that input.
  - Every edit this change makes to a file was compared before and after the merge, and every test title counted.

- **Round 16** (`70fb1cfcd`, the same reviewer). Nothing blocking; one wording point on the PR description.

- **Before round 17.** CI failed on `70fb1cfcd` in three test files `main` had not touched, one this change edits and two that use `fake-question.ts`, which it edits: answering a question now reads the batch's lead input and tells sessions of changed values (#1469, #1520). The local run had covered only the test files `main` touched. `fake-question.ts` serves the lead's input again, and the stepped-answer case's Research output names the quantity it used, as Research now must. No production code changed. Then merged `main` for #1391 and #1535.

- **Round 17** (`cd7e4fa72`, the same reviewer). Code, tests and merge sound. The note above said this change edits all three files; put right.

New row for the design's "Deferred spec deltas", for PR-Z:

| Requirement                                                                  | Holder | Removed family   |
| ---------------------------------------------------------------------------- | ------ | ---------------- |
| `processing-agent-sessions` "Host sessions run under the host stage profile" | None   | `native-agent/2` |

## PR-I derivation (task 9.1)

Made each field required in the contract, regenerated the clients and followed the type errors. Then searched for each field read by presence (`in`, `undefined`, `null`, `??`, `?.`, and a list used as true or false), and looked for fixtures cast to the snapshot type, which the compiler cannot check. The first list missed two (rounds 1 and 2).

| Field                                                                                                                              | Outcome                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `context`, `setting_notes`, `reference_drafts`, `catalogue_drafts`, `creation_notices`, `group_locations`, `evidence_observations` | Always a list. No production reader told an empty list from a missing one                         |
| `stock`                                                                                                                            | Always written, empty when nothing is set. `stockDetailsFrom` no longer returns nothing           |
| `settings_intent`                                                                                                                  | `null` until batch settings are saved. `effectiveSettingsIntent` still reads the context then     |
| A lot's `retired`, `operator_edited`, `reexamine`                                                                                  | Booleans                                                                                          |
| A lot's `origin`, `agent_session_id`                                                                                               | `operator` with `null`, or `agent` with its session. The table's own check ties the two           |
| A lot's `evidence_observation_ids`, `observation_set_version`                                                                      | A list, and `null` before the first observation joins. The brief already showed them so           |
| A lot's `formed_at`                                                                                                                | Always written. A trigger sets it on every insert; only lots from before migration `0027` lack it |
| Part `location`; a lot's `excluded`, `estimated_quantity`, `quantity_basis`; an observation's `mapping`, `path`, `structural`      | Stay optional: absence means something (D2), or the read did not learn it                         |

- **What it changes in stored data.** A sealed Processing input and a lot's review both hold the whole lot, so inputs sealed before this fail their contract when read, and lot reviews and dismissals made before this go stale. No migration refuses them (D6): batches from before this need `pnpm dev:wipe-batches --write`.

- **Client level.** The capture writes answer with the snapshot, so the write level moves to 8 (D9). A tab left open across the upgrade shows failed reads until it reloads.

- **Review vectors.** The expected digests were computed by a script outside this code, which first reproduced all 14 earlier values. The Part's four are unchanged; the lots' and the selections' moved.

- **Size.** An untouched operator lot grows by 163 bytes, and an empty batch by 203. The snapshot's limit is unchanged, so a batch within that much of 240 KiB is now refused as `capture_capacity`.

- **RED.** An empty batch's read carries every field; an untouched operator lot, an untouched agent lot and an excluded one stay distinct; the contract refuses a snapshot without any one of the nine batch fields.

- **Test helpers.** `EMPTY_CAPTURE`, `OPERATOR_LOT` and `AGENT_LOT` (`contracts/src/testing`) hold what an empty batch and an untouched lot of each origin carry, so fixtures name only what they set.

- **Before round 1.** Tried: the notice of defaults a batch could not copy, with an empty list (it hides itself); the browser's stored batch view, which leaves the settings, drafts and session IDs out and still validates; a lot's value-change comparison, which reads both sides from one shape; the lead's brief, whose fields are the same as before; a lot whose observations were all removed (an empty list, which one test had read as true); a retried command from before the upgrade, which the write level refuses first.

- **Runner image.** The guest checks a lot's manifest against the schema in its own image, so an older image refuses new lots. Managed `pnpm dev` rebuilds it; another installation must rebuild its own.

- **Round 1** (Opus 5.6, `acf9c7075`): no fault in code. One blocking finding: two comments or guides still said a field is left out when empty, and the new README rule missed the observation fields. Fixed. Also taken: the size figures, the runner image note, leftover fallbacks and `undefined` parameters, a test title and fixture name that said "legacy", and full agent-lot fixtures that named no session, which now use `AGENT_LOT`. Not taken: pinning the exact field set in the migration `0014` test, which the strict contract and the empty-batch test cover. Test overrides that set only `origin: 'agent'` stay (Pre-existing; no test depends on the session).

- **Before round 2.** Rerunning every contracts file that builds a snapshot found one support fixture still in the old shape (`tests/support/lot-fields.ts`), missed because it casts a variable, not an object. Fixed, and searched for other casts of that form. Checked each caller of the functions that no longer accept `undefined`.

- **Round 2** (Opus 5.6, `741940282`): one blocking finding, a second fixture in the old shape: the Processing proof page's batch (`ProcessingProof.tsx`), whose six failing tests no local run had covered. Fixed.

- **Before round 3.** Listed every shared fixture, support and proof file that names the snapshot type or a contribution key. Each one that builds a snapshot now starts from the shared constants or a fixture that does; the rest build other shapes or database rows. Ran the 6 proof and 70 intake unit files that use them.

- **Round 3** (Opus 5.6, `c9d850bd3`): nothing found.

- **Before round 4.** Merged `main`'s shared test helpers (#1560). Six test files conflicted; each takes its helper names and keeps this change's required fields. Compared test titles on both sides and searched the added lines for hand-built snapshots. Ran the 39 integration files around the overlap.

- **Round 4** (Opus 5.6, `fed9dc6b0`): nothing blocking. Some tests still put `!` or `?.` on `stock`, `context` and `evidence_observation_ids`, which changes nothing; left for the next change to those files.

- **First full CI run** (`9951ed673`): every functional and end-to-end test passed. Two test files failed, both written for the old shape: a hand-built batch in `stage-plan.datasheet.test.ts` and an active lot expected to have no `retired` in `operator-media-retirement.integration.test.ts`. Fixed in the tests.

- **Before round 5.** Searched for every other check that one of these fields is `undefined`. Three sequence tests skipped a lot with no `observation_set_version` that way; they now check for `null`. Merged `main` (#1559, #1563, #1576, #1577): one test file conflicted, and it keeps `main`'s cases on this change's fixture. Ran the 19 test files the merge brings or these fixes touch, and the three sequence tests.

- **Round 5** (Opus 5.6): nothing blocking. Its leftovers in tests (`!`, `?.` and `?? []` on required fields, and lots whose origin and session disagree) are tidied in PR-J. Merged as `6aea289fa`.

## PR-J derivation (task 10.1)

Each field the two kinds write, and what writes it now:

| Field                                | `settings` | `defaults` | Current writer                                  |
| ------------------------------------ | ---------- | ---------- | ----------------------------------------------- |
| Title                                | Yes        | No         | `batch`, `batch_settings`                       |
| A note on the batch, a Part or a lot | Yes        | No         | `note`                                          |
| Default location                     | Yes        | Yes        | `batch_settings`                                |
| Batch supplier, purchase date, tags  | Yes        | No         | `batch_settings`, through its intent            |
| Stock defaults                       | No         | Yes        | `batch_settings`                                |
| Default quantity                     | Yes        | Yes        | None: the app stopped setting it in `de5273baa` |

- **The default quantity goes** (Mitch, 2026-12-30), rather than keeping a kind for it. Its readers were the lot field model and record projection, the value-in-force reader, Review's facts, the same-item recount, and the labels in Review, Capture and the session brief. A lot's `inherit` quantity now means nobody gave one, and the editors' choice for it reads "Not given" instead of "Use batch default".

- **What else that leaves dead.** The mapping from context to intent and the merge that kept a field's earlier mode (only the old kinds wrote context without intent), `complete: false` for stock defaults, the title-only and lot-origin queries, the `default_cannot_inherit`, `note_text_required` and `settings_intent_superseded` refusals, the `defaults` branches of two Capture fields, and approval's "accept or replace the estimate" refusal, which only a set default could reach. `default_cannot_inherit` had no other cause: the settings contract has no such mode for a default.

- **What it changes in stored data.** A sealed Processing input holds the default quantity, so inputs sealed before this fail their contract when read: batches from before this need `pnpm dev:wipe-batches --write`. No migration refuses them (D6). Every Processing input's digest changes, because it seals the defaults whole; a Review digest does not, for a batch that never had a default quantity.

- **Client level.** The edit no longer accepts the two kinds and its answer has no default quantity, so the write level moves. A tab left open across the upgrade shows failed reads until it reloads.

- **RED.** The contract refuses both kinds and a snapshot with a default quantity; the HTTP route answers 400 to both kinds and changes nothing; an operator's lot with no quantity has none to place or accept.

- **Test helpers.** `settingsSave` (`contracts/src/testing`) builds the complete save Batch settings sends from a snapshot, so a test names only what it changes.

- **Tests removed.** Two that upgraded a batch from before migrations `0012` and `0014` (old-row tests), and one that kept context modes only the old kinds could write.

- **Before round 1.** Searched every TypeScript file for `defaults` holding a quantity, both kinds and the removed names, then every reader of an `inherit` quantity. That found what the compiler could not: three tests that spread a default quantity into a cast snapshot, and the unreachable approval refusal above. Tried a first settings save with nothing set (no context row), the same intent with its keys reordered (none either), a same-item mark on a lot with no quantity (it stays not given), an AI lot and an operator's lot with none (approval asks for both), and both kinds over HTTP. Merged `main` for #1614 and #1617, which took write level 11, so this is 12.

- **Round 1** (`4ca27f65e`, Opus 5.6): three blocking findings, all introduced here and fixed. A records projection test still expected the removed default, because that file was not run after its fixture changed. The session brief said a lot's quantity came "from the batch". This section said no digest changes. Also fixed: a missing design table row, a test name and two leftover "legacy" words. Left: "Not given" and "Not selected" now sit together in the quantity menus. They differ only for an AI lot, where "Not given" offers Examine's estimate; the wording is a product choice.

- **Before round 2.** Searched every source file and guide for "from the batch", "batch quantity" and "batch default": the rest are about location, stock details, supplier, date or tags. Compared the changed test files with the run logs and ran each one that had no run since its last edit.

- **Round 2** (`61f474d99`): nothing blocking. One correction to the PR body's list of what had not run.

- **CI on `0234e4853`** failed one functional test. The shared manual fixture now sets its location with a real settings save, so its batch has a settings intent, and the test expected none after a refused save. It now compares the intent before and after. Searched every test that uses the fixture for the same assumption and found no other. It also failed the five unit files of the qualification script, which now sends a full settings save: the simulated app they run against never returned a batch's title. It does now, as the real app does. Those files were not edited, so the earlier check of changed test files missed them.

- **Round 3** (`502660e72`, the two test fixes): nothing blocking. Its one point, typing the simulated batch's title and citing the server code, is done.

- **Before round 4.** Merged `main` for #1587 and #1607. No conflict, and neither uses a removed kind, name or the default quantity. #1587 drops Research's stale amendments from a lot's identity, which no quantity change makes stale, and reads no batch default. The write contract is unchanged, so level 12 stands. Ran every non-functional test file the merge brings in.

## PR-D derivation (task 4.1)

BI-040 is archived with its task 11.1 done, and #1138 is merged, so both prerequisites hold.

- **Goes from the guest.** The import of the older Claude store and Codex home, the conversion back to them, its script and bundle entry, the older Claude store's reader, and the parts of the version store only they used: the rolled-back flag and its marker file, the recorded import, the content hash and the lookup by it.

- **Goes from the VM setup.** Management no longer mounts `claude-store`, `codex-state` or `codex-threads`, and the first two directories are no longer made. The turn keeper still mounts the thread store for turns. A container's mounts are part of what `pnpm vm:setup` compares, so the management containers are replaced once. Setup still waits for each to serve before it admits turns.

- **Goes from settings.** The three columns a build from before two providers read, their update grant and the code that filled them, with migration `0121`.

- **A version recorded as `imported` stays readable.** Both decoders keep the value, as does the CHECK in migration `0077`. It is how a sign-in moved from an older image is stored now, so dropping it would hide the version and sign its operator out. The same store files hold `rolled_back` and `content_hash`, which are ignored. A test opens one.

- **A recorded import is refused.** It means an earlier image stopped part-way through its import, which this one can't finish. It gets the typed error a recorded `sign_out` already gets, not a silent fresh start.

- **Older directories are left alone.** Nothing deletes `claude-store` or `codex-state` from a guest. The import that ran until now had moved each live credential out of them.

- **RED.** Both credential processes start beside an older token store and an older Codex home: neither provider lists a version, and both stores are unchanged. It failed on the old code, which imported the token (that run also passed the older store paths, which the process no longer takes).

- **Issues it fixes.** #644, #645, #646 and #648 all need the rollback conversion or the import after one, and neither exists now. A sign-in already imported still can't be deleted once replaced; that is now #1656.

- **Before round 1.** Searched for every removed name, store path, mount and settings column across code, scripts, tests and guides. That found a unit test of the settings columns and the ownership record of the settings update. Tried a store with an imported default, a recorded import, a login recorded before a restart, a login whose home has no `auth.json` (now a test). Checked that nothing else reads the thread store through the management container: its app-server only signs in, and its homes hold their own thread directories.

- **Round 1** (`0d43b50ca`, Opus 5.6): no code defect. Two sentences in the PR body were wrong, both fixed: which interrupted imports are refused (only one already recorded; one stopped earlier starts signed out), and which database files had run. Also fixed: nothing tested that a start sweeps half-made versions, now covered for both providers and checked by removing each call; `worker.md` and `release.md` missed the new refusal and the effect on a rollback; the design's wipe row. Filed #1656.

- **Before round 2.** Searched the guides for the other refusals and for rollback steps that name credentials: only the two fixed. The only code change is a comment.

- **Round 2** (`3b6684dd0`): nothing blocking. #1656 and its TODO gave the wrong reason: a replaced import stays the guest's default, because a page save never moves it. Both corrected.

- **CI on `7e416639c`** failed 12 unit files that share one fake (`fake-lot-claim.ts`). It answers a settings row by column position, so the removed columns shifted its values. Searched the test support and unit tests for every other fake that answers the settings query: only `fake-agent-settings.ts`, already changed. The search for the removed columns looked for their names, which this row doesn't have.

- **Round 3** (`d73e4c4c3`): nothing blocking. The rest of that CI run had passed.

- **Merged `main`** for #1582 and #1618. #1582 took migration `0120`, so this one is `0121`. No conflict, and neither uses a removed column, path or function.

## PR-K derivation (task 11.1)

BI-042 is archived, so the prerequisite holds. Effects `/5` came after the plan and nothing in the cutover knows it.

- **Goes.** The fence, switch, run retirement, bind and activation command, the packaged upgrade step, the read-only verification entry and the runner's `verifyOnly` mode, the `effects_cutover_pending` issue and the `earlier_build_fenced` refusal, and migration `0065`'s four cutover tables (migration `0122`).

- **The activation command isn't the activation gate.** The command replaced one deployment's `activation.json` with another's. The gate (`ExternalGate`) reads that file before every request, and stays unchanged apart from the cutover check.

- **Stays, in `target-claims`.** One gate directory per target, one target per origin and gate, and the rule that a rejected gate is never recorded. A first writer now always binds its gate. Only a deployment from before `0065` was made to wait for the bind.

- **Read-only verification goes.** It ran only after a switch. A `/4` or `/5` run is checked by the ordinary child under both claims, and the runner still tells a check from a write to decide whether a queued dispatch may run.

- **`[::1]` goes as an owned origin.** The runner and the transport accepted it only for deployments from before `0065`. The database has refused it for new ones since.

- **Two deployments of one target.** The database still allows a `bench-effects/3` one beside another until PR-L. Nothing provisions a second one, and each needs its own activation in the target's one gate, so only one can write.

- **Grants.** The claim table's grants no longer depend on the cutover table. RED: with the table dropped and the old condition kept, the apply login fails with `permission denied for table executor_target_claim`.

- **Packaged grants.** The upgrade step also refreshed the Apply roles' grants. The release guide now says to refresh them as they were provisioned, as it does for every other role.

- **No wipe.** The plan listed one. No batch, run or deployment refers to the dropped tables, and the development database holds none of the three.

- **Issues it fixes.** #1250, #626, #679, #681, #682, #683 and #746. Each named only code that is gone.

### Before round 1

- **Readers.** Searched every dropped table, refusal code, script, Compose service and environment name in code, tests, tooling, docs and active plans. BI-033 plans changes to the upgrade step, so its notes now say the step is gone.

- **Siblings.** The three recovery selections and the reservation each lost the same fence check. The other checks around them are unchanged, and in the same order.

- **Order.** The gate still checks the deployment, the activation and every witness before it binds the claim directory.

- **Tried to break it.** A rejected gate binds nothing, and the right gate still binds after it. A second gate for a target is refused, as is a second target on a listener, also when both insert at once. The runner and API logins can't insert a claim. An owned `[::1]` origin is refused by the runner's configuration, the transport and the database.

- **Found and fixed.** Two exports nothing used any more.

### Round 1

On `726796ca`, by Claude Opus 5.6. One blocking and three non-blocking findings, all Introduced and all fixed.

- **Blocking.** Two `inventory-target-protection` requirements still allowed writes to `[::1]`. The change's delta now modifies both. The first spec search looked for the cutover's names and missed them. Searching the main specs for `[::1]` finds no others.

- **Non-blocking.** The single-writer scenario said a refused check sends nothing, but a designated target's version and identity are read before the claim. `dev/local-writer.ts` imported one module twice. The `speed-up-intake-test-tiers` plan named tests that this deletes.

- **Left.** `designate.service.ts` treats any failure to read the given gate as a different gate. It is a comparison with the recorded gate and refuses either way, so it isn't #746.

### Round 2

On `ff800fa1`, by Claude Opus 5.6. Nothing blocking. One Introduced finding, fixed: the proposal's list of modified capabilities missed the new delta.

## PR-L derivation (task 12.1)

BI-042 and BI-043 are archived, so the specs they held are free for this change to write.

- **Goes.** The stock and media plans, effects `/1` to `/3`, their builds, capabilities, manifests and sends, the executor's own stock loop, the `attachments/` folder, `operation_keys` and `attachment_keys` in the recover command, `recovery_allowed` and `attachments` on a run, the Changes lines that showed them, and the fake's stock attachment route.

- **Stays.** `media-plan.ts` keeps the evidence and attachment shapes an effects plan holds, and `plan.ts` its scalar checks. `stage-effects-*` names the kinds lots' stages add, which `/4` and `/5` plans hold.

- **Departure: fixtures default to `/5`, not `/4`.** `/5` is what the app deploys, so tests now run what a user runs. A test that needs `/4` asks for it.

- **Departure: eleven journal tables go too.** With the stock loop and `attachments/` gone nothing reads or writes them. Each of their rows belongs to a run approved on a retired deployment, and that approval's foreign key refuses the migration first, so none can be dropped with data in it. A reserved effects run never wrote one.

- **Open tabs.** The recover command loses two forms, so the client write level moves to 19. A tab open from before can't read a round until it reloads, as with PR-E's reads (D9).

- **Dev profile.** `dev/state.ts` refuses a namespace whose saved profile names any `attachmentCapability`, or a capability before `/5` on the mock. The developer starts a fresh one.

- **Witnesses.** The gate's restore check read create intents from the old journal as well. It now reads the effects and record-file journals only. A witness of a retired run has no intent left, so a gate that holds one refuses, as a restored database does. A wiped database with an unwiped gate refused before too.

- **Tests that went, and what covers the behaviour now.**
  - `executor.functional` ran thirteen cases on the stock plan. One needs a real process and stays, now on `/4`. Eight became integration tests on `/4`, folding in the ones about what blocks a sibling line and a malformed primary key's neighbours. The two for `verifyKnownStock` went with that function, since `verify_effect` is how a run is checked. Redirects and malformed replies are covered by the transport and effects evidence tests.
  - `apply.service.test` keeps only what `executeRun` decides itself. The effects apply tests cover sending.
  - `executor-dbos` lost its `verifyKnownStock` checks for the same reason.
  - The `attachments/` tests went with their code. The stock attachment tests of `/4` cover the same rules.

- **RED.** Before the removal a `bench-effects-plan/3` decoded and two deployments of one target were accepted. `effects-plan.test` and `earlier-plans-migration.integration` now check that both are refused.

- **Fixes [#1345](https://github.com/MitchReyno/InvenTree-Importer/issues/1345)** (Pre-existing): a stock plan stopped before its first request offered no recovery. No such plan can exist now.

- **Spec search.** By version, capability and value, and by behaviour: `record_creation_unavailable`, `unsupported_part_attachment`, "import reference", "switch" and "older capability". Nine requirements are changed here. Three are held by BI-005 and are in the design's deferred rows.

- **Wipe.** The development database held no batch, run, deployment or claim on 2027-01-01, so none was needed.

- **Merged `main`** up to #1741. #1723 and #1728 changed how refusals are thrown in files this change had rewritten. Each conflict keeps this change's code with their error types, and their policy test passes.

### Before round 1

- **Readers.** Searched each dropped table, column, field, error code and key across server, contracts, frontend, tooling and docs. Three fakes still matched the old table in their SQL, and were fixed.

- **Siblings.** All recovery kinds now go through the effects selection, so the batch-wide "needs somebody" rule, the offered actions and the recover command read one list.

- **Migration.** Ran it on a database with a retired and a kept deployment, on one named by an approval, on one named by a prepare command, and on an empty one. A refusal leaves every deployment, claim, origin and table as it was.

- **Tried to break it.** Two deployments on a target or an origin, a retired capability after the migration, a plan with a retired version or with its build and capability mixed, a recover command with no key, a witness without an intent, and a round with a resumable step or a changed record still counted as needing attention.

- **Found and fixed.** Two messages told the operator a "separately configured owned fake" was needed to add stock, which a designated server disproves. They now say the target has no deployment.

- **Round 1** (Opus 5.6, `4c69727ff`): nothing blocking, seven non-blocking. Six fixed:
  - Records' reason for a confirmed image or fill no deployment can apply named "the third effects version". It now says the target has no deployment that can apply it.
  - A stray comment in `transport.ts`, two guides naming the removed `fifth` option, and `media.md` describing the media plan.
  - `docs/development.md` and the PR body say what to do if `0130` refuses.
  - Four entries of main's new copied-helper list have fewer copies here.
  - Declined: requiring `mediaBlobRoot` in every runner config. An owned `/4` or `/5` config without it was accepted on `main` too, and a plan with files is refused before any request.

- **CI on `1a7b54c6f`** found four failures, all in tests moved to `/5` or naming removed code:
  - The create body names its location and Part as text.
  - A recovery that chose the stock alone settles the run with its barcode link still to resume.
  - The runner still works on a round's files after its dispatch has finished, so a read to compare with is taken once it has stopped. Both tests that do this now wait.
  - `refusals.policy.test.ts` listed `create_not_recoverable`, which only Review raises now.

- **Before round 2.**
  - Searched for readers of the old Records reason, the removed refusal and the removed fixture option: none left.
  - Ran the corrected executor flows in process, as functional tests run only in CI, and the image tools suite on its shared helpers.
  - Merged `main` up to #1739. It failed `lint:tests` on its own: #1405 and #1744 had left three helpers copied between the image tools' tests. They are shared here, in the same files and words as #1758, which makes the fix on `main`.

- **Round 2** (`1fe70cdd5`): nothing blocking, two non-blocking, both fixed. The second restart comparison in `manual-runner.functional` still started the runner before its read. `media.md` said an unknown upload can only be checked, but one with no known ID waits for the operator's answer.

- **Before round 3.** Read every stop, start and run comparison in `manual-runner.functional`: both comparisons now read while the runner is stopped. Checked the `media.md` sentence against `isCheckable` and the "Apply attachment confirmation" requirement.

- **Round 3** (`26da460e3`): no findings. CI on it found one: `run-media-pg.cjs` still named the deleted `media-executor` suite. Searched for the name of every file this change deletes outside plans and timing data: nothing else names one.

- **Round 4** (`02bfc8463`): nothing blocking. It expected the copied-helper list to conflict with #1758. Merging `main` after that kept both removals, and adds only #1758's fix of a preview test's timing (#1749).

- **CI on `8f00687cf`** found one more case of the runner's file work moving a round's revision, in `manual-runner.functional`: a refused recovery named the older revision. It now goes through the helper that reads the revision again. Searched every functional test's `expected_run_revision`: each other one is sent to a round not yet started, or with no runner process.

- **Round 5** (`143229df0`): nothing blocking. One more count in the same file could include a file the runner sends after a round settles. It now counts only the chosen attachment.

## PR-O derivation (task 14.1)

BI-032, BI-040 and BI-077 are archived, so nothing else holds the requirements this change touches. It writes four deltas: the two the design gave it, and the two read-level rows it had left to PR-Z.

- **Goes.** `api/read-level.ts` with its 29 levels, `READ_LEVEL` and its header, every browser fallback for a field an older server left out, the `inventory` model selection with its saved values, and the synthetic lead's older checkpoint shapes.

- **The rule for each optional field (D9).** It becomes required when the server sends it in every read and its absence could only mean an older server or a lower read level.

  - **Required now.**
    - Agents: a catalogue's `read_underway`, and a session list's `paused_batch_ids`.
    - Sessions: `continuation` on a listed session, a group's lot and a history attempt, and `stream_cursor` on a history and on batch activity.
    - History entries: an observation's `authorship`, a proposal's `cited_observations`, and a revision's `revision_source` and `change_kinds`.
    - Header and inbox: `batch_steps` with its `match_work`, and `possible_duplicates`.
    - Runs: `approved_at`, `capability`, and an operation's `part_label` and `location_label`.
    - Processing and files: a job's `can_cancel`, and deleted evidence's `removed_versions`.
  - **Optional still, as absence says something.** A Processing job's `continuation` (the job has no session), the attention read's `match_work`, the connection's write fields (the app isn't set up yet) and every flag sent only when true.
  - **Optional still, as the plan decides.** `supported_effects`, `part_outputs`, `part_attachments` and a preview's `attachments`, `evidence` and `media_inputs_sha256`. No read level withheld them.
  - **Optional still, as no server sends them yet.** The fields BI-028 added ahead of use, such as a batch's `paused` and a decision's `settings_revision`. Their comments said an older server left them out, and now say they aren't sent yet.

- **Issues.** An interrupted job's card no longer advises a new attempt when it has no continuation, which fixes [#544](https://github.com/MitchReyno/InvenTree-Importer/issues/544). [#1336](https://github.com/MitchReyno/InvenTree-Importer/issues/1336) asked for some fields to get a read level. There are none now, and D9 accepts that an older tab must reload, so it closes as not planned.

- **Open tabs.** The settings write loses a field, so the client write level moves to 20. A tab open from before refuses reads that hold fields it doesn't know until it reloads (D9).

- **Wipe.** None. Migration `0131` removes only the `inventory` key from the saved step models.

- **Fixtures.** Shared builders fill what the server always sends. A session's continuation comes from `CONTINUATION_VECTORS`, which the server's own rule checks. That showed two fixtures pairing a running attempt with a queued session, which are corrected, and one real pair with no vector, which is added.

### Before round 1

- **Producers.** Read the server code behind each field made required. Each is set on every path its read returns, so no reply can fail the browser's check.

- **Siblings.** Searched the repository for the header, the constant, the deleted files, each fallback and "older server". Searched the main specs for the behaviour too, which found the two extra deltas. No open task in another plan tells someone to add a read level.

- **Migration.** Ran it on a row with an Inventory model beside another step's, which keeps its revision and its other columns. With the statement taken out, the test fails.

- **Tried to break it.** A Processing job with no session, a history's older page, a batch with no agents, a cancelled session that still holds its slot, and the feature tests that run on a `legacy` server. Those pass unchanged, though one of their files now gives the activity read its `stream_cursor`.

- **Accepted.** A tab rolled back to a server older than these fields refuses the reads that lack them (D9).

- **Round 1** (Opus 5.6, `21919edf7`): no fault in the product code. Two red checks and five smaller points, all fixed.
  - An archived note still held a `TODO` for #544, which the closing check refuses. `main` also had a link to a plan that has since been archived.
  - **Two more fields are required:** a failure summary's `failed_at` and the connection target's `kind`. The server always sends both. My search had gone by the read levels, and no level ever held these two.
  - **A second trim of the same kind is gone:** the connection reads left `root_responded` out unless the request sent `x-intake-health-format: 2`, for older clients. The field stays optional, as there is none before the first probe.
  - Comments, a test name and two guides that still spoke of older reads, and three deleted-file fixtures with no version.

### Before round 2

- **Siblings.** Searched all code and guides for any other request header or comment that serves an older client, browser, tab or build. What is left is the write level, the history header and the raw-output limit, which bounds stored rows.

- **`failed_at` and `kind`.** Followed each to its one producer and each of its branches, including a target that isn't configured or hasn't been probed.

- **Round 2** (`ca1e7c828`): nothing blocking. Nine fixtures that a cast or an untyped mock hid now carry the required fields. A comment gave the wrong reason for the connection's write fields being absent: a running app always sends them, as `none` when nothing can be written. They are absent only from the answer of an app that isn't set up (`header/routes.ts`), so they stay optional.

### Before round 3

- Read every place that builds a connection answer, and checked each corrected fixture against the contract. Only a comment, notes and fixtures change.

- **Round 3** (`57c5ca0b9`): one blocking, which CI on `ca1e7c828` found too. A hand-written run in `stage-effects-plan.test.ts` had no `approved_at` or `capability`, and a wider run of the contract tests found two more such fixtures. One fixture also gave the wrong `can_cancel` for three states. All fixed.

- **Round 4** (`fc2a36e79`): one blocking, the same kind again, in `sessions.notices.contract.test.ts`. Three rounds had each found a hand-written reply that a search missed, so the full contracts and frontend suites now run in CI on the draft, by starting `ci.yml` on the branch, before another round.

- **Full CI on the draft** (`55f3da387`): every suite passed but one, so no incomplete reply is left. The stale-lots sequence test failed on a random seed. The same replay fails on `main`, so it is pre-existing, and is filed as [#1801](https://github.com/MitchReyno/InvenTree-Importer/issues/1801).

### Before round 5

- Merged `main` and searched the result for read levels: none. The tests where both sides changed the same file pass.

- **Round 5** (`a14f59049`): nothing blocking. Task 14.4 said the three `legacy`-mode files were unchanged. Their `legacy` tests are, but another test in `App.restore-boundary.feature.test.tsx` lost its health-format branch and gained `stream_cursor`, so the task now says tests.

## PR-Z: specs and archive (2027-01-02)

The plan let PR-Z start a deferred row only once every holder was archived. BI-005, BI-028, BI-034 and `revalidate-stale-lots-in-session` were not, and BI-034 has most of its work ahead. Mitch chose to finish now and correct their deltas as well. Each of the four has a note saying what changed. BI-034 must also choose its manifest revisions again from `/7`.

One line per deferred requirement:

| Requirement                                                                              | Active holder                      | Outcome                                                                               |
| ---------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------- |
| `processing-stage-pipeline` "Examine stage and parallel successors"                      | None                               | MODIFIED                                                                              |
| `processing-agent-sessions` "Session tool boundary"                                      | None                               | Already resolved                                                                      |
| `processing-agent-sessions` "Waiting does not hold capacity"                             | None                               | Already resolved                                                                      |
| `processing-agent-sessions` "Instructions describe the VM web tools"                     | None                               | Already resolved                                                                      |
| `shared-vm-execution` "Scoped guest execution and tool access"                           | None                               | Already resolved                                                                      |
| `shared-vm-execution` "Host sessions keep no built-in tools"                             | None                               | Already resolved                                                                      |
| `development-launcher` "Processing switches select the profile"                          | None                               | Already resolved: the drain is named only as a refused setting                        |
| `processing-coordination` "Purpose"                                                      | None                               | Already resolved                                                                      |
| `processing-coordination` "Processing job and attempt identity"                          | `revalidate-stale-lots-in-session` | MODIFIED, in its delta too                                                            |
| `processing-stage-pipeline` "Selective rework from answers and edits"                    | `revalidate-stale-lots-in-session` | MODIFIED, in its delta too                                                            |
| `review-records` "Agent values fill records by their outcome"                            | None                               | MODIFIED                                                                              |
| `approval-preparation` "Doubtful values block approval"                                  | None                               | MODIFIED                                                                              |
| `processing-lot-forming` "Agent-attributed lot writes stay within draft authority"       | None                               | MODIFIED                                                                              |
| `provider-runtime` "Provider default sealed at queue time"                               | None                               | MODIFIED                                                                              |
| `app-settings` "Credential changes held until the page saves"                            | None                               | Already resolved                                                                      |
| `processing-agent-sessions` "VM turns carry their raw output"                            | None                               | MODIFIED                                                                              |
| `processing-agent-sessions` "Provider credentials never enter raw output"                | None                               | MODIFIED                                                                              |
| `processing-agent-sessions` "Outcome reports reach the agent through the host response"  | BI-034                             | Not in main; its delta corrected                                                      |
| `processing-agent-sessions` "A turn without a free VM connection goes back to the queue" | BI-034                             | MODIFIED, in its delta too                                                            |
| `processing-agent-sessions` "A `/6` proposal with a superseded source is stored stale"   | BI-034                             | Not in main; taken out of its delta, as its plan asked                                |
| `shared-vm-execution` "Guests advertise a cumulative manifest revision"                  | BI-034                             | Not in main; its delta corrected, with the other `/6` and plain-route scenarios there |
| `shared-vm-execution` "API keys kept in the guest"                                       | None                               | MODIFIED                                                                              |
| `inventory-target-protection` "Target effect capability gating"                          | BI-005                             | MODIFIED, in its delta too                                                            |
| `inventory-target-protection` "Target semantic read allowlist"                           | BI-005                             | MODIFIED, in its delta too                                                            |
| `apply-execution` "Apply unknown outcomes block further creates"                         | BI-005                             | MODIFIED, in its delta too                                                            |
| `processing-agent-sessions` "Resume idle sessions for pending input"                     | None                               | Already resolved                                                                      |
| `live-updates` "Live client reconciliation and polling fallback"                         | BI-028                             | Main never had it; its delta corrected                                                |
| `processing-agent-sessions` "Synthetic sessions run only on the host"                    | None                               | Already resolved: the plain offer is one it refuses                                   |
| `processing-agent-sessions` "Host sessions run under the host stage profile"             | None                               | Already resolved: the retired profiles are ones it refuses                            |

- **Main had moved on.** #1664 reworded two header rules after this change's delta was written. "The summary names what needs attention" keeps main's text, so its block is dropped. "An idle summary needs proof" is main's text with only the lane flag's removal.
- **Whole-spec search.** Searched every main spec, outside the blocks written here, for the removed versions, profiles, routes, plans, steps and settings. What is left names them only as refused or retired, or is a different "legacy" (the Python importer, old links, sessions from before the admission policy).
- **Task 3.4** had been done: #1175 records the gates and the deployment smoke. Only its box was open.

Delivered by #1144 (PR-A), #1155 (PR-H), #1158 (PR-M), #1175 (PR-C), #1291 (PR-B), #1367 (PR-E), #1395 (PR-F), #1451 (PR-G), #1579 (PR-I), #1623 (PR-J), #1655 (PR-D), #1670 (PR-K), #1757 (PR-L) and #1784 (PR-O).

### Before round 1

- **Each reworded scenario against the code.** "Re-queue a stage" was wrong as first written: Start fresh can't replace a lead that waits for an answer (`REPLACEABLE_STATES`). It now starts from an interrupted one, which is still live, so both it and its question are superseded. "No default saved" now names a failed lead for the same reason. The capability lists match `CAPABILITY_GATES`, and a removed version is refused like an unknown one (`effects-capability.test.ts`).
- **The sync.** Compared every main requirement before and after: each of the 56 modified ones equals its delta, the 3 removed are gone, and no other requirement changed.
- **Syncs still to come.** The overlap check finds no conflict for BI-005, BI-028 or BI-034. `revalidate-stale-lots-in-session` and `keep-match-lots-answerable` both change "A lot waits until it is matched without its stale amendment", which was so before this PR and is theirs to order.

### Round 1

Claude Opus 5.6 on `10ab33bd7`: nothing blocking, two minor, both introduced here and fixed. "Estimated count only" said the quantity was unset, which is another mode than the `inherit` it reads. BI-034's proposal, design and `.openspec.yaml` still planned the dropped `/6` work. It also saw that two main requirements predate #1645 about a lot staying in its group; `revalidate-stale-lots-in-session` is active and already holds that text.

### Round 2

Claude Opus 5.6 on `0d17354e5`: nothing blocking, two nitpicks in BI-034's plan, both fixed. It still counted four parts after one was removed (introduced here), and its open items still listed #386, closed by #1451 (pre-existing).

## Open items

- [#1756](https://github.com/MitchReyno/InvenTree-Importer/issues/1756) (Pre-existing): only tests run effects plan `/4` now, so each executor change still keeps two versions right.

- [#1656](https://github.com/MitchReyno/InvenTree-Importer/issues/1656) (Pre-existing): a sign-in imported from an older image can't be deleted once it is replaced.

- [#1447](https://github.com/MitchReyno/InvenTree-Importer/issues/1447) (Introduced): Records reads four catalogue fields that nothing fills. Which of them typed outputs should carry is a product choice, so this change leaves them.

- [#1446](https://github.com/MitchReyno/InvenTree-Importer/issues/1446) (Pre-existing): the synthetic lead can leave a lot with no identity after an Undo.

- [#1455](https://github.com/MitchReyno/InvenTree-Importer/issues/1455) (Pre-existing): most preparation and approval tests run without Match.
