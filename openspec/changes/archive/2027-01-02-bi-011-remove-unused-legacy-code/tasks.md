# Implementation and delivery tasks

## Plan context

- Change name: `bi-011-remove-unused-legacy-code` (appears in every delivering branch and commit/PR subject).
- Related changes: BI-077, BI-042, BI-043, BI-071, BI-040, BI-032, BI-034, BI-078, BI-079, BI-081 and BI-031 task 9; see the [proposal](proposal.md#change-identity-and-linked-items) and the design's "Effect on other changes".
- Artifacts: [proposal](proposal.md), [design](design.md), delta specs under `specs/`, [notes](notes.md).
- Reuse decision: deletion in the existing stack; no package added.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

Each delivery task gives the outcome, prerequisites, the design's invariants and traps that apply, spec obligations and wipe scope. It does not list readers, tests, docs or lines: the first box of every task derives them (design, "Derived, not planned"):

> **Derive.** Confirm the prerequisites. Re-run the spec search for the family (main specs and active deltas, by version, profile, stage and behaviour) and re-read this task's deltas against `main`. Derive the readers with the design's tools: trial removal and every package's typecheck; searches by field, type, table, column and enclosing schema; presence and absence tests on each changed field; grants, `ifRelation` blocks, row locks, foreign keys, CHECKs, triggers, functions and `table-ownership.json`; frontend producers; regenerated contracts compared with the base through BI-034's effective write-contract projection, `ErrorDto` included, moving `CLIENT_LEVEL` on any difference (design D9); the fast suite and the integration and functional files that reach each changed file. Record each hit and its disposition (remove, rewrite, keep and why) in `notes.md`, classifying each failing test as dedicated, mixed (keep the current part and refusal controls) or pinning (rewrite with independent expectations). Stop and return to design on any stop condition in "Derived, not planned".

A RED test must fail before the change. A test that already passes is a characterisation test and is named as one.

## Task map and dependencies

| Task | Type             | Outcome                                                                           | Prerequisites                                                        |
| ---- | ---------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 1    | Refactor         | One outdated rule per guest protocol family (delivered as #1144)                  | None                                                                 |
| 2    | Removal          | Dead tables, CHECK values, the lane flag, test-only versions, unreachable wording | None                                                                 |
| 3    | Removal          | `legacy` evidence format; the lane offer joins the family rule                    | Task 1 merged                                                        |
| 4    | Removal          | VM credential import and rollback; settings rollback columns                      | BI-040 task 11.1 and #1138 merged                                    |
| 5    | Removal          | Frontend reads of `/6` work; the Start request without `inventory`                | BI-077 PR-D merged                                                   |
| 6    | Removal          | Every plain lane and its VM test support                                          | BI-077 PR-D merged                                                   |
| 7    | Removal          | `/6` input, proposals, profiles, branches and the test-only `bridge` route        | Tasks 5 and 6 merged                                                 |
| 8    | Removal          | Review and media-input version forks                                              | None                                                                 |
| 9    | Removal          | Capture snapshot byte-keeping omissions                                           | #1138 merged                                                         |
| 10   | Removal          | Pre-intent capture change kinds                                                   | Task 9 merged                                                        |
| 11   | Removal          | Effects cutover and activation; unconditional claim grants                        | BI-042 PR-Z merged                                                   |
| 12   | Removal          | Effects plans before `/4`; one deployment per target                              | Task 11 merged                                                       |
| 13   | Removal          | `documentary-crop/1`                                                              | None                                                                 |
| 14   | Removal          | Read levels, older-server fallbacks, the Inventory model selection                | BI-032 and BI-040 synced; BI-077 PR-D merged                         |
| 15   | Sync and archive | Deferred deltas resolved, specs synced, change archived                           | Every other PR merged; every holder archived (task 15 prerequisites) |

## PR delivery map

| Bundle | Outcome                                                | Tasks | Why this boundary                        | Prerequisites                                                     | Base, branch and subject                                                                                                                                                    | Gates beyond the common ones                       |
| ------ | ------------------------------------------------------ | ----- | ---------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| PR-A   | Guest greeting lists replaced by one rule per family   | 1     | Delivered first                          | None                                                              | `main`; `refactor/bi-011-outdated-guest-rule`                                                                                                                               | As in #1144                                        |
| PR-B   | Dead state and wording                                 | 2     | Nothing writes any of it; can start now  | None                                                              | `main`; `refactor/bi-011-remove-unused-legacy-code-dead-state`; `refactor(bi-011-remove-unused-legacy-code): drop tables and reads nothing writes`                          | Migration test; restricted-role lane lock test     |
| PR-C   | Evidence format and lane offer by rule                 | 3     | Same seam as PR-A                        | PR-A merged                                                       | `main`; `refactor/bi-011-remove-unused-legacy-code-vm-guards`; `refactor(bi-011-remove-unused-legacy-code): refuse outdated evidence and lane offers by rule`               | `pnpm test:deployment:smoke`                       |
| PR-D   | Credential import, rollback, settings rollback columns | 4     | Waits for BI-040's own use               | BI-040 task 11.1, #1138                                           | `main`; `refactor/bi-011-remove-unused-legacy-code-credential-rollback`; `refactor(bi-011-remove-unused-legacy-code): remove the pre-BI-040 credential import and rollback` | Settings and credential files                      |
| PR-E   | Frontend without `/6`                                  | 5     | Lets PR-G narrow contracts               | BI-077 PR-D                                                       | `main`; `refactor/bi-011-remove-unused-legacy-code-frontend-6`; `refactor(bi-011-remove-unused-legacy-code): remove the Inventory step and earlier proposal views`          | Frontend checks                                    |
| PR-F   | Plain lanes                                            | 6     | VM-specific and large                    | BI-077 PR-D                                                       | `main`; `refactor/bi-011-remove-unused-legacy-code-plain-route`; `refactor(bi-011-remove-unused-legacy-code): remove plain lanes`                                           | `pnpm test:deployment:smoke`                       |
| PR-G   | The `/6` pipeline                                      | 7     | Where `/6` leaves server and contracts   | PR-E, PR-F                                                        | `main`; `refactor/bi-011-remove-unused-legacy-code-input-6`; `refactor(bi-011-remove-unused-legacy-code): remove the /6 pipeline`                                           | Migration test; known-issue rechecks               |
| PR-H   | Review and media-input forks                           | 8     | Review and media only; can start now     | None                                                              | `main`; `refactor/bi-011-remove-unused-legacy-code-review-bytes`; `refactor(bi-011-remove-unused-legacy-code): give review and media documents one version`                 | Review and preparation files                       |
| PR-I   | Capture snapshot omissions                             | 9     | Same files as #1138                      | #1138                                                             | `main`; `refactor/bi-011-remove-unused-legacy-code-capture-bytes`; `refactor(bi-011-remove-unused-legacy-code): always write capture snapshot fields`                       | Capture files                                      |
| PR-J   | Pre-intent change kinds                                | 10    | Capture only, small                      | PR-I                                                              | `main`; `refactor/bi-011-remove-unused-legacy-code-change-kinds`; `refactor(bi-011-remove-unused-legacy-code): remove the pre-intent capture change kinds`                  | Capture files                                      |
| PR-K   | Cutover machinery                                      | 11    | Mostly tests; schema and grants          | BI-042 PR-Z                                                       | `main`; `refactor/bi-011-remove-unused-legacy-code-cutover`; `refactor(bi-011-remove-unused-legacy-code): remove the effects cutover and activation`                        | Restricted-role designation test                   |
| PR-L   | Effects before `/4`                                    | 12    | Large fixture move                       | PR-K                                                              | `main`; `refactor/bi-011-remove-unused-legacy-code-effects`; `refactor(bi-011-remove-unused-legacy-code): keep only effects plan 4 and later`                               | Apply flows on `/4`; migration test                |
| PR-M   | `documentary-crop/1`                                   | 13    | Decoder and contracts; can start now     | None                                                              | `main`; `refactor/bi-011-remove-unused-legacy-code-crop-recipe`; `refactor(bi-011-remove-unused-legacy-code): remove the unproduced crop recipe`                            | Decoder tests                                      |
| PR-O   | Read levels and Inventory selection                    | 14    | Waits for two syncs and BI-077's cutover | BI-032 and BI-040 synced; BI-077 PR-D                             | `main`; `refactor/bi-011-remove-unused-legacy-code-read-levels`; `refactor(bi-011-remove-unused-legacy-code): remove read-level negotiation`                                | Bootstrap and live feature tests                   |
| PR-Z   | Sync and archive                                       | 15    | Closes the change                        | Every other bundle; every holder archived (task 15 prerequisites) | `main`; `docs/bi-011-remove-unused-legacy-code-archive`; `docs(bi-011-remove-unused-legacy-code): sync specs and archive`                                                   | Overlap check, strict validation, no unchecked box |

There is no PR-N: Mitch kept `documentary-rotated-region/1` (Q7).

Common gates for every delivery PR: `pnpm test`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`, `pnpm docs:check`, `pnpm contracts:check` when contracts change, the frontend typecheck, lint, tests and build when the frontend changes, the PostgreSQL and functional files the derivation names through `pnpm db:intake test:files` (full tiers in CI), the identifier `git grep` and the derivation record in the PR body, impact analysis before each commit, local review rounds, CI green.

## 1. One outdated rule per guest protocol family

- PR delivery: PR-A ([#1144](https://github.com/MitchReyno/InvenTree-Importer/pull/1144)).

- Outcome: `guest-services.ts` replaces the per-version greeting lists; an earlier greeting in a family reports that service outdated.

- [x] 1.1 #1144 merged into `main` (`b6864d47`).

## 2. Dead tables, values, the lane flag and unreachable wording

- PR delivery: PR-B. Prerequisites: none. Wipe: design, "Wipe scope per PR".

- Outcome: `processing_dependency` and its order function, `research_receipt`, the three drain tables, `processing_lane.attempt_id` and `lane_occupied` are gone; the CHECKs drop `reading`, `identifying` and the six fixture and earlier profiles, whose rows are deleted first; tests that only exercise test-only versions go; the `batches` fallback goes.

- Invariants: the lane row stays the actor's start, cancel and Start fresh lock; `occupies_lane` comes only from slots in the target context (design state table, D6).

- Traps: design "Known traps", PR-B.

- Spec obligations: the five PR-B deltas; any new hit in another change's delta goes in `notes.md` as a new row of the design's "Deferred spec deltas", which only PR-Z resolves.

- RED: a contract test that the header and Processing reads carry no `lane_occupied`, and a migration test that the tables, column and function are gone, with the profile and stage refusals. Characterisation: a restricted-role test that Start, Cancel and Start fresh still serialise per actor.

- [x] 2.1 Derive (see "Completion and commit ordering").

- [x] 2.2 RED tests and the characterisation test.

- [x] 2.3 Migration: delete the retired profile rows, then narrow both CHECKs; drop the tables, column and function; replace the lane grant and add its trigger.

- [x] 2.4 Remove the reads, the field and the fallback, and the test-only version tests, keeping mixed tests' current parts and the required refusals.

- [x] 2.5 Update docs; run the common gates and the files the derivation names.

## 3. Outdated evidence format and lane offer by rule

- PR delivery: PR-C. Prerequisites: PR-A merged. Wipe: none.

- Outcome: release preparation and guest staging accept only `current`; an earlier `bench-lane/` offer is reported outdated by the family rule, which still returns its route (design D5).

- Traps: design "Known traps", PR-C.

- Spec obligations: the three PR-C deltas.

- RED: a paired-bridge test that a `legacy` preview is refused with no grant, and a guest staging test that a `legacy` envelope is refused before exposure; both pass a `legacy` reply today.

- [x] 3.1 Derive.

- [x] 3.2 RED tests; rewrite the delivery tests that used `legacy` onto `current`.

- [x] 3.3 Remove the legacy format and the lane constant; extend `guest-services.ts`.

- [x] 3.4 Update docs; run the common gates, the files the derivation names and the deployment smoke.

## 4. Credential import, rollback and settings rollback columns

- PR delivery: PR-D. Prerequisites: BI-040 merged through task 11.1, #1138 merged.

- Outcome: the guest neither imports pre-version stores nor rebuilds the older layout; the settings save writes no rollback columns, and their grants go.

- Spec obligations: the `shared-vm-execution` "Status reads never change the guest" delta ("Older image after an upgrade"); the PR-D checks in the design's "Unaffected hits".

- Wipe: none in the database. A guest whose credentials were never moved into versioned stores needs a new sign-in after `pnpm vm:setup` (PR body); one already imported keeps it.

- [x] 4.1 Derive; confirm BI-040 task 11.1 is done.

- [x] 4.2 RED: a store from an older image is opened as a fresh store, not imported.

- [x] 4.3 Remove import, rollback and the columns with their grants and migration.

- [x] 4.4 Run the common gates and the files the derivation names.

## 5. Frontend without `/6`

- PR delivery: PR-E. Prerequisites: BI-077 PR-D merged and its wipe run. Wipe: none.

- Outcome: no Inventory step, drawer, Locations ask box, header Inventory row or `/5`–`/6` proposal display; the Start request no longer sends `inventory` and keeps its retry key. Contracts keep the types until PR-G; the Inventory model picker stays until PR-O.

- Traps: design "Known traps", PR-E.

- Spec obligations: the seven PR-E deltas. An old `/processing/inventory` link lands on the batch's default step.

- [x] 5.1 Derive.

- [x] 5.2 RED: the Start command test expecting `['research', 'images']`; feature tests expecting no Inventory row or step.

- [x] 5.3 Remove; run the common gates and frontend checks.

## 6. Plain lanes

- PR delivery: PR-F. Prerequisites: BI-077 PR-D merged (it retires the synthetic bridge). Wipe: none.

- Outcome: no plain lane can be offered or admitted: the coordinator, guest and relay keep only tool lanes, and the VM test support runs on the tool route.

- Spec obligations: `development-launcher` "Launcher brings up the VM, tunnels and relays" (delta written); any new hit in another change's delta goes in `notes.md` as a new row of the design's "Deferred spec deltas", which only PR-Z resolves.

- Risks: draft #576 edits the same test support; whichever lands second rebases.

- [x] 6.1 Derive.

- [x] 6.2 Move the VM test support to the tool route.

- [x] 6.3 RED: a plain lane offer is refused; remove the route.

- [x] 6.4 Update docs; run the common gates and the deployment smoke.

## 7. The `/6` pipeline

- PR delivery: PR-G. Prerequisites: PR-E and PR-F merged.

- Outcome: no `bench-intake-input/6`, no proposal `/1` default, `/5` or `/6`, no `native-agent/2` or `shared-vm-agent/1`, no Inventory stage, no test-only `bridge` route; `processingFixture` seals `/7`, and `manualFixture` runs without a Processing profile unless a test asks for Match ([#1455](https://github.com/MitchReyno/InvenTree-Importer/issues/1455)).

- Invariants: D6's PR-G row.

- Traps: design "Known traps", PR-G. The frontend no longer reads `pipeline`, `match_batches` or `steps.inventory`. Its `/5` fixtures (`RecordsProof.tsx`), the `inventory` entry in `activity-words.ts` and the bridge-route fixtures (`App.restore-boundary.feature.test.tsx`, `BatchRevision.test.tsx`, the end-to-end server) go with the types and the route, and so do the `native-agent/2` fixtures in `ProcessingWorkspace.session-page.test.tsx` and `ProcessingProof.tsx`. `VM_PROFILES` in `worker-profiles.ts` keeps `shared-vm-agent/1` until then, so a host worker never claims a retained one.

- Spec obligations: the ten PR-G deltas; any new hit in another change's delta goes in `notes.md` as a new row of the design's "Deferred spec deltas", which only PR-Z resolves. Known issues: recheck #386, #411, #412, #1043 and #1165 on `/7` (`Fixes #n` where `/6` was the only path), and #393, #394, #410 and #506.

- Wipe: batches, the two profile rows.

- [x] 7.1 Derive.

- [x] 7.2 RED: Start with `['research', 'inventory']` answers 400 `invalid_request` with no jobs; a proposal without `schema_version` is refused, not read as `/1`; the migration refuses each D6 case.

- [x] 7.3 Remove the contracts, server branches, Inventory stage and `bridge` route; migration; regenerate contracts and move the client write level if the effective write-contract projection differs.

- [x] 7.4 Recheck the known issues; update docs; run the common gates and the files the derivation names.

## 8. Review and media-input forks

- PR delivery: PR-H. Prerequisites: none. Wipe: batches.

- Outcome: each review and media-input document has one version (design D2): lot and Part facts, the review subject (always wrapped), the selection, and the media input manifest (`media-inputs/3`). Processing refuses a Part attachment by its destination only (D4).

- Invariants: D2's table and its meaningful absence (`locationDraft` stays optional); the fact digest dismissals key on keeps its meaning; a Part attachment is still refused.

- Traps: design "Known traps", PR-H, and D6 (nothing refuses an older document at startup; the PR body names the wipe).

- Spec obligations: none expected. The derivation confirms `approval-preparation`'s byte-identical facts and fact-digest dismissals still hold.

- Write level: **no move** (design D9, derived by trial on 2026-12-23). Removing `media-inputs/1` and `/2` from `MediaInputManifest` leaves `contracts/generated/openapi.json` identical, so the effective write-contract projection (`ErrorDto` included) is unchanged; the review fact, subject and selection versions are not in contracts. If the PR's own comparison shows any projection difference, that is a stop condition.

- RED: document-bytes tests whose expected values are built independently of `materialize` (absent parts written, the subject always wrapped); a selected media input with no relevant context written as `/3` with empty context. Both fail today. The existing Part-attachment refusal test keeps passing.

- Starting points for the derivation: the producers in `review/model.ts` and `media/inputs.service.ts`, the schemas in `contracts/src/media.ts`, and every reader of the review, selection and manifest bytes, by content and by digest.

- [x] 8.1 Derive, including the presence search on every field D2 makes required.

- [x] 8.2 RED tests.

- [x] 8.3 Remove the forks and the older manifest schemas; regenerate contracts and confirm `openapi.json` is unchanged; rewrite pinning and mixed tests.

- [x] 8.4 Update docs; run the common gates and the files the derivation names.

## 9. Capture snapshot fields

- PR delivery: PR-I. Prerequisites: #1138 merged. Wipe: batches.

- Outcome: the snapshot writes every field it omitted only to keep older bytes; `capture/README.md` drops the "legacy bytes" rule.

- Invariants and traps: D2's meaningful absence (Part `location`, `lot.excluded`, undefined estimates).

- [x] 9.1 Derive, including the presence search on every field.

- [x] 9.2 RED: an empty batch's snapshot carries each field; an untouched agent-created lot, an operator edit and an explicit clear stay distinct.

- [x] 9.3 Write the fields; tighten the contract; update the README; run the common gates.

## 10. Pre-intent capture change kinds

- PR delivery: PR-J. Prerequisites: PR-I merged. Wipe: batches.

- Outcome: the `settings` and `defaults` capture change kinds go, with the batch-wide default quantity, the one field they write that has no other writer. The batch-level `capture_context` row stays (Q8).

- Spec obligations: `capture-records` "Capture selection modes and history" (delta written).

- Traps: design D7.

- [x] 10.1 Derive; map each field of both kinds to its current writer.

- [x] 10.2 RED: an edit of kind `settings` is refused as an unknown kind. Move test callers to the current writers; remove the kinds and the default quantity.

- [x] 10.3 Run the common gates.

## 11. Effects cutover and activation

- PR delivery: PR-K. Prerequisites: BI-042 PR-Z merged. Wipe: none; the migration drops the cutover tables.

- Outcome: no cutover, switch, run retirement, activation, retained-deployment or bind code; the claim grants are unconditional; the external activation gate stays. Fixes #1250, #626, #679, #681, #682, #683 and #746, whose causes go with the switch, the bind and the activation command.

- Invariants and traps: design D8.

- Spec obligations: writes the "Apply single physical writer" delta and the two `inventory-target-protection` ones for the owned origin; any new hit in another change's delta goes in `notes.md` as a new row of the design's "Deferred spec deltas", which only PR-Z resolves.

- [x] 11.1 Derive; separate the switch activation from the external activation gate; decide the read-only verification entry.

- [x] 11.2 RED: with the cutover table dropped, designation and claim reads fail under the restricted roles while the grants are conditional. Move the grants.

- [x] 11.3 Remove the machinery; migration in D8's drop order; write the delta; run the common gates.

## 12. Effects plans before `/4`

- PR delivery: PR-L. Prerequisites: PR-K merged.

- Outcome: only effects plan `/4` and later; no `bench-stock-plan/1`, `bench-media-plan/1`, `owned-fake-stock/1` or `owned-fake-media/1` paths; `manualFixture` defaults to `/5`, the version the app deploys; the stock and media plans' journal tables are dropped; one deployment per target and origin.

- Invariants and traps: design D8 and D6's PR-L row.

- Spec obligations: writes the deltas the design lists for PR-L, as no other change holds them; any new hit in another change's delta goes in `notes.md` as a new row of the design's "Deferred spec deltas", which only PR-Z resolves.

- Wipe: design, "Wipe scope per PR"; the developer starts a fresh mock namespace.

- [x] 12.1 Derive.

- [x] 12.2 RED: decoding a `bench-effects-plan/3` is refused; a `/3` plus `/4` pair migrates to one survivor with claims and origin bindings intact.

- [x] 12.3 Move fixtures to `/5`, or `/4` where a test needs it; remove the versions, plans and capabilities; migration; regenerate contracts; run the common gates.

## 13. `documentary-crop/1`

- PR delivery: PR-M. Prerequisites: none. Wipe: batches.

- Outcome: `documentary-crop/1` is gone from the contracts (`LegacyMediaRecipe` and every union that embeds it), the bounds helper and the decoder. `documentary-rotated-region/1` and `bench-intake-view/1` stay (Q7; question figures).

- Invariants: every schema that embeds the recipe unions narrows with it.

- Write level: **moves** (design D9, derived by trial on 2026-12-23). The narrowing reaches `MediaEdit` and `MediaSnapshot` on `POST /api/v1/batches/{batchId}/media/commands` and `MediaReceipt` on `POST /api/v1/batches/{batchId}/media/originals`. Bump `CLIENT_LEVEL` in `contracts/src/client-level.ts`; its readers and tests (`client-policy.ts`, `intake-server/src/api/client-level.ts`, `intake-server/tests/support/client-level.ts`, `frontend/src/test/fake-intake.ts`, `contracts/src/client*.integration.test.ts`, `intake-server/src/api/server.integration.test.ts`) use it symbolically. Append a ledger entry if BI-034's `contracts/tests/fixtures/client-write-levels.json` has landed. The PR body names the bump.

- Traps: design "Known traps", PR-M (270000 millidegrees; refusal at the decoder protocol).

- Spec obligations: `capture-media` "Media full-resolution crop source" describes the recipe's quarter-turn sizing without naming it (delta written).

- RED: `MediaRecipe` and `MediaDerivedRecipe` reject `documentary-crop/1`, and the decoder protocol rejects it as input; both accept it today. Tests that need a quarter-turn crop move to a rotated region with the same content, size and orientation.

- Starting points for the derivation: trial removal of `LegacyMediaRecipe` with every package's typecheck; every schema that embeds `MediaRecipe` or `MediaDerivedRecipe`; the `derive` command, media projection and worker, the decoder runner and protocol.

- [x] 13.1 Derive, including every enclosing schema and the decoder's input validation.

- [x] 13.2 RED tests.

- [x] 13.3 Remove the recipe, its decoder path and bounds branch; move the tests; regenerate contracts; confirm the `openapi.json` difference matches the one above and bump `CLIENT_LEVEL`.

- [x] 13.4 Update docs; run the common gates, the decoder tests and the media files the derivation names.

## 14. Read levels, older-server fallbacks and the Inventory model selection

- PR delivery: PR-O. Prerequisites: BI-032 and BI-040 synced; BI-077 PR-D merged. Wipe: none.

- Outcome: no read-level negotiation; fields that an older server or a read level withheld become required; no older-server fallback; no Inventory model selection, and the migration strips the key from stored selections. The synthetic lead reads only its current checkpoint shape (`readFrom` and `fromNote` always set, identity keys with their sources). The `legacy` server mode, `CLIENT_LEVEL`, the history handling and `update_required` stay (D9).

- Invariants: meaningful optional fields stay optional.

- Spec obligations: the four deltas PR-O writes (design, "Deltas a waiting PR writes at its start"); any new hit in another change's delta goes in `notes.md` as a new row of the design's "Deferred spec deltas", which only PR-Z resolves.

- [x] 14.1 Derive; classify every optional field the PR touches by D9's rule.

- [x] 14.2 RED: required-field contract tests; a settings migration test with an `inventory` selection saved.

- [x] 14.3 Remove; migration; write the deltas; regenerate contracts and move the write level on any projection difference.

- [x] 14.4 Run the common gates, with the `legacy`-mode tests in the three feature files unchanged.

## 15. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs, including every resolved deferred delta, are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: every other task is complete and every other PR bundle has merged; every holder of a "Deferred spec deltas" row is archived (known on 2026-12-23: BI-028, BI-029, BI-032, BI-034, BI-040, BI-042, BI-071, BI-072, BI-077 and `revalidate-stale-lots-in-session`, plus any found later), except BI-043 (Q5). None of them waits for BI-011's PR-Z.

- Verification: `pnpm openspec:overlap --change bi-011-remove-unused-legacy-code`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 15.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [x] 15.2 Resolve every row of the design's "Deferred spec deltas", including rows code PRs added to `notes.md`: confirm every holder is archived, derive the holders again, and record one of the four outcomes per requirement, with the whole-delta search and the stop conditions. Keep a table in `notes.md` with one line per requirement, its holders and its outcome. Only BI-043's accepted lag may stay open. Four holders were still active on 2027-01-02, and their own deltas were corrected with the main specs (see `notes.md`, "PR-Z").

- [x] 15.3 Run `pnpm openspec:overlap --change bi-011-remove-unused-legacy-code`, then sync the delta specs into the main specs.

- [x] 15.4 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
