# Design assessment

## Context and grounding

BI-011 deletes code, schema and wording that exist only for versions, rows or peers from before a change. Each part touches a different owner and most wait for a different change, so the complexity is in ordering, spec coverage and data, not in new mechanisms. Overall size XL, delivered as fifteen PRs of S to L plus the archive.

Owners touched: Processing and agents (`intake-server/src/processing`, `agents`), Review, Capture and media (`review`, `capture`, `media`), execution and operations (`execution`, `operations`, `dev`), `contracts`, `frontend`, `media-decoder`, `tooling/dev` and `tooling/deployment`. Evidence is in the [proposal](proposal.md#current-behavior-and-evidence); paths below are under `intake-server/src` unless another package is named.

## Goals and constraints

- Each family keeps its current version only; a test of a refusal stays wherever a spec requires that refusal.
- No backfill, dual read or compatibility shim (AGENTS.md "Database contents"). Rows a PR cannot read are named and wiped; configuration and unaffected rows stay; applied migrations keep their bytes; a new migration narrows the schema.
- External-effect guarantees stay: deleting a retired deployment row deletes the local record only. Real designated targets (`inventree-effects/1`) are untouched by every PR.
- No PR moves code another planned change deletes or rewrites in the same window (BI-077, BI-042, BI-071 and the BI-078 to BI-081 refactors).

## Decisions and alternatives

### D1. One PR per family, ordered by what it waits for

Each PR removes one family and is landable alone: it compiles, passes its tiers and leaves the specs true of the code. The table in the proposal gives the order; the PR delivery map in [tasks](tasks.md) gives branches and gates. PR-A is the delivered guest-protocol rule (#1144).

Rejected: one sweep PR after every prerequisite (waits for five changes, conflicts with every refactor), and grouping by package (a contract version and its server branches must go together or neither compiles).

The `/6` removal is three PRs so each stays reviewable and each compiles: PR-E stops the frontend reading `/6`-only fields while the contracts still carry them, PR-F removes the plain provider route BI-077 left (its test support is large and VM-specific), and PR-G then removes the contracts, Processing and agents branches.

### D2. One version per document, newest identifier, every field present

For the byte-keeping forks, the document keeps its newest version identifier and always carries every field, an absent part written as an empty array, `null` or `false` as its schema allows:

| Document                                  | Kept version                | Always present                                                                       |
| ----------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------ |
| Lot review facts                          | `manual-lot-review/3`       | `stageInputs`, `mediaDigest`, `captureContext`, location and supplier drafts, location source |
| Part review facts                         | `manual-part-review/2`      | `mediaDigest`, `captureContext`                                                      |
| Review subject                            | `manual-subject-review/3`   | Always wrapped, with empty dispositions and predecessor lots                         |
| Selection                                 | `manual-selection/3`        | `records`, media digests                                                             |
| Media input manifest (`contracts/src/media.ts`) | `media-inputs/3`       | `context`, empty when the selection has no relevant group or evidence note           |
| Capture snapshot (PR-I)                   | Unversioned snapshot fields | Part `location`, `settings_intent`, `setting_notes`, `reference_drafts`, `catalogue_drafts`, `creation_notices`, `group_locations`, forming fields, `retired`, `stock`, `evidence_observations` |

Keeping the newest identifier is valid because each newest version already admits every case (for `media-inputs/3`, the contract requires `context` and allows any destination). If implementation finds a newest schema that cannot express the empty case (for example a `minItems`), that PR bumps the family to a new version instead and records it in `notes.md`.

Rejected: bumping every family to a fresh version. It adds contract churn for no reader: the review documents are only digested, and after the wipe no row holds an older one.

### D3. Spec ordering: unreachable states, written and deferred deltas

The brief's search was run for every family (see "Spec dispositions"). Each hit is one of:

- **Delta here.** The requirement is in no other active change's delta. This change holds the MODIFIED or REMOVED block now, and PR-Z syncs it.
- **Deferred.** Another active change's delta holds the requirement. This change does not edit that change; the code removal may still land, because the requirement then describes a state no configuration reaches (no `/6` batch exists after BI-077's wipe, no deployment before `/4` after BI-042 PR-E). PR-Z adds the delta once the holder has synced, or records that the holder dropped the text itself.
- **Unaffected,** with the reason.

Retired scenarios keep their headings and state the behaviour after the removal, because the validator refuses a MODIFIED block that drops a scenario (as in BI-069).

Holding these deltas has a cost: another change that later wants one of these requirements hits the overlap check and has to coordinate. That is accepted; the alternative of writing every delta at PR-Z would leave the plan without the behavioural contract the brief asks for.

### D4. What replaces the `media-inputs/2` signal

`/2` meant "contains a Part attachment and no context". Processing refuses such an input (`unsupported_processing_input`, `processing/model.ts:288-293`) by two tests: the version is not `/1` or `/3`, or any attachment is a `part_attachment`. The second test already covers every `/2`. PR-H keeps the destination test as the only rule, drops the version test, and adds a unit test that a `/3` manifest with a Part attachment is still refused. Review's own `unsupported_part_attachment` check (`review/selection.service.ts:110-118`) is unchanged.

Rejected: a new field marking Part attachments. The attachment's own `destination` already says it, so a second marker could disagree with it.

### D5. Outdated VM image guards: rule, not list

PR-C folds the lane offer's `bench-lane/1` constant (`lane-offers.ts:24-48`) into the family rule PR-A added (`guest-services.ts`), so an earlier `bench-lane/` offer reports the route outdated without naming a version. It removes the `legacy` evidence format on both sides, because the tool server only sends `current` and a guest image that would send `legacy` is refused at release negotiation anyway.

BI-011 owns the lane check, as the brief's "outdated VM images" guard. The outdated report itself stays (`noteOutdatedLane`, `runner_lane_outdated` for a turn greeting without `lane`): the main `shared-vm-execution` spec and BI-040's delta require that an older relay or guest is refused as outdated, so the guard is required behaviour. Removing it would be a spec change BI-040 must sync first, with nothing gained over the rule.

### D6. Wipes and retired configuration rows

`pnpm dev:wipe-batches --write --yes` removes every batch and the rows linked to it, and keeps configuration tables (`KEPT_TABLES` in `tooling/dev/wipe-batches.cjs`): profiles, stage instructions, agent settings and the executor deployment tables. A PR whose migration deletes a retired configuration row (a `processing_profile` row in PR-B or PR-G, an `executor_deployment` row in PR-K or PR-L):

1. deletes the retired rows and their own configuration dependents, lifting the table's immutability trigger only for that statement inside the migration;
2. fails on a foreign key if a batch's attempt, approval or run still references them, so the startup migration gate refuses rather than deleting retained work;
3. names the remedy in the PR body and `docs/development.md`: stop `pnpm dev`, run the wipe, start again.

No migration deletes batch rows. PR-B also removes `public.agent_vm_drain_fence` from `KEPT_TABLES` when it drops the table.

### D7. Capture intent: derive the context at read time

PR-J gives Capture one read that returns the batch's effective context derived from the current settings intent (`legacyContextFromIntent`'s rule, kept as Capture's own function), and moves the batch-level readers onto it: Processing input notes, the brief, Match's batch supplier, Review fingerprints and lot inheritance on split and merge. The settings save then stops inserting the batch-level `capture_context` row, and `captureIntentFromLegacy` and `nextLegacyContext` go.

Lot-level `capture_context` rows (`subject_id` set) are the lot's own context, not a derived copy, and stay. PR-J's first task confirms that no lot-level reader depends on the batch-level row and records the result.

Rejected: keeping the row as a cache. It is a stored copy with its own staleness rule (the dual write), which is what this PR removes.

### D8. Effects: machinery first, versions second

PR-K removes the cutover and activation code BI-042 PR-E left (its notes estimate about 1,800 source and 4,100 test lines), the pre-0065 readers and `executor_retained_deployment`, and replaces `0065`'s partial unique indexes with one deployment per target. PR-L then removes plans `/1`–`/3`, `bench-stock-plan/1`, `bench-media-plan/1` and the capabilities, and moves the fixtures to `/4`.

`owned-fake-media/1` still runs beside `/3` and `/4` today (the `{ media: true, fourth: true }` fixture, `runner-config.ts:164`, `apply.service.ts:86-88`). PR-L's first task traces every `/4` attachment path; if `/4` still needs the media capability for any write, PR-L keeps it, records why in `notes.md`, and removes only its `/1`–`/3` uses.

### D9. Read-level negotiation goes with its requirements

PR-O removes `api/read-level.ts`, the request header and every "older server" fallback, and makes the fields required in `contracts`, only after BI-032 has synced (its scenario "A build that doesn't read continuations") and BI-040 has finished task 19.5. It also takes the other contract fields marked "absent from older servers" (`settings_revision`, `paused`, `attempt_id`, `seq`) after confirming each is always sent. `update_required` stays.

### D10. Rotated regions need a decision first

`documentary-rotated-region/1` cannot move to `bench-intake-view/2`, whose straightening is bounded at 15° (`VIEW_MAX_STRAIGHTEN_MILLIDEGREES`), while "Media immutable derived crops" requires oblique selections (scenario "Rotated region"). PR-N is planned for either answer to Q2 and starts only once Mitch picks one.

## Spec dispositions

Searches run on 2026-12-22 over `openspec/specs` and every active change's deltas, including BI-077's plan on its branch: the brief's `/6` grep; each retired version and profile string; behaviour searches for the Inventory stage and step, earlier inputs and pipelines, configurations that do not seal `/7`, lanes and the aggregate lane flag, legacy formats, outdated guests and images, rollback, older builds and read levels, retired setting names, agent sessions not existing, rotated regions and recipes, byte stability and digests, and cutover and earlier runs.

### Deltas in this change

| Capability and requirement                                                     | Operation | PR   | Why                                                                                           |
| ------------------------------------------------------------------------------ | --------- | ---- | --------------------------------------------------------------------------------------------- |
| `header-workflow-status` "An idle summary needs proof"                         | MODIFIED  | PR-B | The aggregate lane flag goes; a slot is the only held capacity                                |
| `processing-lot-forming` "One Examine lead session per batch"                  | MODIFIED  | PR-B | The saved-default condition applies to provider profiles only (`examine-trigger.service.ts:133-139`) |
| `review-records` "Steering routed to the proposing step"                       | MODIFIED  | PR-B | "When agent sessions don't exist" is unreachable; Ask follows the step's open session         |
| `review-workspace` "Review map"                                                | MODIFIED  | PR-B | Same; the instruction field follows the lead session (`TellExamine.tsx:49-58`)                |
| `processing-agent-sessions` "Configurable VM evidence delivery"                | MODIFIED  | PR-C | The `legacy` format is refused                                                                |
| `shared-vm-execution` "Tool workers negotiate evidence release confirmation"   | MODIFIED  | PR-C | Same                                                                                          |
| `shared-vm-execution` "Guest-staged evidence matches the delivered image"      | MODIFIED  | PR-C | Same                                                                                          |
| `header-workflow-status` "Stage rows in workflow details"                      | MODIFIED  | PR-E | No batch keeps an Inventory row                                                               |
| `review-records` "Locations view"                                              | MODIFIED  | PR-E | No batch has the Inventory step's ask box                                                     |
| `processing-workspace` "Inventory step page", "Inventory session drawer"       | REMOVED   | PR-E | Only `/6` batches had the Inventory step                                                      |
| `processing-stage-pipeline` "Structured catalogue proposals"                   | REMOVED   | PR-G | `native-agent/2` proposal shape; BI-077 hands it here                                         |
| `processing-stage-pipeline` "Successors start on a stable identity"            | MODIFIED  | PR-G | Its earlier-input scenario restated for a `/7` lot                                            |
| `processing-agent-sessions` "Stage sessions get only live groups' instructions" | MODIFIED | PR-G | The `/6` branch and its scenario half go                                                      |
| `processing-coordination` "Processing start command"                           | MODIFIED  | PR-G | The earlier-input start and Inventory go                                                      |
| `processing-match` "Approval checks the latest search"                         | MODIFIED  | PR-G | No configuration changes from not sealing `/7` to sealing it                                   |
| `approval-preparation` "Confirmed images and gap fills become effects"         | MODIFIED  | PR-G | The retained `/6` lot on effects `/3` cannot exist                                            |

### Deferred spec deltas

PR-Z adds each once its holder has synced, unless the holder has removed the text itself.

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
| `apply-execution` "Apply supported capability scope" (effects `/1`–`/3`, the `/2`→`/3` switch scenarios, `owned-fake-stock/1`, `owned-fake-media/1`) | BI-042, BI-043 | Rewrite for `/4` and later only (PR-K, PR-L); BI-043's delta still lists `/1`–`/3` (Q5) |
| `inventory-target-protection` "Target effect capability gating" (first and third effects version scenarios) | BI-042, BI-043 | Same (PR-L)                                                                      |
| `changes-commit` "Added" (import-reference check before `/4`)                                                 | BI-042                                                   | Remove the before-`/4` condition (PR-L)                                               |
| `processing-agent-sessions` "Resume idle sessions for pending input" ("Chat during the cutover drain")        | BI-072                                                   | The scenario already says no fence exists; recheck after PR-B drops the fence table    |
| `shared-vm-execution` "Relays carry concurrent turns", "Relays start guests only on demand", "Read-only provider sign-in status", "Model lists read without a provider turn" (older guest images) | BI-040, BI-034 | Unaffected by PR-C (D5); PR-D rechecks the rollback scenarios |
| `processing-agent-sessions` BI-032 "Every surface renders the session's continuation" ("A build that doesn't read continuations") | BI-032 | Remove with the read levels (PR-O); PR-O waits for this sync |
| `live-updates` "Live authorized channel" ("Protocol mismatch" names `/1` and `/2`)                            | BI-028                                                   | Unaffected: the refusal stays, with a test using another version                      |

### Unaffected hits

- `capture-media` "Media immutable derived crops": unaffected by PR-M (`documentary-crop/1` has no producer and no scenario names it; "Crop then rotate" holds for `/2`). PR-N's delta depends on Q2.
- `processing-agent-sessions` "VM web tool sessions run under the stage profile": its refusal of `shared-vm-agent/2` and `/3` stays, tested through the configuration check, without profile rows.
- `processing-agent-sessions` "Legacy conversation compatibility": applies to any pre-policy conversation, not a retired version.
- `processing-match` "Lots the operator adds", "Processing › Match"; `processing-stage-pipeline` "Evidence-based currentness", "Identify first when nothing can be searched"; `processing-agent-sessions` "Typed stage outputs": their "`/7`" or "configuration that seals `/7`" conditions stay true of every batch. Simplifying them is optional wording.
- `header-workflow-status` "Active-agent occupancy and scoped freshness" (BI-028), `provider-runtime` "Restart with an occupied lane", `processing-agent-sessions` "Held capacity writes need the supervisor lock", `ui-design-system` "Research lanes": these lanes are session slots and relay lanes, which stay.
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
| `processing_job.stage` CHECK                                              | Allowed stages                                              | Processing                                        | —                                              | Processing                             | PR-B: no `reading`, `identifying`. PR-G: no `inventory`                  | PR-B, PR-G |
| `processing_profile` rows and `processing_profile_version_pair_check`     | Profiles an attempt can bind                                | Migrations                                        | PR-B: `native-agent/1`, `shared-vm-agent/2`, `/3`, `synthetic-research/1`, `/2`, `restricted-research-stub/1`. PR-G: `native-agent/2`, `shared-vm-agent/1` with their stage instructions | Attempts, configuration | Only selectable profiles exist                        | PR-B, PR-G |
| `processing_input` manifests                                              | Sealed session input                                        | Processing, `/7` only                             | Wipe                                           | Sessions, currentness                  | No `bench-intake-input/6`                                                 | PR-G |
| `processing_proposal.value ->> 'schema_version'`                          | Proposal kind                                               | Stage outputs                                     | Wipe                                           | `selectProposalKinds`, currentness     | Always present; no `/1` default, no `/5` or `/6`                          | PR-G |
| `manual_review.dependency_bytes/digest`, `capture_issue_disposition.dependency_digest` | Review subject facts and their digest            | Review (D2)                                       | Wipe                                           | Review authority, operator review      | One version per document, fields always present                          | PR-H, PR-I, PR-J |
| `manual_preparation.dependency_bytes/digest`, `manual_prepare_command.dependency_bytes/digest` | Selection document                       | Review (D2)                                       | Wipe                                           | Preparation, approval, runs            | `manual-selection/3` only                                                 | PR-H |
| `media_command_binding.manifest_bytes`, `manual_preparation_media.manifest_bytes` | Media input manifest                                | Media (D2)                                        | Wipe                                           | Processing, Review                     | `media-inputs/3` only; a Part attachment is refused by its destination   | PR-H |
| Batch-level `capture_context` (`subject_id IS NULL`)                      | Context derived from the settings intent                    | Nothing (D7)                                      | Wipe                                           | Nothing; readers derive from the intent | No derived copy is stored                                                 | PR-J |
| `agent_settings` rollback columns (provider, authentication, model)       | Selection for a build before independent providers          | Dropped                                           | Migration                                      | Nothing                                | Per-provider settings only                                               | PR-D |
| `executor_deployment` rows and `capability` CHECK; `0065` partial indexes; `executor_retained_deployment`, `executor_effects_cutover`, `executor_effects_switch` | Deployments and the `/2`→`/3` cutover | PR-K drops cutover and retained state; PR-L deletes `/1`–`/3` rows and narrows the CHECK | Migrations (D6) | Execution, review | One deployment per target; capabilities `/4` and later | PR-K, PR-L |
| `media_version` and derived recipe bytes, `processing_figure_render`      | Derived image recipes                                       | Media, decoder                                    | Wipe                                           | Decoder, figures                       | PR-M: no `documentary-crop/1` (and `bench-intake-view/1` if folded). PR-N: per Q2 | PR-M, PR-N |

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
| PR-J | Batches                                                                                                                                              | Batch-level context rows go; review and input digests change                            |
| PR-K | Batches; `executor_retained_deployment`, `executor_effects_cutover`, `executor_effects_switch` and their deployments' claim rows                     | The tables are dropped; runs and approvals reference deployments                        |
| PR-L | Batches; `executor_deployment` rows with `owned-fake-stock/1`, `owned-fake-media/1` (if D8 removes it), `owned-fake-effects/1`–`/3` or `bench-effects/1`–`/3`, with their `executor_target_claim` and `executor_origin_target` rows | The capability CHECK narrows |
| PR-M | Batches                                                                                                                                              | Derived versions and figure renders may hold the removed recipes                        |
| PR-N | Batches                                                                                                                                              | Derived versions hold rotated-region recipes                                            |
| PR-O | None                                                                                                                                                 | Reads only                                                                              |

## Effect on other changes

- **BI-077:** PR-E, PR-F and PR-G follow its PR-D. Its design D7 leaves the plain provider route here (PR-F); BI-078 expects BI-077 to remove it (Q1).
- **BI-078:** its conditions cite "PR-A, PR-B" for the guest-protocol item and "PR-C" for the outdated-image guards, expecting `noteOutdatedLane` deleted. Here the guest-protocol item is PR-A alone (delivered), PR-C keeps the outdated report (D5), and PR-F removes the plain lane route. BI-078 should wait for PR-A, PR-C and PR-F and move `noteOutdatedLane` (Q6).
- **BI-079:** its PR-B and PR-C wait for "BI-011's `/6` removal", which is PR-G (and PR-F for `requirePreviewRelay`). `TODO(#386)` in `requireCurrentReliance` goes with PR-G.
- **BI-080:** PR-G removes the `/6` opening branches in the runner; whichever lands second rebases.
- **BI-081:** keeps `useLegacySubjectRedirect`, consistent with this plan.
- **BI-042:** PR-E (#1145) also edits this change's README and `.openspec.yaml` conditions; whichever lands second rebases. Its notes' cutover estimate is PR-K.
- **BI-043:** its design relies on a generalised cutover BI-042 no longer builds, and its deltas list `/1`–`/3`; see Q5.
- **BI-034:** its PR-E is no longer needed; its `/6` requirements are in "Deferred spec deltas".

## Verification strategy

Every PR runs `pnpm test`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`, `pnpm contracts:check` when contracts change, the frontend typecheck, lint, tests and build when the frontend changes, `pnpm docs:check`, and the named PostgreSQL and functional files with `pnpm db:intake test:files`; the full tiers run in CI. Each removal is checked by:

- a `git grep` for the removed identifiers outside applied migrations and archives, recorded in the PR body;
- a migration test (`tests/db/`) that the new migration applies on a migrated database, narrows the CHECK and drops what it names, and that it fails, without deleting anything, when a retained row still references a retired profile or deployment;
- the refusal tests a spec requires, kept or rewritten onto a version that is not a removed literal;
- regression tests where a rule replaces a fork: D4's Part-attachment refusal on `/3`; D2's document bytes with absent parts; D5's earlier `bench-lane/` offer reported outdated; D7's derived context equal to what the dual write stored.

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
| `capture-media-pipeline`                                                    | PR-M and PR-N's recipes                                          | `media-renditions.functional.test.ts`, `media.spec.ts`                                                           |
| `settings-agents`, `vm-setup`                                               | PR-D's settings columns and credential import                    | `settings.service.save-receipts.integration.test.ts`, `credential-routes.integration.test.ts`                     |
| `access-bootstrap`, `live-updates`                                          | PR-O's read levels                                               | `App.bootstrap.feature.test.tsx`, `live.integration.test.ts`                                                     |

No flow is created or retired.

## Migration, rollout and recovery

Each PR with a migration adds one forward migration at the next free number; none edits an applied migration. Rollout per PR: merge, stop `pnpm dev`, run the wipe the table above names, start. A database that was not wiped is refused at startup by the migration's foreign-key failure, with the remedy in the PR body and `docs/development.md` (AGENTS.md "Database contents": never delete retained data to resolve startup failure). There is no rollback path: reverting a PR means restoring the code and wiping again.

Once real batches exist, this plan's remaining PRs must be replanned: AGENTS.md then requires migrating or preserving compatibility instead of wiping.

## Risks and open decisions

- **Drift while PRs wait.** Several PRs wait weeks. Each re-runs the brief's search at its start, re-reads its delta against `main`, and records new hits.
- **A newest version that cannot express the empty case** (D2): the PR bumps the family and records why.
- **`owned-fake-media/1` still needed by `/4`** (D8): PR-L keeps it for `/4` and records why.
- **Deferred deltas never added:** PR-Z's checklist lists each, and the archive's overlap check fails on a pending requirement.

Questions for Mitch:

- **Q1. Who removes the plain provider route?** This plan gives it to BI-011 PR-F, as BI-077 D7 proposes; BI-078 expects BI-077 to. Recommendation: BI-011 PR-F, so BI-077's cutover stays small; BI-078 then waits for PR-F.
- **Q2. Rotated regions.** Either give `/2` arbitrary rotation (an angle field replacing quarter turns plus straightening for operator crops, in contracts, decoder and crop dialog; about M), or narrow "Media immutable derived crops" to quarter turns plus 15° and drop oblique operator selections. Recommendation: extend `/2`, because the crop dialog offers any angle today and narrowing removes an operator capability.
- **Q3. The `legacy` server mode in frontend feature tests** proves an open tab survives a rollback to a build from before histories. Recommendation: remove it in PR-O, since rolling back below histories is no longer supported.
- **Q4. Old-link redirects.** Kept, because five requirements require them. Recommendation: keep; say if they should go, and PR-O can remove the requirements and the code.
- **Q5. BI-043's deltas** list effects `/1`–`/3` in "Apply supported capability scope" and "Target effect capability gating", and its design relies on a cutover BI-042 no longer builds. Recommendation: BI-043's rework drops `/1`–`/3`, so PR-L's delta does not wait for BI-043 to sync.
- **Q6. BI-078's labels.** It cites PR-A and PR-B as the guest-protocol item and PR-C as deleting `noteOutdatedLane`. Recommendation: BI-078 waits for PR-A, PR-C and PR-F and moves `noteOutdatedLane`, which stays (D5).
