# Design assessment

## Context and grounding

BI-011 deletes code, schema and wording that exist only for versions, rows or peers from before a change. Each part touches a different owner and most wait for a different change, so the complexity is in ordering, spec coverage and data, not in new mechanisms. Overall size XL, delivered as up to fourteen PRs of S to L after PR-A, plus the archive. Re-estimated after review round 1: PR-B M (the lane grant and more readers), PR-C S, PR-D S, PR-E M, PR-F L, PR-G L, PR-H M, PR-I S, PR-J S (M if Mitch chooses derivation, Q8), PR-K L, PR-L L, PR-M S, PR-N M or none (Q7), PR-O M (now with the Inventory model selection).


Owners touched: Processing and agents (`intake-server/src/processing`, `agents`), Review, Capture and media (`review`, `capture`, `media`), execution and operations (`execution`, `operations`, `dev`), `contracts`, `frontend`, `media-decoder`, `tooling/dev` and `tooling/deployment`. Evidence is in the [proposal](proposal.md#current-behavior-and-evidence); paths below are under `intake-server/src` unless another package is named.

## Goals and constraints

- Each family keeps its current version only; a test of a refusal stays wherever a spec requires that refusal.
- No backfill, dual read or compatibility shim (AGENTS.md "Database contents"). Rows a PR cannot read are named and wiped; configuration and unaffected rows stay; applied migrations keep their bytes; a new migration narrows the schema.
- External-effect guarantees stay: deleting a retired deployment row deletes the local record only. Real designated targets (`inventree-effects/1`) are untouched by every PR.
- No PR moves code another planned change deletes or rewrites in the same window (BI-077, BI-042, BI-071 and the BI-078 to BI-081 refactors).

## Decisions and alternatives

### D1. One PR per family, ordered by what it waits for

Each PR removes one family and is landable alone: it compiles, passes its tiers and leaves the specs true of the code, except for the effects lag Mitch accepted (D8, Q5). The table in the proposal gives the order; the PR delivery map in [tasks](tasks.md) gives branches and gates. PR-A is the delivered guest-protocol rule (#1144).

Rejected: one sweep PR after every prerequisite (waits for five changes, conflicts with every refactor), and grouping by package (a contract version and its server branches must go together or neither compiles).

The `/6` removal is three PRs so each stays reviewable and each compiles: PR-E stops the frontend reading `/6`-only fields while the contracts still carry them, PR-F removes the plain provider route BI-077 left (its test support is large and VM-specific), and PR-G then removes the contracts, Processing and agents branches.

### D2. One version per document, newest identifier, every field present

For the byte-keeping forks, the document keeps its newest version identifier and always carries every field, an absent part written as an empty array, `null` or `false` as its schema allows:

| Document                                  | Kept version                | Always present                                                                       |
| ----------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------ |
| Lot review facts (`review/model.ts:474-494`) | `manual-lot-review/3`    | `captureContext` (`[]`), `stageInputs`, `mediaDigest`, `supplierDraft` and `locationSource` (each `null` when absent; `locationSource` is `null` for a lot, batch or unresolved source). `locationDraft` stays present only when the lot uses a new-location draft (below) |
| Part review facts (`:453-462`)            | `manual-part-review/2`      | `captureContext` (`[]`), `mediaDigest` (`null`)                                       |
| Review subject (`retain`, `:298-347`)     | `manual-subject-review/3`   | Always wrapped, with empty `dispositions` and `predecessorLotIds`; the fact digest that dismissals key on is unchanged in meaning |
| Selection (`:690-707`)                    | `manual-selection/3`        | `records` (`{ locations: [], companies: [] }` when empty). The version no longer depends on media, which `/2` only signalled. The in-memory material keeps its shape |
| Media input manifest (`media/inputs.service.ts:243-255`, `contracts/src/media.ts:752-782`) | `media-inputs/3` | `context`, with empty `groups` and `evidenceNotes` when nothing is relevant (the schema has no `minItems`) |
| Capture snapshot (PR-I)                   | Unversioned snapshot fields | `settings_intent`, `setting_notes`, `reference_drafts`, `catalogue_drafts`, `creation_notices`, `group_locations`, forming fields, `retired`, `stock`, `evidence_observations`. Part `location` stays optional (below) |

The rule separates absence that only kept older bytes unchanged from absence that means something. Only the first kind becomes "always present". Two fields keep their meaningful absence:

- `locationDraft` in lot facts: `usesLocationDraft` (`review/runs.service.ts:59-66`) tests whether the key is present to decide which lots get a draft location at apply. A `null` value would add every lot.
- Part `location` in the snapshot: absent means "no assignment set or cleared" (`capture/capture.service.ts:189-191`). Processing reuses the Capture Part schema for its input subject (`contracts/src/processing.ts:67-71`, `stage-input.ts:18-20`) and strips the location on purpose (`withoutAssignedLocation`, `processing/model.ts:206-212`), so a required field would break that projection.

Each delivering PR re-runs the presence search (`' in '`, `hasOwnProperty`, `=== undefined` on the document's fields) before making a field required.

Keeping the newest identifier is valid because each newest version already admits every case (for `media-inputs/3`, the contract requires `context` and allows any destination). If implementation finds a newest schema that cannot express the empty case (for example a `minItems`), that PR bumps the family to a new version instead and records it in `notes.md`.

Rejected: bumping every family to a fresh version. It adds contract churn for no reader: the review documents are only digested, and after the wipe no row holds an older one.

### D3. Spec ordering: unreachable states, written and deferred deltas

The brief's search was run for every family (see "Spec dispositions"). Each hit is one of:

- **Delta here.** The requirement is in no other active change's delta. This change holds the MODIFIED or REMOVED block now, and PR-Z syncs it.
- **Deferred.** Another active change's delta holds the requirement. This change does not edit that change; the code removal may still land, because the requirement then describes a state no configuration reaches (no `/6` batch exists after BI-077's wipe). The one exception is effects (D8): PR-K and PR-L wait for BI-042 to sync, and the remaining holder, BI-043, drops `/1`–`/3` in its own rework (Q5), so the main spec trails the code until BI-043 syncs. PR-Z adds the delta once the holder has synced, or records that the holder dropped the text itself.
- **Unaffected,** with the reason.

Retired scenarios keep their headings and state the behaviour after the removal, because the validator refuses a MODIFIED block that drops a scenario (as in BI-069).

Holding these deltas has a cost: another change that later wants one of these requirements hits the overlap check and has to coordinate. That is accepted; the alternative of writing every delta at PR-Z would leave the plan without the behavioural contract the brief asks for.

### D4. What replaces the `media-inputs/2` signal

`/2` meant "contains a Part attachment and no context". Processing refuses such an input (`unsupported_processing_input`, `processing/model.ts:288-293`) by two tests: the version is not `/1` or `/3`, or any attachment is a `part_attachment`. The second test already covers every `/2`. PR-H keeps the destination test as the only rule and drops the version test. The Part-attachment refusal already has a test (`processing/model.session-capture-fields.test.ts:73-115`); the new RED case is a selected media input with no relevant context, which must now be written as `/3` with empty `groups` and `evidenceNotes` instead of `/1`. Review's own `unsupported_part_attachment` check (`review/selection.service.ts:110-118`) is unchanged.

Rejected: a new field marking Part attachments. The attachment's own `destination` already says it, so a second marker could disagree with it.

### D5. Outdated VM image guards: rule, not list

PR-C folds the lane offer's `bench-lane/1` constant (`lane-offers.ts:24-48`) into the family rule PR-A added (`guest-services.ts`), so an earlier `bench-lane/` offer reports the route outdated without naming a version. The rule must still return the offer's route, as `outdatedOfferRoute` does for `coordinator.ts:1092`.

It also stops accepting the `legacy` evidence format. The format is a header the tool server sets on each evidence reply (`agents/tools/server.ts:310`, always `current`); the coordinator passes it through (`coordinator.ts:1637`) to release preparation (`evidence/evidence-release.ts:41`) and guest staging (`stage-evidence.ts:49`, through `mcp-proxy.ts`). The tool server ships in the same build as the coordinator, so `legacy` has no producer. The earlier version of this plan said a guest sending `legacy` is refused at release negotiation; that was wrong. The greeting check (`coordinator.ts:407`) tests release support, not the format, and `shared-vm-policy.functional.test.ts:173-216` shows a `legacy` preview succeeding today. PR-C keeps the header with `current` as its only accepted value, so a guest built before PR-C still receives what it expects, and rewrites that test to expect the refusal.


BI-011 owns the lane check, as the brief's "outdated VM images" guard. The outdated report itself stays (`noteOutdatedLane`, `runner_lane_outdated` for a turn greeting without `lane`): the main `shared-vm-execution` spec and BI-040's delta require that an older relay or guest is refused as outdated, so the guard is required behaviour. Removing it would be a spec change BI-040 must sync first, with nothing gained over the rule.

### D6. Wipes and retired configuration rows

`pnpm dev:wipe-batches --write --yes` removes every batch and the rows linked to it, and keeps configuration tables (`KEPT_TABLES` in `tooling/dev/wipe-batches.cjs`): profiles, stage instructions, agent settings and the executor deployment tables. No migration deletes batch rows.

What refuses an unwiped database depends on what the migration touches. A foreign key refuses only the rows it references, and a narrowed CHECK only the column it checks, so neither guarantees that every old row is gone:

| PR | What the migration refuses by itself | What it does not catch | Acceptance |
| -- | ------------------------------------ | ---------------------- | ---------- |
| PR-B | An attempt bound to a deleted profile (FK); a job with stage `reading` or `identifying` (CHECK) | Nothing else: the dropped tables have no writer | FK and CHECK, as now |
| PR-D | Nothing: it drops settings columns no reader uses | Nothing to catch | No wipe |
| PR-G | An attempt bound to `native-agent/2` or `shared-vm-agent/1` (FK); an `inventory` job (CHECK) | A `/6` input or `/5`/`/6` proposal under a kept profile, such as `synthetic-session/1`, which sealed `/6` on the bridge route (`stage-policy.service.ts:66-72`); the manifest is opaque bytes (`0006_processing.sql:18`) | An explicit check in the migration that raises, naming the wipe, when any retained input or proposal has a removed version |
| PR-H, PR-I, PR-J, PR-M, PR-N | Nothing: document bytes and recipes are opaque | Every older row | The wipe is a manual prerequisite, named in the PR body; a retained older row then fails closed at its reader (a byte or digest comparison, or the recipe schema), not at startup |
| PR-K, PR-L | A run, approval or claim referencing a deleted deployment (FK) | A second deployment for a target that nothing references | PR-L's uniqueness change checks for duplicates first and raises (D8) |
| PR-O | Nothing: it strips one key from `agent_settings` | Nothing to catch | No wipe |


A PR that deletes configuration rows lifts the table's immutability trigger only for that statement inside the migration, and names the remedy in the PR body and `docs/development.md`: stop `pnpm dev`, run the wipe, start again. PR-B also removes `public.agent_vm_drain_fence` from `KEPT_TABLES` when it drops the table.

Agent settings survive the wipe. Their `stage_selections` (`agent_settings`, `0032_settings_debug_mode.sql:22`) may hold an `inventory` model selection, and the read returns the stored value as is (`agents/settings.service.ts:115`). The PR that removes the Inventory selection from the contract (PR-O, D9) strips that key in its migration and keeps every other selection.

### D7. Capture intent: keep the stored batch context (recommended, Q8)

The first version of this plan derived the batch context from the settings intent at read time and dropped the batch-level `capture_context` row. That does not reproduce what readers get today:

- **Identity and attribution.** Readers carry each record's `id`, `version`, `actor_id` and `created_at` into Processing notes and review facts (`capture/context-input.ts:9-39`
, `processing/model.ts:309-320`). A derived record would need a stable ID and the author and time of the save that last changed it.
- **Presence and history.** The save writes a row only when the effective context changes, and keeps a field's earlier mode when its intent did not change (`capture/settings-intent.service.ts:305-327`). The stored row therefore depends on the order of saves, not only on the current intent.

Reproducing that needs a reader over the settings-intent history plus a deterministic ID scheme: a new mechanism, larger than the dual write it replaces, and it would change review and input digests anyway. Keeping the row costs one insert in the settings save and two helpers. Recommendation: keep the row and drop that part of PR-J. Whether to do so is Q8 for Mitch. If he wants the derivation, PR-J grows to M and needs the history reader and a seeded sequence test over saves, splits and merges.

What PR-J keeps either way: the `settings` and `defaults` capture change kinds (`contracts/src/capture.ts:99,113`). They are writes from clients before the settings intent; once an intent exists, they are refused with `settings_intent_superseded` (`capture/capture.service.ts:588-595`). No client sends them; only tests and `tests/support/manual.ts` do. They go if `batch_settings` covers every field they write (task 10.2).

Rejected for now: deriving at read time (above), unless Mitch chooses it.

### D8. Effects: machinery first, versions second

PR-K removes the cutover and activation code BI-042 PR-E left (its notes estimate about 1,800 source and 4,100 test lines), the pre-0065 readers and the cutover tables. PR-L then removes plans `/1`–`/3`, `bench-stock-plan/1`, `bench-media-plan/1` and the capabilities, moves the fixtures to `/4`, and only then makes deployments unique per target.

Corrections from review round 1 that the waiting PRs must follow:

- **Drop order.** `executor_run_retirement.cutover_id` references `executor_effects_cutover` (`0065_effects_cutover.sql:101-104`), as does `executor_effects_switch`. PR-K drops both dependents before the cutover table.
- **Uniqueness moves to PR-L.** `0065` allows one earlier and one `bench-effects/3` deployment per target (`0065_effects_cutover.sql:7-10`), and the wipe keeps both. A single index cannot be created until PR-L has deleted the `/1`–`/3` builds. PR-L's migration first raises, naming the wipe, if a target or origin still has two deployments, then replaces the four partial indexes.
- **Claim grants.** `execution/grants.ts:131-146` grants `executor_target_claim` only while `executor_effects_cutover` exists (`ifRelation`). `/4` designation and ownership use the claims (`ownership.service.ts:179`, `operations/designate.service.ts:282,354`). PR-K moves those grants out of the conditional block before dropping the table, and tests designation and an apply under the restricted roles.
- **Read-only verification.** `execution/verification-entry.service.ts:120` serves an earlier run only after the switch (`earlier_build_fenced`). The `apply-execution` requirement "Apply single physical writer", which no other change holds, has the scenario "Read-only verification beside the writer" for it. PR-K's first task decides whether the read-only entry stays for `/4` runs or goes with the switch, and writes that requirement's delta accordingly.


PR-K waits for BI-042 PR-Z, not only PR-E: BI-042's own `apply-execution` delta still keeps the `/2`→`/3` switch scenarios ("Switch waits for retained runs", "Verifying an earlier run after the switch") that this code serves, so deleting it first would leave BI-042 syncing a requirement for code that is gone. PR-K's first task separates the `/2`→`/3` effects activation (`operations/effects-activation*.ts`) from the external activation gate ("Apply external activation gate"), which stays, and keeps any shared helper, such as `activation-lock.repository.ts`, that the gate still reads.

`/4` no longer needs `owned-fake-media/1` to send attachments: `apply.service.ts:85-88` admits `/4` media without it and `runner-config.ts:125` reads blobs for any capability that admits `stock_attachment`. It survives only as a field the `pnpm dev` profile must carry (`dev/state.ts:259`, `runner-config.ts:117-120,164`, `runner-main.ts:30`). PR-L removes it with `/1`–`/3`: the dev profile stops writing it, `dev/state.ts` refuses a profile that still names it, and a developer on an earlier mock namespace starts a fresh one, as BI-042 PR-E already requires for one from before `/4`.

The `/3` stage-effects code is not legacy: `/4` stage effects (datasheet fills, Part images, parameter fills) run through it (BI-042 notes, "A `/4` stage effect whose Part was deleted", #632). PR-L keeps `stage-effects-plan.ts` and `stage-effects-scope.ts` and changes only their `/3`-only version tests.

### D9. Read-level negotiation goes with its requirements

PR-O removes `api/read-level.ts`, `READ_LEVEL` and its header (`contracts/src/client-level.ts:16-17`), and every "older server" fallback, and makes the fields required in `contracts`, only after BI-032 has synced (its scenario "A build that doesn't read continuations") and BI-040 has synced (its `app-settings` scenario "A tab left open across the update", from task 19.5, which is done). It also takes the other contract fields marked "absent from older servers" (`settings_revision`, `paused`, `attempt_id`, `seq`) after confirming each is always sent.

Only absence caused by an older server or a read level becomes required. Optional fields whose absence means something stay optional: the optional literal-`true` flags (`contracts/src/header.ts:147,149`, `processing.ts:1079,1182`, `match.ts:328`) are omitted by their producers when false (`header/processing.service.ts:99`, `processing/match/work.service.ts:177`, `attention/projection.ts:191`). PR-O's first task classifies every optional field it touches by this rule.

PR-O also removes the Inventory model selection, because it already waits for BI-040 to sync and BI-040's `app-settings` delta still lists Inventory among the steps with their own model ("Agent settings section"). It drops `inventory` from `AGENT_SETTINGS_STAGES` (`contracts/src/agents.ts:36`) and its picker (`StepModels.tsx`), strips the key from stored `stage_selections` (D6), and writes the delta. In the same pass it writes the BI-032 delta that drops "or Inventory" from "The server works out how each session continues".


What stays (Mitch, 2026-12-22): the `legacy` server mode in `frontend/src/test/app-feature.tsx` and the tests that use it, in `App.bootstrap.feature.test.tsx`, `App.restore-handoff.feature.test.tsx` and `App.restore-boundary.feature.test.tsx`. That mode models a rollback to a build from before database histories: `legacyReply` drops `history_id` and the history header and changes nothing else. Read levels are a different mechanism (an older tab reading a newer server), and none of the fields PR-O makes required is on the health, bootstrap or Capture reads those tests drive, so they pass unchanged. PR-O therefore keeps, untouched:

- `CLIENT_LEVEL`, `HISTORY_HEADER`, `UPDATE_REQUIRED_HEADER` and the server's write gate (`api/client-level.ts`, including `hasMismatchedHistory` and the receipt replay for history-less requests);
- the frontend's handling of a reply without a history (the unmarked fallback read and the `update_required` latch);
- `legacyReply` and every `server.legacy` test.

PR-O runs those three files unchanged as its guard. Limit, accepted with Q3: after PR-O, a tab rolled back to a server older than PR-O's fields fails schema validation on the Processing, sessions, agents and Match reads that carried them; only the bootstrap and Capture paths the legacy tests cover keep working.

### D10. Operator rotated crops (Q2 as decided; Q7 asks to revisit)

Mitch chose on 2026-12-22 to extend `bench-intake-view/2` with arbitrary rotation (Q2). Review round 1 showed that the version planned then could not hold every selection the dialog draws:

- **Negative origins.** `/2` stores an integer, nonnegative region origin (`pixel`, `contracts/src/media.ts:93,153`). On a 100 × 100 page, a 100 × 10 selection centred at (40, 50) and turned 44° lies on the page, but its unturned region starts at x = −10.
- **Sub-pixel frames.** The dialog's frame is fractional (`MediaCropFields.tsx:49`, `RotatedCropSelection.tsx:31-34`, `crop-model.ts:40-46`). Rounding a 60.6 px width saves 61, and rounding a 50 × 10 selection centred at x = 75.8 and turned 30° pushes its corner past the page edge, so the save would be refused although the drawn frame fits.

`documentary-rotated-region/1`, the recipe the dialog saves today, already holds the selection exactly: a centre and size in micropixels and any angle (`contracts/src/media.ts:112-133`), cut by the same sampler `/2` uses (`sampleRotatedWindow`). Giving `/2` that representation would change a shape agents write: `/2` recipes are agent stage outputs (`contracts/src/processing.ts`, `sessions.ts`), image tool inputs (`agents/tools/server.ts:101`, `image-tools.service.ts`) and Images review edits (`image-selection-edit.service.ts`, `frontend/src/processing/images-review.ts`). Agents would have to write micropixel strings, and that contract is also BI-077's. That is worse than either option below.

**Option A, recommended (Q7).** Keep `documentary-rotated-region/1` as the operator recipe. It is current, not legacy: the dialog produces it, it is exact, and it shares the sampler. PR-N is dropped, and `capture-media` needs no delta, because its "Rotated region" scenario names that recipe. PR-M still removes `documentary-crop/1`. This reverses Q2, so it is Mitch's call.

**Option B, if Q2 stands.** `/2` holds what the dialog shows, and the dialog shows only what `/2` can hold:

- **Contract.** `/2` gets `MediaLitViewGeometry`: `MediaViewGeometry` with a signed integer region origin and `straighten_millidegrees` in (−45000, 45000]. `bench-intake-view/1`, for question figures, keeps `MediaViewGeometry` and its 15° bound ("Questions carry pictures").
- **One recipe per rotation.** Any rotation is `quarter_turns × 90°` plus an angle in (−45°, 45°], so each has one canonical byte form. The dialog picks q and s with s + 90000·q ≡ −θ (mod 360000), the window angle of `/2` being −s (`samplingWindow`, `view-pixels.ts:26`). The region is W × H for even q and H × W for odd q.
- **The dialog snaps.** As the operator draws, the frame snaps to whole-pixel size and origin. If snapping would push a corner off the page, it moves to the nearest whole-pixel position on the page. The frame on screen is the saved recipe, so a saved crop reopens exactly. The 60.6 px width shows as 61 while drawing, and the x = 75.8 example snaps to a centre at x = 75. Precision lost is at most half a pixel in centre and size.
- **Refusal.** The `derive` command (`media/edit.service.ts:110-131`) refuses an operator `/2` recipe whose turned window leaves the page (`viewLayout(...).guard < 1`) with `invalid_recipe_source`, as a safety net. Agent `/2` crops keep the corner guard that shrinks them.
- **Agents.** The signed origin and wider angle apply to every `/2` producer. PR-N's first task checks the agent paths against both and keeps the stage guides at 15°.
- **Decoder and removal.** `decode.ts` derives `/2` through `deriveLitCrop`. `decodeRotatedRegion` and `rotatedMediaRegion` go, and `sampleRotatedWindow` stays. A parity test renders 0°, 7°, 44°, 90°, 130° and 300° both ways. The `capture-media` delta in this change describes Option B and is removed if Mitch chooses A.
- **Light.** An operator crop carries neutral light, which `applyLight` returns unchanged (`media-decoder/src/light.ts:390-397`).

PR-N follows PR-M, because both edit `MediaRecipe`, `requireMediaRecipeBounds` and `decode.ts`.

## Spec dispositions

Searches run on 2026-12-22 and again on 2026-12-23 (after review round 1) over `openspec/specs` and every active change's deltas, including the BI-077 and BI-078 to BI-081 plans on their branches: the brief's `/6` grep; each retired version and profile string; behaviour searches for the Inventory stage and step, earlier inputs and pipelines, configurations that do not seal `/7`, lanes and the aggregate lane flag, legacy formats, outdated guests and images, rollback, older builds and read levels, retired setting names, agent sessions not existing, rotated regions and recipes, byte stability and digests, and cutover and earlier runs.

### Deltas in this change

| Capability and requirement                                                     | Operation | PR   | Why                                                                                           |
| ------------------------------------------------------------------------------ | --------- | ---- | --------------------------------------------------------------------------------------------- |
| `header-workflow-status` "An idle summary needs proof"                         | MODIFIED  | PR-B | The aggregate lane flag goes; a slot is the only held capacity                                |
| `processing-lot-forming` "One Examine lead session per batch"                  | MODIFIED  | PR-B | The saved-default condition applies to provider profiles only (`examine-trigger.service.ts:133-139`) |
| `review-records` "Steering routed to the proposing step"                       | MODIFIED  | PR-B | "When agent sessions don't exist" is unreachable; Ask follows the step's open session         |
| `review-workspace` "Review map"                                                | MODIFIED  | PR-B | Same; the instruction field follows the lead session (`TellExamine.tsx:49-58`)                |
| `processing-coordination` "Processing durable command dispatch"                | MODIFIED  | PR-B | "Bounded eligible delivery" names unready predecessors; with `processing_dependency` gone, delivery has no predecessor check |
| `processing-agent-sessions` "Configurable VM evidence delivery"                | MODIFIED  | PR-C | The `legacy` format is refused                                                                |
| `shared-vm-execution` "Tool workers negotiate evidence release confirmation"   | MODIFIED  | PR-C | Same                                                                                          |
| `shared-vm-execution` "Guest-staged evidence matches the delivered image"      | MODIFIED  | PR-C | Same                                                                                          |
| `header-workflow-status` "Stage rows in workflow details"                      | MODIFIED  | PR-E | No batch keeps an Inventory row                                                               |
| `review-records` "Locations view"                                              | MODIFIED  | PR-E | No batch has the Inventory step's ask box                                                     |
| `processing-workspace` "Inventory step page", "Inventory session drawer"       | REMOVED   | PR-E | Only `/6` batches had the Inventory step                                                      |
| `batch-navigation` "Second tab row"                                            | MODIFIED  | PR-E | Processing's tabs end with Match, not Inventory (`navigation/batch-route.ts:28-35`)           |
| `processing-workspace` "Processing overview", "The brief on the session page"  | MODIFIED  | PR-E | No Inventory state in the lot table; every session has a brief                                |
| `processing-stage-pipeline` "Structured catalogue proposals"                   | REMOVED   | PR-G | `native-agent/2` proposal shape; BI-077 hands it here                                         |
| `processing-stage-pipeline` "Successors start on a stable identity"            | MODIFIED  | PR-G | Its earlier-input scenario restated for a `/7` lot                                            |
| `processing-agent-sessions` "Stage sessions get only live groups' instructions" | MODIFIED | PR-G | The `/6` branch and its scenario half go                                                      |
| `processing-coordination` "Processing start command"                           | MODIFIED  | PR-G | The earlier-input start and Inventory go                                                      |
| `processing-match` "Approval checks the latest search"                         | MODIFIED  | PR-G | No configuration changes from not sealing `/7` to sealing it                                   |
| `approval-preparation` "Confirmed images and gap fills become effects"         | MODIFIED  | PR-G | The retained `/6` lot on effects `/3` cannot exist                                            |
| `processing-stage-pipeline` "Superseded values invalidate relying proposals immediately", "Evidence removal and restore notices" | MODIFIED | PR-G | Inventory no longer consumes proposals; PR-G's first task checks the `/7` wording against `currentness.service.ts` |
| `processing-match` "Validation searches are preparation reads"                 | MODIFIED  | PR-G | No earlier-profile batch remains                                                              |
| `capture-media` "Media immutable derived crops"                                | MODIFIED  | PR-N | Option B of D10; removed if Mitch chooses Option A (Q7)                                       |

Deltas a waiting PR writes at its start, because their content depends on what that PR's first task finds:

| Requirement                                                                   | PR   | Why                                                                                     |
| ----------------------------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------- |
| `apply-execution` "Apply single physical writer" ("Read-only verification beside the writer") | PR-K | Held by no change; depends on whether the read-only entry outlives the switch (D8) |
| `app-settings` "Agent settings section" (Inventory among the steps)           | PR-O | Held by BI-040; PR-O waits for its sync (D9)                                            |
| `processing-agent-sessions` "The server works out how each session continues" ("or Inventory") | PR-O | Held by BI-032; PR-O waits for its sync (D9)                          |

### Deferred spec deltas

Each row is resolved before PR-Z archives, in one of three ways: the holder has synced and PR-Z adds the delta; the holder removed the text itself; or the holder is still active and its own `notes.md` records, in a one-line cross-reference, that it takes the edit over before its sync. The only row left open is BI-043's effects lag, which Mitch accepted (Q5). Task 16.2 keeps a table in `notes.md` with one line per row and its resolution, and PR-Z's review treats a row without one as blocking, because the overlap check does not detect an omitted delta.


| Requirement or scenario                                                                                       | Holder                                                   | After the holder syncs                                                                |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `processing-stage-pipeline` "Examine stage and parallel successors" (`/6` paragraph, "No Inventory session") | BI-077                                                   | Remove the earlier-input paragraph and scenarios (PR-G)                               |
| `processing-agent-sessions` "Session tool boundary", "Waiting does not hold capacity", "Instructions describe the VM web tools"; `shared-vm-execution` "Scoped guest execution and tool access", "Host sessions keep no built-in tools"; `development-launcher` three requirements | BI-077 | Recheck for `native-agent/2` and `shared-vm-agent/1`; BI-077 renames them to `native-agent/3` |
| `processing-coordination` Purpose (lists the profiles)                                                         | BI-077 PR-Z edits it                                     | Recheck                                                                               |
| `processing-coordination` "Processing job and attempt identity" (earlier-input re-queue)                      | `revalidate-stale-lots-in-session`                       | Remove the earlier-input sentence (PR-G)                                              |
| `processing-stage-pipeline` "Selective rework from answers and edits" ("Corrected part number")              | `revalidate-stale-lots-in-session`                       | Recheck for `/6` wording (PR-G)                                                       |
| `review-records` "Agent values are proposed until confirmed" ("Retained earlier proposal")                   | BI-071 (renamed to "Agent values fill records by their outcome") | Remove the scenario (PR-G)                                                  |
| `approval-preparation` "Doubtful values block approval" ("An earlier pipeline"); `processing-lot-forming` "Agent-attributed lot writes stay within draft authority" ("Estimated count only") | BI-071 | Remove the `/6` scenario or clause (PR-G) |
| `provider-runtime` "Provider default sealed at queue time" ("No default saved")                              | BI-040                                                   | Rewrite for `/7`, where a lot waits unclaimed (PR-G); BI-077 records the same         |
| `processing-agent-sessions` "VM turns carry their raw output" ("A direct guest turn")                         | BI-029                                                   | Remove the scenario (PR-F)                                                            |
| BI-034's ADDED "A `/6` proposal with a superseded source is stored stale" and its `/6` and plain-guest manifest scenarios in `shared-vm-execution` | BI-034 | BI-034 should drop them before it syncs, since its PR-E is no longer needed; otherwise PR-Z removes them |
| `apply-execution` "Apply supported capability scope" (effects `/1`–`/3`, the `/2`→`/3` switch scenarios, `owned-fake-stock/1`, `owned-fake-media/1`) | BI-042, BI-043 | PR-K and PR-L wait for BI-042 PR-Z. BI-043's rework drops `/1`–`/3` and the switch scenarios from its delta (Q5), so its sync corrects the main spec; until then the spec names versions the code refuses (accepted lag). If BI-043 no longer holds it by PR-Z, PR-Z adds the delta |
| `inventory-target-protection` "Target effect capability gating" (first and third effects version scenarios) | BI-042, BI-043 | Same (PR-L)                                                                      |
| `changes-commit` "Added" (import-reference check before `/4`)                                                 | BI-042                                                   | Free once BI-042 syncs: PR-L writes the delta removing the before-`/4` condition    |
| `processing-agent-sessions` "Resume idle sessions for pending input" ("Chat during the cutover drain")        | BI-072                                                   | The scenario already says no fence exists; recheck after PR-B drops the fence table    |
| `shared-vm-execution` "Relays carry concurrent turns", "Relays start guests only on demand", "Read-only provider sign-in status", "Model lists read without a provider turn" (older guest images) | BI-040, BI-034 | Unaffected by PR-C (D5); PR-D rechecks the rollback scenarios |
| `processing-agent-sessions` BI-032 "Every surface renders the session's continuation" ("A build that doesn't read continuations") | BI-032 | Remove with the read levels (PR-O); PR-O waits for this sync |
| `app-settings` "Model list read again by hand" ("A tab left open across the update") | BI-040 | Remove the read-level clause with PR-O, which waits for this sync |
| `live-updates` "Live authorized channel" ("Protocol mismatch" names `/1` and `/2`)                            | BI-028                                                   | Unaffected: the refusal stays, with a test using another version                      |
| `live-updates` "Live client reconciliation and polling fallback" ("Lane occupancy outside the subscription") | BI-028 | The scenario's "processing lane held by a session" and "the header's lane state" read the flag PR-B removes. The behaviour stays with slots (`occupies_lane`). Reword to slot occupancy (PR-B) |
| `shared-vm-execution` "API keys kept in the guest" ("A plain-profile API-key turn")                          | BI-040 | Remove the scenario or restate it for the tool route (PR-F)                           |
| `processing-agent-sessions` "Provider credentials never enter raw output" (direct guest turn)                | BI-029 | Remove the direct-guest case (PR-F)                                                   |
| `processing-agent-sessions` "Outcome reports reach the agent through the host response" ("on the plain route") | BI-034 | Drop "the plain route" (PR-F)                                                    |
| `approval-preparation` "Parameter fills create or update" (`owned-fake-effects/3`)                           | BI-042 | Name `/4` and later (PR-L)                                                            |

### Unaffected hits

- `capture-media` "Media immutable derived crops": unaffected by PR-M (`documentary-crop/1` has no producer and no scenario names it). PR-N's delta is written (see above).
- `processing-agent-sessions` "Questions carry pictures": unaffected; question figures keep `bench-intake-view/1` and its 15° bound (D10).
- `processing-agent-sessions` "VM web tool sessions run under the stage profile": its refusal of `shared-vm-agent/2` and `/3` stays, tested through the configuration check, without profile rows.
- `processing-agent-sessions` "Legacy conversation compatibility": applies to any pre-policy conversation, not a retired version.
- `processing-match` "Lots the operator adds"; `processing-workspace` "Processing › Match" (the earlier plan placed it in `processing-match`); `processing-stage-pipeline` "Evidence-based currentness", "Identify first when nothing can be searched"; `processing-agent-sessions` "Typed stage outputs": their "`/7`" or "configuration that seals `/7`" conditions stay true of every batch. Simplifying them is optional wording.
- `header-workflow-status` "Active-agent occupancy and scoped freshness" (BI-028), `provider-runtime` "Restart with an occupied lane" and BI-029's "Provider bounded supervision and reap", BI-040's `shared-vm-execution` "Relays carry concurrent turns", `processing-agent-sessions` "Held capacity writes need the supervisor lock", `ui-design-system` "Research lanes": these lanes are session slots and relay lanes, which stay.
- `header-connection-status`, `import-request-observation` and `shared-vm-execution` "Protected destinations come from the deployment": "Inventory" there is the InvenTree target, not the step.
- `capture-records` "Capture lot split, merge and move with lineage": its predecessors are lots, not attempts.

- `batch-navigation` legacy redirects, `capture-batch-settings` legacy subject link, `development-launcher` "Switch values and retired names", `ui-design-system` WebGL fallback: kept (proposal non-goals).
- `durable-import-execution`, `digikey-durable-import`: "legacy" there is the Python importer's default path, out of scope.
- `approval-preparation` "byte-identical" facts and fact-digest dismissals: still true after D2; the digests change once, at the wipe.
- Other "earlier run" hits (`approval-preparation`, `processing-match`, `apply-execution` recovery): an earlier run of the same version, not an earlier version.

## State, authority and failure behavior

Persisted state this change alters. "After" is the state once the owning PR has merged.

| Field or object                                                           | Meaning                                                    | Set by (after)                                    | Cleared by                                     | Read by (after)                        | Invariant after the change                                               | PR   |
| ------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------ | ---- |
| `processing_dependency`, `research_receipt`                               | Retired pipeline's ordering and receipts                    | Dropped                                           | Migration                                      | Nothing (`selectDispatchableCommands` loses its join) | Absent                                                       | PR-B |
| `agent_vm_drain_fence`, `agent_session_parked`, `agent_session_drain_turn` | The one-time `/3`→`/4` drain                               | Dropped                                           | Migration                                      | Nothing                                | Absent; not in `KEPT_TABLES`                                              | PR-B |
| `processing_lane.attempt_id`, `lane_occupied` (header and Processing activity), lane part of `occupies_lane` | An attempt holding the actor lane | Dropped; `lane_occupied` leaves the contracts | Migration                                      | `occupies_lane` from `agent_slot` only | The actor lane row is only the start and cancellation lock               | PR-B |
| `processing_lane` row lock and grants                                     | Serialises an actor's start, cancel and Start fresh (`lanes.repository.ts:21-27`, from `scope.service.ts:19`, `jobs.service.ts:80,169`, `session-replacement.service.ts:94`) | Processing, `INSERT` | Never | Those three paths | `SELECT … FOR UPDATE` needs an `UPDATE` grant on some column. `UPDATE(attempt_id)` (`processing/grants.ts:144`) is the only one, so PR-B grants `UPDATE(actor_id)` in its place and adds an immutability trigger, so the grant permits the lock and no update | PR-B |
| `processing_job.stage` CHECK                                              | Allowed stages                                              | Processing                                        | —                                              | Processing                             | PR-B: no `reading`, `identifying`. PR-G: no `inventory`                  | PR-B, PR-G |
| `processing_profile` rows and `processing_profile_version_pair_check`     | Profiles an attempt can bind                                | Migrations                                        | PR-B: `native-agent/1`, `shared-vm-agent/2`, `/3`, `synthetic-research/1`, `/2`, `restricted-research-stub/1`. PR-G: `native-agent/2`, `shared-vm-agent/1` with their stage instructions | Attempts, configuration | Only selectable profiles exist                        | PR-B, PR-G |
| `processing_input` manifests                                              | Sealed session input                                        | Processing, `/7` only                             | Wipe                                           | Sessions, currentness                  | No `bench-intake-input/6`                                                 | PR-G |
| `processing_proposal.value ->> 'schema_version'`                          | Proposal kind                                               | Stage outputs                                     | Wipe                                           | `selectProposalKinds`, currentness     | Always present; no `/1` default, no `/5` or `/6`                          | PR-G |
| `manual_review.dependency_bytes/digest`, `capture_issue_disposition.dependency_digest` | Review subject facts and their digest            | Review (D2)                                       | Wipe                                           | Review authority, operator review      | One version per document, fields always present                          | PR-H, PR-I, PR-J |
| `manual_preparation.dependency_bytes/digest`, `manual_prepare_command.dependency_bytes/digest` | Selection document                       | Review (D2)                                       | Wipe                                           | Preparation, approval, runs            | `manual-selection/3` only                                                 | PR-H |
| `media_command_binding.manifest_bytes`, `manual_preparation_media.manifest_bytes` | Media input manifest                                | Media (D2)                                        | Wipe                                           | Processing, Review                     | `media-inputs/3` only; a Part attachment is refused by its destination   | PR-H |
| Batch-level `capture_context` (`subject_id IS NULL`)                      | The batch context the settings save last changed            | Settings save (unchanged if Q8 keeps it, D7)      | Wipe                                           | Processing notes, brief, Match, Review, lot inheritance | Unchanged unless Mitch chooses derivation (Q8)              | PR-J |
| `agent_settings.stage_selections` `inventory` key                         | A model chosen for the Inventory step                       | Nothing after PR-O                                | PR-O's migration strips the key                | Nothing                                | No `inventory` key; other selections unchanged; survives the wipe          | PR-O |
| `agent_settings` rollback columns (provider, authentication, model)       | Selection for a build before independent providers          | Dropped                                           | Migration                                      | Nothing                                | Per-provider settings only                                               | PR-D |
| `executor_deployment` rows and `capability` CHECK; `0065` partial indexes; `executor_retained_deployment`, `executor_effects_cutover`, `executor_effects_switch`, `executor_run_retirement` | Deployments and the `/2`→`/3` cutover | PR-K drops cutover, switch, retirement and retained state, dependents first; PR-L deletes `/1`–`/3` rows, narrows the CHECK and then replaces the partial indexes | Migrations (D6) | Execution, review | PR-K: claim grants unconditional. PR-L: one deployment per target and origin; capabilities `/4` and later | PR-K, PR-L |
| `media_version` and derived recipe bytes, `processing_figure_render`      | Derived image recipes                                       | Media, decoder                                    | Wipe                                           | Decoder, figures                       | PR-M: no `documentary-crop/1`. PR-N (Option B only): operator crops are `bench-intake-view/2`; no `documentary-rotated-region/1`. Question figures keep `bench-intake-view/1` | PR-M, PR-N |

Authority and effects: no PR adds a write. Deleting retired deployment rows removes local records of owned-fake targets only; it never undoes a remote write, and no designated `inventree-effects/` deployment is touched. The schema compatibility gate still refuses startup on a migration mismatch.

## Wipe scope per PR

"Batches" means `pnpm dev:wipe-batches --write --yes`: every `capture_batch` row and the rows linked to it (photos, sessions, review, apply history and stored media files). Configuration stays unless named.

| PR   | Rows removed                                                                                                                                         | Why                                                                                     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| PR-A | None                                                                                                                                                 | No state                                                                                |
| PR-B | Batches only if an attempt references a retired profile or a job has stage `reading` or `identifying`; the six retired `processing_profile` rows; the drain fence row | The profile delete and the CHECK fail otherwise (D6)                             |
| PR-C | None                                                                                                                                                 | No persisted state; a guest image sending `legacy` must be rebuilt (`pnpm vm:setup`)     |
| PR-D | The agent settings rollback columns; guest credential stores from before BI-040 in the VM                                                            | A pre-BI-040 VM store is no longer imported: re-sign in after `pnpm vm:setup`           |
| PR-E | None beyond BI-077 PR-D's wipe                                                                                                                       | Reads only                                                                              |
| PR-F | None                                                                                                                                                 | Nothing selects the route after BI-077                                                  |
| PR-G | Batches, if any `/6` input, `/5` or `/6` proposal or `inventory` job remains since BI-077's wipe; the `native-agent/2` and `shared-vm-agent/1` profile rows and stage instructions | The CHECK and the profile delete fail otherwise |
| PR-H | Batches                                                                                                                                              | Review, selection and media manifest digests change                                     |
| PR-I | Batches                                                                                                                                              | Review facts and Processing input digests change                                        |
| PR-J | None if Q8 keeps the row; batches if Mitch chooses derivation                                                                                        | Only derivation changes review and input digests                                         |
| PR-K | Batches; `executor_retained_deployment`, `executor_effects_cutover`, `executor_effects_switch`, `executor_run_retirement`                             | The tables are dropped; runs and approvals reference deployments                        |
| PR-L | Batches; `executor_deployment` rows with `owned-fake-stock/1`, `owned-fake-media/1`, `owned-fake-effects/1`–`/3` or `bench-effects/1`–`/3`, with their `executor_target_claim` and `executor_origin_target` rows; the `pnpm dev` mock namespace, whose profile names `owned-fake-media/1` (start a fresh one, D8) | The capability CHECK narrows; `dev/state.ts` refuses the old profile |
| PR-M | Batches                                                                                                                                              | Derived versions may hold the removed recipe                                            |
| PR-N | Batches (Option B only)                                                                                                                              | Derived versions hold rotated-region recipes                                            |
| PR-O | None; the migration strips the `inventory` model selection from `agent_settings`                                                                     | Reads, and one configuration key                                                         |

## Effect on other changes

- **BI-077:** PR-E, PR-F and PR-G follow its PR-D. Its design D7 leaves the plain provider route here, and Mitch confirmed BI-011 PR-F removes it (Q1).
- **BI-078:** waits for PR-A, PR-C and PR-F and moves `noteOutdatedLane`, which stays (D5; Q6 decided). Its own plan is being updated in #1143.
- **BI-079:** its PR-B and PR-C wait for "BI-011's `/6` removal", which is PR-G (and PR-F for `requirePreviewRelay`). `TODO(#386)` in `requireCurrentReliance` goes with PR-G.
- **BI-080:** PR-G removes the `/6` opening branches in the runner; whichever lands second rebases.
- **BI-081:** keeps `useLegacySubjectRedirect`, consistent with this plan.
- **BI-042:** PR-E (#1145) has merged. What is left is the task 8 evidence, its review boxes and PR-Z (sync and archive). PR-K and PR-L wait for that PR-Z (D8). Its notes' cutover estimate is PR-K.
- **BI-043:** its rework drops effects `/1`–`/3` from its deltas (Q5 decided), and PR-L does not wait for BI-043 to sync. Until it syncs, the main specs still name `/1`–`/3` in "Apply supported capability scope" and "Target effect capability gating", after BI-042's sync, while the code refuses them. That lag is accepted and recorded in "Deferred spec deltas".
- **BI-034:** its PR-E is no longer needed; its `/6` requirements are in "Deferred spec deltas".

## Verification strategy

Every PR runs `pnpm test`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`, `pnpm contracts:check` when contracts change, the frontend typecheck, lint, tests and build when the frontend changes, `pnpm docs:check`, and the named PostgreSQL and functional files with `pnpm db:intake test:files`; the full tiers run in CI. Each removal is checked by:

- a `git grep` for the removed identifiers outside applied migrations and archives, recorded in the PR body;
- a migration test (`tests/db/`) that the new migration applies on a migrated database, narrows the CHECK and drops what it names, and that it fails, without deleting anything, for each kind of retained row D6's table says it refuses (including PR-G's explicit check and PR-L's duplicate check);
- for each dropped table or column, a restricted-role test of every path that reads, writes or locks it, and a check that no grant block is keyed on a dropped relation (`ifRelation`);
- the refusal tests a spec requires, kept or rewritten onto a version that is not a removed literal;
- regression tests where a rule replaces a fork: D4's Part-attachment refusal on `/3`; D2's document bytes with absent parts; D5's earlier `bench-lane/` offer reported outdated; and, if Mitch chooses derivation (Q8), D7's derived context equal to what the dual write stored.

Core flows touched:

| Flow                                                                        | What changes                                                     | Evidence                                                                                                         |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `workflow-status`                                                           | PR-B drops the aggregate lane flag; PR-E the Inventory row       | `ProcessingShell.feature.test.tsx` (extended for both)                                                           |
| `processing-start`                                                          | PR-B's dispatch read; PR-G's start without earlier inputs        | `processing/routes.start.integration.test.ts`; `tests/agents/session-worker.functional.test.ts` as BI-077 moves it |
| `agent-turn`, `agent-web-tools`                                             | PR-C's lane rule and evidence format; PR-F's plain route         | `concurrent-relay-turns.functional.test.ts`, `tests/agents/shared-vm.functional.test.ts`, `stage-profile-vm.functional.test.ts`, `tests/agents/shared-vm-tools.functional.test.ts` |
| `processing-examine`, `processing-stages`, `processing-match`, `processing-rework` | PR-G removes the `/6` branches                              | `stage-briefs.functional.test.ts`, `examine-lead.integration.test.ts`, `match.integration.test.ts`, `facts-identity-sequence.integration.test.ts` |
| `review-lots-records`, `review-map`                                         | PR-E's Locations view; PR-H to PR-J's review documents           | `operator-review.integration.test.ts`, `record-edits.integration.test.ts`, `evidence-observations.integration.test.ts`, `App.capture-review.feature.test.tsx` |
| `approval-prepare`, `apply-run`, `apply-attachments`, `apply-cancel-recover`, `target-protection` | PR-H's selection document; PR-K and PR-L's plans and fixtures | `manual.functional.test.ts`, `manual-runner.functional.test.ts`, `stage-preparation.functional.test.ts`, `record-effects.functional.test.ts`, `routes.preparation-tree.integration.test.ts`, moved to `/4` |
| `capture-create-batch`, `capture-edit-lots`                                 | PR-I's snapshot fields; PR-J's context read                      | `capture.integration.test.ts`, `capture-settings.integration.test.ts`, `batch-settings-journey.functional.test.ts` |
| `capture-media-pipeline`                                                    | PR-M and PR-N's recipes                                          | `media-renditions.functional.test.ts`, `media.functional.test.ts`, the decoder's `decode.renditions.test.ts` and `lit-crop.lit-view.test.ts`, and PR-N's parity test |
| `settings-agents`, `vm-setup`                                               | PR-D's settings columns and credential import                    | `settings.service.save-receipts.integration.test.ts`, `credential-routes.integration.test.ts`                     |
| `access-bootstrap`, `live-updates`                                          | PR-O's read levels                                               | `App.bootstrap.feature.test.tsx`, `App.restore-handoff.feature.test.tsx` and `App.restore-boundary.feature.test.tsx`, unchanged, with their `legacy` mode (D9), and `live.integration.test.ts` |

No flow is created or retired.

## Migration, rollout and recovery

Each PR with a migration adds one forward migration at the next free number; none edits an applied migration. Rollout per PR: merge, stop `pnpm dev`, run the wipe the table above names, start. The wipe is a manual prerequisite. The startup gate refuses an unwiped database only for the rows D6's table lists (foreign keys, narrowed CHECKs, and PR-G's and PR-L's explicit checks). Other older rows are not refused at startup: they fail closed at their reader. The remedy is in the PR body and `docs/development.md` (AGENTS.md "Database contents": never delete retained data to resolve startup failure). Agent settings survive every wipe; PR-O's migration is the only one that changes them. There is no rollback path: reverting a PR means restoring the code and wiping again.

Once real batches exist, this plan's remaining PRs must be replanned: AGENTS.md then requires migrating or preserving compatibility instead of wiping.

## Risks and open decisions

- **Drift while PRs wait.** Several PRs wait weeks. Each re-runs the brief's search at its start, re-reads its delta against `main`, and records new hits.
- **A newest version that cannot express the empty case** (D2): the PR bumps the family and records why.
- **Spec lag behind BI-043** (D8, Q5): accepted, recorded.
- **Rollback reads after PR-O** (D9): accepted with Q3.
- **Deferred deltas never added:** the overlap check does not detect an omitted delta. PR-Z resolves every row of "Deferred spec deltas" and records each resolution in `notes.md`; only BI-043's lag may stay open (task 16.2).

Decisions by Mitch on 2026-12-22:

- **Q1. Plain provider route:** BI-011 PR-F removes it, not BI-077.
- **Q2. Rotated regions:** extend `bench-intake-view/2` with arbitrary rotation; `documentary-rotated-region/1` then goes (D10, PR-N). Round 1 showed the planned `/2` could not hold every drawn selection; Q7 asks Mitch to revisit.

- **Q3. `legacy` server mode:** stays, against this plan's earlier recommendation. PR-O keeps it and the history handling it tests (D9).
- **Q4. Old-link redirects:** stay.
- **Q5. BI-043:** its rework drops `/1`–`/3`; PR-L does not wait for BI-043 to sync.
- **Q6. BI-078:** waits for PR-A, PR-C and PR-F and moves `noteOutdatedLane`.

Open questions for Mitch (2026-12-23, after review round 1):

- **Q7. Operator rotated crops.** Keep `documentary-rotated-region/1` as the operator recipe and drop PR-N (Option A, recommended), or keep Q2 with a dialog that snaps the frame to whole pixels (Option B)? See D10.
- **Q8. Batch capture context.** Keep the stored batch-level row (recommended) or build a history-based derivation in PR-J? See D7.

