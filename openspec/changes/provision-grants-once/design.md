# Design assessment

## Context and grounding

The [proposal](proposal.md) describes the problem: grants come from per-area functions that callers compose in their own order, deployments provision one login out of seven, and upgrades depend on hand-written refresh steps. This assessment defines the matrix, the provisioning function, where it runs, how it is tested and how the work is sliced.

Complexity: moderate. The SQL is simple, but the change touches every runtime role, the deployment upgrade path and about 40 test files, and it must not change any role's privileges. The plan therefore pins today's catalogue first and moves callers only behind that test.

Evidence used throughout:

- The grant functions and their callers, cited by `file:line` in the [current matrix](#current-matrix) below.
- A characterization run for this plan: a scratch database on the test server (PostgreSQL 17.10) migrated to `0066`, each of today's role compositions granted to a fresh role, and the catalogue read back with `aclexplode` over `pg_class.relacl`, `pg_attribute.attacl`, `pg_proc.proacl`, `pg_namespace.nspacl` and `pg_database.datacl`, plus `pg_auth_members` and `pg_default_acl`. Its counts appear in the proposal; the database and roles were dropped afterwards.

## Goals and constraints

- Every role keeps exactly today's privileges until a separate change decides otherwise ([proposal: non-goals](proposal.md#scope-and-non-goals)).
- One function provisions every runtime login; development setup, the two development scripts, deployment provisioning, the Apply upgrade step and the test fixtures call it ([spec: one matrix](specs/runtime-access-provisioning/spec.md)).
- A rerun is safe. Provisioning only adds. `check` reports privileges the matrix does not allow, and removing them is out of scope: the operator removes them by hand after reading `check` (a follow-up in the [register](../../../docs/tech-debt.md)).
- Deployment `check` reads only, and an invalid manifest changes nothing.
- Web startup and workers never provision (`openspec/specs/operations-backup-restore/spec.md`, "Operations explicit migration step").
- The Apply upgrade's confirmation that the earlier writer has exited keeps its meaning (`execution/ARCHITECTURE.md`, "Switch"; `execution/cutover-bind.service.ts:59`).
- The PG tier creates many databases, so provisioning a fixture must cost no more than today.

## Current matrix

This is today's role-to-privilege matrix, written as the grant sets the code already has. A **grant set** is one function, or one purpose branch of a function. A **role kind** is the union of sets one runtime login receives. Every row cites the statement that creates it. Statements guarded by `to_regclass` are marked *(if present)*. Paths are under `intake-server/src/` unless stated.

### Role kinds

| Kind | Runtime login | Sets | Provisioned today by | Entries / objects |
| --- | --- | --- | --- | --- |
| `api` | web API (`main.ts`), deployment `intake_api` | `foundation`, `capture`, `manual-api`, `media-api`, `processing-api` | `operations/deployment-provision.service.ts:25-29`, `dev/setup.ts:175-180`, `dev/readonly-setup.ts:43-47` | 372 / 167 |
| `agent-runner` | session coordinator (`INTAKE_AGENT_DATABASE_URL`) | `processing-runner` | `dev/setup.ts:70,181`, `dev/readonly-setup.ts:49`; hand-provisioned in deployment | 186 / 107 |
| `agent-writer` | Examine writer (`INTAKE_AGENT_WRITER_DATABASE_URL`) | `agent-writer` | `dev/agent-writer.ts:124`; hand-provisioned in deployment | 202 / 104 |
| `media-worker` | media worker and `figure-render` | `media-decoder`, `projection`, `capture-read`, `media-worker` | `dev/setup.ts:73-76,182-185`, `dev/readonly-setup.ts:51-54`; hand-provisioned | 93 / 59 |
| `media-gc` | optional separate `media:gc` login | `media-gc` | hand-provisioned only (README line 262) | 8 / 7 |
| `manual-runner` | Apply runner (`runnerDatabaseUrl`) | `manual-runner` | `operations/retained-apply.service.ts:16`, `tests/support/manual.ts:203` | 71 / 63 |
| `apply` | Apply writer child (`applyDatabaseUrl`) | `manual-apply` | `operations/retained-apply.service.ts:17`, `tests/support/manual.ts:203` | 79 / 61 |
| `scheduler` | DBOS system database user | `scheduler` | `dev/readonly-setup.ts:41`, `tests/support/manual.ts:201`, `tests/support/processing.ts:130` | 1 / database |

Entry counts are distinct privileges on distinct objects or columns, from the characterization run. Development's fake target also has a `fake` login over `fake_*` tables (`dev/setup.ts:78-100`); those tables come from test fixtures, not migrations, so they stay outside the matrix.

### Foundation, projection and capture sets

| Set | Objects | Privileges | Source |
| --- | --- | --- | --- |
| `projection` | schema `public` | USAGE | `operations/grants.ts:9` |
| `projection` | `operator`, `target`, `target_context`, `ui_stream`, `ui_event` | SELECT | `operations/grants.ts:10` |
| `projection` | `ui_event`; `ui_stream` | INSERT; UPDATE(`head`) | `operations/grants.ts:11-12` |
| `foundation` | schema `public` | USAGE | `operations/grants.ts:20` |
| `foundation` | `schema_migration`, `operator`, `target`, `target_context`, `command`, `outbox`, `idempotency_record`, `ui_stream`, `ui_event` | SELECT | `operations/grants.ts:21` |
| `foundation` | `command`, `outbox`, `idempotency_record`, `ui_stream`, `ui_event` | INSERT | `operations/grants.ts:22` |
| `foundation` | `outbox` (every column); `ui_stream` | UPDATE; UPDATE(`head`) | `operations/grants.ts:23-24` |
| `capture-read` | 25 `capture_*` tables, `capture_source` to `capture_fill_confirmation` | SELECT | `capture/grants.ts:9-15` |
| `capture-read` | `media_version`; `media_evidence_removal` | SELECT(`id`, `batch_id`, `evidence_id`); SELECT | `capture/grants.ts:17-18` |
| `capture-input-locks` | `capture-read`; `capture_batch`; `capture_subject` | UPDATE(`revision`); UPDATE(`id`) | `capture/grants.ts:23-25` |
| `capture` | `capture-read`; `media_group`, `media_group_history`; `media_version` | SELECT; SELECT(`id`, `batch_id`, `evidence_id`, `media_type`) | `capture/grants.ts:30-32` |
| `capture` | `agent_settings`, `agent_provider_settings`; `batch_defaults` | SELECT; SELECT, INSERT, UPDATE(`revision`, `location_pk`, `supplier_pk`) | `capture/grants.ts:34-35` |
| `capture` | 19 `capture_*` tables | INSERT | `capture/grants.ts:37` |
| `capture` | `capture_batch`, `capture_subject`, `capture_lot` | column UPDATEs (4, 2 and 9 columns) | `capture/grants.ts:38-40` |
| `capture` | `capture_edit_publication` | INSERT, DELETE, SELECT(`id`) | `capture/grants.ts:41-42` |
| `capture` | `capture_evidence_observation`; `capture_lot_evidence_observation` | INSERT, DELETE, UPDATE(7 columns); INSERT, DELETE, UPDATE(`status`, `revision`) | `capture/grants.ts:43-45` |
| `capture` | `capture_evidence_observation_correction`, `capture_lot_reexamine`; `capture_fill_confirmation` | INSERT | `capture/grants.ts:47,49` |
| `capture-agent-writes` | role `intake_agent_writer_marker` (created if missing, NOLOGIN) | membership | `capture/grants.ts:58-63,78` |
| `capture-agent-writes` | `capture-read`; `capture_subject`, `capture_part`, `capture_lot`, `capture_revision`, `capture_evidence_observation`, `capture_lot_evidence_observation` | INSERT | `capture/grants.ts:64-66` |
| `capture-agent-writes` | `capture_evidence_observation`, `capture_subject`, `capture_lot`, `capture_lot_evidence_observation`, `capture_batch` | column UPDATEs (4, 3, 6, 2 and 2 columns); DELETE on `capture_lot_evidence_observation` | `capture/grants.ts:67-71` |
| `capture-agent-writes` | `capture_edit_publication`; `capture_lot_reexamine`, `capture_evidence_observation_correction` | INSERT, DELETE, SELECT(`id`); INSERT | `capture/grants.ts:72-77` |

### Execution and manual sets

| Set | Objects | Privileges | Source |
| --- | --- | --- | --- |
| `executor-common` | schema `public`; `operator`, `target`, `target_context`, `command`, `outbox` and 12 `executor_*` tables | USAGE; SELECT | `execution/grants.ts:14-15` |
| `executor-common` | `media_store_identity`, six `executor_attachment*` tables, `media_approval_pin`, `media_version`, `media_blob` *(if present)* | SELECT | `execution/grants.ts:19-21` |
| `executor-common` | eight supported-effect tables; `executor_supported_conflict`; five cutover tables; `executor_record_identity` *(each if present)* | SELECT | `execution/grants.ts:36,53,64,75` |
| `executor-approval` | `executor_attachment`, `executor_attachment_recovery`, `media_approval_pin`; four supported-effect tables; `executor_record_identity` *(if present)* | INSERT | `execution/grants.ts:24,40,77` |
| `executor-approval`, `executor-apply` | `target`; `executor_run`; `executor_guard` | UPDATE(`revision`); UPDATE(`id`); UPDATE(`active_run`) | `execution/grants.ts:84-86` |
| `executor-approval` | `executor_guard`, `executor_approval`, `executor_run`, `executor_operation`, `executor_cancel`, `executor_recovery`, `command`, `outbox`; `executor_cancel_id_seq` | INSERT; USAGE | `execution/grants.ts:93-94` |
| `executor-apply` | four attachment journal tables; four supported journal tables; `executor_supported_conflict`; `executor_target_claim` *(if present)* | INSERT | `execution/grants.ts:27-29,45,55,68` |
| `executor-apply` | `executor_intent`, `executor_result`, `executor_effect`, `executor_verification` | INSERT | `execution/grants.ts:89` |
| `executor-delivery` | `outbox` | UPDATE(`delivery_attempts`, `acked_at`, `conflict_code`) | `execution/grants.ts:81` |
| `manual-common` | 11 `manual_*` tables | SELECT | `review/grants.ts:10-12` |
| `manual-common` | `manual_preparation_media`, `media_evidence`; transfer reads; list reads and `manual_match_validation`; `manual_match_finding_page` *(each if present)* | SELECT | `review/grants.ts:17,26-28,39-41,59` |
| `manual-api` | the same four groups, `manual_preparation_issue_page` *(each if present)* | INSERT (and SELECT on the issue page) | `review/grants.ts:19,30-32,43-45,53,61` |
| `manual-api` | `media_batch` *(if present)*; `executor-common`, `executor-approval` | SELECT | `review/grants.ts:67,69` |
| `manual-api` | 11 `manual_*` tables; `manual_dispatch_sequence_seq` | INSERT; USAGE | `review/grants.ts:70-71` |
| `manual-apply` | `manual-common`, `executor-common`, `executor-apply` | — | `review/grants.ts:73` |
| `manual-runner` | `manual-common`, `executor-common`, `executor-delivery`, `projection`; `manual_dispatch` | UPDATE(`state`, `safe_code`) | `review/grants.ts:75-77` |
| `scheduler` | current database | CREATE (DBOS creates and owns its `dbos` schema) | `dev/readonly-setup.ts:41` |

### Media and research sets

| Set | Objects | Privileges | Source |
| --- | --- | --- | --- |
| `media-all` (purposes `api`, `decoder`, `processing`, `apply`) | 23 `media_*` tables listed at `media/grants.ts:3-6` | SELECT | `media/grants.ts:33` |
| `media-links` (all but `decoder`) | `capture_evidence_observation`, `capture_lot_evidence_observation` | SELECT | `media/grants.ts:36-38` |
| `media-api` | 18 `media_*` tables; `media_batch` | INSERT; UPDATE(`revision`) | `media/grants.ts:41-45` |
| `media-processing` | `media_command_binding`, `media_command_pin` | INSERT | `media/grants.ts:47` |
| `media-decoder` | `media_blob`, `media_version`, `media_decode_claim`, `media_decode_result`, `media_preview`, `media_preview_rendition`; `media_decode_command` | INSERT; UPDATE(`id`) | `media/grants.ts:49-52` |
| `media-decoder` | `media_decode_deferral`; `media_rendition_backfill` | SELECT, INSERT, DELETE; SELECT, INSERT, UPDATE(`outcome`, `retry_after`) | `media/grants.ts:54-57` |
| `media-decoder` | `processing_figure_render`; `processing_question_figure`, `processing_proposal_image`; `processing_figure_blob_release` | SELECT, DELETE, UPDATE(12 columns); SELECT; SELECT, INSERT, DELETE | `media/grants.ts:59-63` |
| `media-processing-reader` | schema `public`; 21 `media_*` tables (not `media_decode_claim` or `media_approval_pin`); the two evidence tables | USAGE; SELECT | `media/grants.ts:18-24` |
| `media-gc` | schema `public`; seven tables | USAGE; SELECT | `media/grants.ts:28-30` |
| `media-worker` | `media_batch` | UPDATE(`revision`) | `dev/setup.ts:76,185`, `dev/readonly-setup.ts:54` |
| `research` | `research_receipt` | SELECT (runner: and INSERT) | `research/grants.ts:8,10` |

### Processing sets

| Set | Objects | Privileges | Source |
| --- | --- | --- | --- |
| `processing-shared` (both purposes) | 41 agent and processing objects, including the five lot-group objects and the `processing_lot_work` view | SELECT | `processing/grants.ts:13-21` |
| `processing-shared` | `agent_session_lineage`; `processing_attempt_lot` | UPDATE(`created_at`); UPDATE(`state`, `ended_at`) | `processing/grants.ts:24-25` |
| `processing-shared` | `processing_match_binding(uuid)`, `processing_match_part_identifiers(jsonb)` | EXECUTE | `processing/grants.ts:27-28` |
| `processing-shared` | 11 core processing tables; `processing_lane`, `processing_message`, `processing_proposal`, `processing_question` | SELECT; INSERT | `processing/grants.ts:94-96` |
| `processing-shared` | `processing_job`, `processing_attempt`, `processing_lane`, `processing_question` | column UPDATEs (2, 2, 1 and 2 columns) | `processing/grants.ts:97-100` |
| `processing-api` | `research`, `media-processing` | — | `processing/grants.ts:12,102` |
| `processing-api` | `processing_match`, `processing_match_search`, three match record tables, `processing_match_own_part`, `processing_match_question` | INSERT and column UPDATEs | `processing/grants.ts:32-38` |
| `processing-api` | six `executor_*` tables, `manual_preparation` | SELECT | `processing/grants.ts:39-40` |
| `processing-api` | `agent_settings`, `agent_provider_settings`, `agent_session`, `agent_session_inbox`, `processing_proposal_stale`, `agent_session_inbox_withdrawal`; `agent_batch_pause` | INSERT; INSERT, DELETE | `processing/grants.ts:43-46` |
| `processing-api` | `agent_settings` (16 columns), `agent_provider_settings` (4 columns); `agent_settings_save_receipt` | UPDATE; SELECT, INSERT, DELETE | `processing/grants.ts:47-53` |
| `processing-api` | `request_model_catalog_refresh(uuid,uuid,uuid,text,text,boolean)` | EXECUTE | `processing/grants.ts:55` |
| `processing-api` | six input and job tables; `processing_job` (5 columns); `processing_lot_restart` | INSERT; UPDATE; INSERT | `processing/grants.ts:103-105` |
| `processing-runner` | `research` (with INSERT), `capture-input-locks`, `media-processing-reader` | — | `processing/grants.ts:12,107-108` |
| `processing-runner` | `agent_session` (12 columns) | UPDATE | `processing/grants.ts:59-60` |
| `processing-runner` | `agent_session_failure`, `agent_session_outbox`, `processing_proposal_stale` | INSERT | `processing/grants.ts:61` |
| `processing-runner` | `agent_session_inbox` | INSERT(`id`, `session_lineage_id`, `seq`, `kind`, `payload`, `idempotency_key`); denied `actor_id` | `processing/grants.ts:63` |
| `processing-runner` | `agent_session_cursor`; `processing_group_control_cursor` | INSERT, UPDATE(`acked_seq`, `acked_at`); INSERT, UPDATE(`acked_seq`) | `processing/grants.ts:64-65` |
| `processing-runner` | `agent_session_inbox_release`; `agent_session_resume` | INSERT; INSERT, UPDATE(`from_state`), DELETE | `processing/grants.ts:67-68` |
| `processing-runner` | `agent_session_ack`, `processing_question_replacement`, `processing_question_basis`, `processing_identity_basis`, `processing_question_figure`, `processing_figure_render`, `processing_proposal_image`, `processing_identity_work`, `processing_proposal_match` | INSERT | `processing/grants.ts:70-82` |
| `processing-runner` | `processing_match`; `processing_attempt_mode`; `processing_figure_render` | UPDATE(`updated_at`); INSERT, UPDATE(`continued`); UPDATE(`requested_at`) | `processing/grants.ts:81,84,86` |
| `processing-runner` | `agent_slot`; `processing_brief_view`; `agent_model_catalog` | INSERT, UPDATE, DELETE; INSERT, DELETE, UPDATE(`read_at`); INSERT, UPDATE | `processing/grants.ts:87-91` |
| `processing-runner` | `operator`, `target`, `target_context`, `command`, `outbox`, `ui_stream`, `ui_event` and 13 capture tables | SELECT | `processing/grants.ts:110-112` |
| `processing-runner` | `ui_event`; `ui_stream`; `outbox`; `capture_batch` | INSERT; UPDATE(`head`); UPDATE(3 columns); UPDATE(`revision`) | `processing/grants.ts:113-115` |
| `agent-writer` | `projection`, `capture-agent-writes`, `media-processing` | — | `processing/grants.ts:129-131` |
| `agent-writer` | 49 agent, processing and `command` objects | SELECT | `processing/grants.ts:132-141` |
| `agent-writer` | `agent_session_lineage`, `processing_attempt_lot`, `processing_lot_group`; their lock and state columns | INSERT; UPDATE(`created_at`), UPDATE(`state`, `ended_at`) | `processing/grants.ts:144-146` |
| `agent-writer` | `processing_job` (4 columns, then `state`, `revision`, then `current_attempt_id`) | UPDATE | `processing/grants.ts:147,162,171` |
| `agent-writer` | `processing_match`, `processing_match_search`, `processing_identity_work_settlement`, `processing_match_question` | INSERT and column UPDATEs | `processing/grants.ts:149-157` |
| `agent-writer` | the two match functions | EXECUTE | `processing/grants.ts:158-159` |
| `agent-writer` | eight proposal, question and outbox tables; `processing_attempt`, `processing_question`; `agent_session` | INSERT; column UPDATEs; UPDATE(`progress`) | `processing/grants.ts:160-167` |
| `agent-writer` | `processing_job`, `processing_attempt`, `processing_input`, `processing_input_page`, `command`, `outbox`, `agent_session`, `agent_session_inbox_withdrawal` | INSERT | `processing/grants.ts:170` |
| `agent-writer` | `agent_session_inbox` | INSERT(same six columns as the runner); denied `actor_id` | `processing/grants.ts:172` |

### Objects no role may use, and guards outside grants

| Object | Status | Source |
| --- | --- | --- |
| `executor_origin_target`, `processing_transition_sequence_seq` | owner only; reached through `SECURITY DEFINER` triggers | `migrations/0065_effects_cutover.sql:31`, `migrations/0006_processing.sql:117-138` |
| 13 `SECURITY DEFINER` functions | `REVOKE ALL ... FROM PUBLIC` in their migration | for example `migrations/0062_lot_groups.sql:23,66`, `migrations/0043_agent_model_catalog.sql:65` |
| `executor_deployment_origin_target()` | `SECURITY DEFINER`, not revoked from `PUBLIC` | `migrations/0065_effects_cutover.sql:56-57` |
| `processing_lot_group`, executor journals, capture identity, retained notes and others | writes refused by triggers whatever the grants; 141 `CREATE TRIGGER` statements across the migrations | for example `migrations/0062_lot_groups.sql` |
| schema `public`; current database | `PUBLIC` holds USAGE; `PUBLIC` holds CONNECT and TEMP (PostgreSQL defaults, unchanged) | characterization run |

### Characterization findings

Inconsistencies:

- **Six of seven deployment logins have no provisioning code.** `deployment-provision.service.ts` creates and grants `intake_api` only. The coordinator, Examine writer, media, Apply and scheduler logins are granted by hand, and five README notes ask for a hand refresh after migrations `0038`, `0041`, `0042`, `0045` and `0049`.
- **The media worker's `UPDATE(revision) ON media_batch` is in no grant function.** It is written out at three source sites and one test (`tests/media/figure-renders.functional.test.ts:359`).
- **Test API roles are narrower than the deployed API role.** `tests/support/processing.ts:124-127` omits `manual-api` and `media-api`, and about 30 test sites add them back by hand. `tests/support/manual.ts:188` adds `SELECT ON processing_job, processing_question` by hand.
- **One `SECURITY DEFINER` function keeps `PUBLIC` EXECUTE.** `executor_deployment_origin_target()` (`0065`) was not revoked, unlike the other 13. It is a trigger function, so it cannot be called directly; the inconsistency is the risk.
- **Explicit `USAGE ON SCHEMA public` grants change nothing**, because `PUBLIC` already holds USAGE. The coordinator receives it only through `media-processing-reader`.
- **`grantMedia`'s `apply` purpose has no caller.**
- **The grant functions never revoke.** Rerunning development setup keeps whatever older code granted.
- **Two development scripts also grant.** `scripts/dev-services.cjs:215-220` grants `foundation` to `intake_dev_app` as the non-superuser `intake_dev_migrator`, and `scripts/capture-setup.cjs:11-36` grants `foundation` and `capture` inside its own transaction on a `max: 1` pool.
- **A restored database loses the migrations' function revokes.** Archives are dumped and restored with `--no-acl` (`operations/pg-tools.ts:86,95`), so all 14 definer functions become executable by `PUBLIC`, and the restored ledger stops the migrations that revoked them from running again.

Roles with more than they may need (unverified; this change keeps them):

- The API's `foundation` set updates every `outbox` column (`operations/grants.ts:23`); the delivery and coordinator roles update three.
- The API gets `processing-shared`'s `UPDATE(created_at)` on `agent_session_lineage` and `UPDATE(state, ended_at)` on `processing_attempt_lot` (`processing/grants.ts:24-25`). The comment explains both for inbox appends and lot membership; whether the API path takes those locks has not been checked.
- Every login on a shared PostgreSQL server can connect to every intake database and create temporary tables there (`PUBLIC` CONNECT and TEMP). It has no table privileges there.

Missing grants: none found. Every object in `public` is either granted to at least one kind or reached only through the definer triggers above.

Corrections to the BI-022 session's account (checked against the code at `086e8d39`):

- The coordinator does not get INSERT on `agent_session_lineage`, `processing_attempt_lot` or `processing_lot_group`, nor `UPDATE(unclaimed_since, queue_generation, retry_match, step_instructions)` on `processing_job`. Those belong to the Examine writer (`processing/grants.ts:144,147`) and, for the job columns, the API (`:104`).
- `UPDATE(created_at)` on the lineage and `UPDATE(state, ended_at)` on attempt lots are in the shared block, so both the API and the coordinator have them.
- Its other points hold: SELECT on the lot-group objects for both purposes; the control cursor grants; the API's `processing_lot_restart` INSERT; the `to_regclass`-guarded cutover SELECTs with INSERT on `executor_target_claim` for `apply` only; no runtime grant on the fence, switch, retirement or retained-deployment tables; `processing_lot_group` immutable by trigger; the runner's inbox INSERT without `actor_id`; the two `0062` functions revoked from `PUBLIC`; #338 touches no migration, grant file, `deployment-provision.service.ts` or `dev/setup.ts`.


## Decisions and alternatives

### Code, held as data

The matrix is TypeScript data under `intake-server/src/operations/access/`, one file per area (`foundation.ts`, `capture.ts`, `execution.ts`, `manual.ts`, `media.ts`, `processing.ts`, `agents.ts`), with `kinds.ts` composing sets into role kinds. `provision.ts` renders and applies it. Per-area files keep concurrent plans that add tables in different areas from editing the same file.

The module stays erasable TypeScript (no enums, namespaces or parameter properties), because `scripts/dev-services.cjs` and `scripts/capture-setup.cjs` load it through Node's native type stripping (`intake-server/README.md:34`).

Rejected:

- A SQL file or `plpgsql` procedure created by a migration. Migrations are immutable, so every matrix change would need a migration, and role names are runtime input. The tests could not read the matrix as data.
- A declarative schema tool. See the proposal's [reuse assessment](proposal.md#reuse-and-dependency-assessment).

### Matrix shape

Each object appears once. A row names the object, its type, the privileges each set holds on it, and any deliberate denials:

```ts
{
  object: 'agent_session_raw_output',
  type: 'table',
  columns: ['id', 'attempt_id', 'turn_count', 'captured_at', 'meta', 'provider', 'settled_state', 'capture'],
  grants: {
    'processing-runner': { insert: 'table', select: ['attempt_id', 'turn_count', 'captured_at'], delete: 'table' },
    'processing-api': { select: 'table' },
  },
  denials: [
    { sets: ['processing-runner'], privileges: ['select'], columns: ['capture', 'meta', 'provider', 'settled_state'], reason: 'the sweep must not read captured text' },
    { sets: ['processing-runner', 'processing-api'], privileges: ['update'], reason: 'captures are immutable' },
  ],
}
```

The columns in that example are illustrative; BI-029 fixes them. The rules:

- **Exactness.** A set holds exactly the privileges its rows grant, never with grant option. Anything absent is denied, so `denials` adds no enforcement: it records intent, the reason, and what a reviewer must not "fix".
- **Column scope.** A grant is `'table'` (every column, including columns added later) or a column list. A table that any set grants by column lists all its columns in `columns`, so a migration that adds a column fails the classification test until the row is updated and each column-scoped set's decision is made. That is how BI-028 PR-B4's three new `agent_session_inbox` columns stay out of the coordinator's and writer's INSERT: the row must list them, and the catalogue test proves the column grants exclude them.
- **Owner-only objects.** `grants: {}` with an `ownerOnly` reason, for objects like `executor_origin_target`.
- **Functions.** EXECUTE grants by set, and the expected `PUBLIC` EXECUTE state (`revoked` or `default`). Migrations set that state; provisioning checks it, and only the trusted [post-restore step](#restoring-migration-owned-function-privileges-and-scheduler-state) writes it.
- **Write guards.** An optional `writeGuard` naming the trigger that refuses writes whatever the grants. The test checks the trigger exists; provisioning does not depend on it.
- **Schema and database.** USAGE on `public` for the sets that grant it today; CREATE on the database for `scheduler`; the expected `PUBLIC` privileges, checked only.
- **Memberships.** `capture-agent-writes` grants membership in `intake_agent_writer_marker` with its options: INHERIT TRUE, which `is_agent_writer()` needs because it tests inherited USAGE (`migrations/0019_evidence_observations.sql:103-113`); SET and ADMIN as the PR-1 snapshot records today's grant (PostgreSQL 17's defaults are SET TRUE and ADMIN FALSE). Provisioning creates the marker NOLOGIN if missing. Membership is cluster-wide, so `grant` adds it only to a login dedicated to the writer (see [direct privileges](#direct-privileges-and-effective-access-are-checked-separately)), `check` reports an extra membership, and nothing in this change removes it.
- **Role settings.** Rows such as `{ kind: 'agent-runner', parameter: 'log_parameter_max_length', value: '0' }`, applied with `ALTER ROLE <login> IN DATABASE <db> SET`. Scoping to the database keeps a shared server's other databases unaffected. PostgreSQL applies it when that login starts a session in that database, so BI-029's `current_setting` check reads it on a fresh connection; `SET ROLE` does not apply it.
- **Fixture fake objects.** Test fixtures and development's fake target create `public.fake_*` tables and sequences that no migration creates, for example `tests/support/manual.ts:132-141` through the admin pool with no fake login, and `dev/setup.ts:78-100`. In `current` mode, `grant` and `check` refuse an unclassified object (`access_object_unclassified`), with one narrow exception that needs no fake login:
  - the request sets `fixtureFakes: true`, which only the test-support entry and development setup accept, never deployment;
  - every `target` row in the database has profile `owned-disposable`;
  - the object's name matches `^fake_[a-z_]+$` and the provisioning role owns it.

  Their grants stay with the fixtures' own code. A PG test asserts no migration creates a `fake_*` object, so the exception cannot hide a real table.

A new table therefore lands as one row in its area file. Sets stay the unit of composition because about ten tests deliberately use a narrower role than any production kind (for example `tests/capture/capture.integration.test.ts:27-28` with `foundation` and `capture` only) to prove a refusal, and the two development scripts keep their narrow authority the same way.

### One provisioning function

`provisionAccess(db, request)`:

- **Connection.** `db` is a pool or a client. Given a pool, provisioning runs its own transaction, begun explicitly as `READ COMMITTED`. Given a client, it joins the caller's open transaction and neither begins nor commits. A joined transaction at any stronger isolation level refuses with `access_transaction_isolation_unsupported` before any other statement, because the [login claim](#direct-privileges-and-effective-access-are-checked-separately) needs each later statement to see transactions that committed after the transaction began; `capture-setup.cjs` needs that, because it grants inside its own transaction on a `max: 1` pool. Such a caller must take `migrate()`'s lock immediately after `BEGIN`, before any other statement (`capture-setup.cjs:16-35` writes `operator`, `target` and `target_context` first today, and migration `0065` adds foreign keys to `target` and `operator`). Provisioning takes the lock again, which the same transaction already holds.
- **Input.** A list of `{ login, kind }` for application entry points. Tests and the two development scripts may instead request `{ login, sets }`. An entry is managed unless marked hand-managed. A hand-managed entry gets only the writer-identity checks under [direct privileges](#direct-privileges-and-effective-access-are-checked-separately) (the marker check and, before granting the marker, the cross-database check) and the login claim, not the attribute, ownership and membership checks. The transitional wrappers send hand-managed entries, because today's grant functions check nothing and one deployed caller, `apply-upgrade`, grants operator-created Apply logins through them until PR-3.
- **Modes.**
  - `grant`, the default everywhere, grants what is missing and revokes nothing.
  - `check` reads only. It reports missing privileges, privileges, grant options, memberships and settings the matrix does not allow, unclassified objects and drift in migration-owned function privileges, each with a stable code and object name.
- **Schema.**
  - `current`, the default, refuses with `access_schema_not_current` unless the applied migrations equal the binary's (`operations/compatibility.service.ts`).
  - `present-objects` serves only fixtures on deliberately old schemas (`tests/support/manual.ts:106`, `tests/dev/dev-retained-grants.integration.test.ts:17`) and the transitional wrappers. It applies a table row only if the table exists, and projects column grants onto the columns that exist. For example, `processing_job.step_instructions` is skipped on a schema before `0066`. Classification never runs in this mode.
- **Locks.** In its transaction, provisioning first takes `migrate()`'s own lock, `pg_advisory_xact_lock(hashtextextended('bench-intake-migrations',0))` (`operations/migrations.repository.ts:3-5`), and only then reads the migration ledger. A migration in flight finishes before the ledger is read, and two provisioning calls on one database serialize. Every pool from `database()` cancels statements after five seconds (`db/database.ts:25-34`), shorter than many migrations, so one helper, used by `migrate()`, `provisionAccess`, the deployment transaction and `post-restore`, takes the lock with its own wait budget: it reads the current `statement_timeout`, sets it with `SET LOCAL` to 15 minutes for the lock statement only, and then sets it back to the value it read before any other statement. A wait past the budget refuses with `access_migration_lock_timeout` and changes nothing. Concurrent GRANTs on one object could otherwise fail with "tuple concurrently updated". Advisory locks are per database, so this lock cannot serialize work on a cluster-wide role. The per-login claim under [direct privileges](#direct-privileges-and-effective-access-are-checked-separately) covers the logins. The marker's creation stays a `DO` block that treats `duplicate_object` and `unique_violation` as success, as `capture/grants.ts:58-63` does today.
- **Round trips.** One catalogue read for all requested logins, one batched statement rendering every GRANT, and one statement for settings. A matrix row narrowed from a table grant to column grants leaves the table grant in place, and `check` reports it as extra. Identifiers are validated as today (`^intake_[a-z0-9_]{1,55}$`) and quoted.
- **Report.** The privileges granted or reported, per login, as stable codes and object names, never connection details.

The managed scope is what `check` compares:

- the requested logins' direct privileges on every table, view, sequence, column and function in `public`, including grant options;
- USAGE and CREATE on schema `public`, and CREATE, CONNECT and TEMP on the current database, granted to the login itself;
- membership in `intake_agent_writer_marker`, with its options;
- the database-scoped values of the parameters the matrix names.

Outside it: `PUBLIC`'s privileges, other schemas (DBOS's own `dbos` schema, which the scheduler creates and owns; see [restoring](#restoring-migration-owned-function-privileges-and-scheduler-state) for the one trusted repair), other databases, role attributes, connection limits, passwords and ownership.

### Direct privileges and effective access are checked separately

A login's direct ACL entries can match the matrix while it still has more access through ownership, another role's membership or `PUBLIC`. Provisioning therefore checks two things:

- **Unsupported access paths are refused before any change.** Each login must exist. A managed login must also be LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION and NOBYPASSRLS, as `dev/agent-writer.ts:80-83` already checks for the writer; a role without LOGIN refuses `access_login_cannot_login`, so a runtime entry that could never connect does not let `provision` commit a migration and a password change first. `provision` still creates a missing `intake_api`, with LOGIN. It must own no object in `public`, the schema or the database. It must be a member of no role except the marker, and have no members. A login that already holds the marker, directly or inherited, may only be provisioned as `agent-writer`, or by a sets request that includes `capture-agent-writes`: `is_agent_writer()` reads cluster-wide membership (`migrations/0019_evidence_observations.sql:103-113`), so in any database it would make that login a writer. Any other request refuses with `access_login_marked_non_writer` and its membership is left alone.
  - The other order is checked too. Before granting the marker, on every path that grants it (the `agent-writer` kind, or the `capture-agent-writes` set, including the transitional `grantAgentWriter` and `grantCaptureAgentWrites` wrappers), provisioning reads `pg_shdepend` for the login and for every role it reaches through `pg_auth_members`, found by a recursive walk that follows every membership whatever its INHERIT and SET options, since either option lets the login use that role's privileges. An ACL (`a`) or owner (`o`) dependency of any of those roles recorded in any other database, or on another database itself, refuses with `access_writer_login_shared`. Both catalogues are cluster-wide, so this needs no connection elsewhere. A managed login can be a member of the marker only, so for it the walk adds nothing else; a hand-managed one may reach group roles, and a group's grant in another database names the group, not the login.
  - Predefined roles give access with no ACL entry, so `pg_shdepend` cannot show it. If the walk reaches any role with an OID below 16384, PostgreSQL's first ordinary object ID, the request refuses with `access_writer_login_shared` too. Those are the bootstrap superuser and every predefined role the server has, so the check follows the running server rather than a list: on PostgreSQL 17.10 that is `postgres` and 15 `pg_*` roles, such as `pg_read_all_data`, which reads every table in every database the login can connect to, and `pg_maintain`, which maintains every relation. A writer has no use for any of them. `pg_database_owner` is never a `pg_auth_members` member, and the ownership it stands for is already in `pg_shdepend`.
  - Both checks read committed state, so a provisioning transaction still open in another database is invisible to them. Every `grant` request therefore claims its logins across the cluster first, by kind or by sets, the transitional wrappers included:
    - After the migration lock, it takes a transaction advisory lock for each requested login, keyed `hashtextextended('bench-intake-access-login:' || login, 0)` in its own database. The lock is held until commit or rollback.
    - It then reads `pg_locks`, which lists the locks of every database. If another backend holds the same key in any database, it refuses with `access_login_provisioning_concurrent` before any change.
    - Only after that, in later statements, does it read memberships and `pg_shdepend`. Under `READ COMMITTED` each of those statements takes a new snapshot, so a request that committed before the `pg_locks` scan, and so no longer holds its lock, is visible to them.
  - Each transaction takes its lock before it looks for the other's, so at most one can miss the other. The one that looks second sees the first's lock, which is held until that transaction ends. If both look after both locks are taken, both refuse.
  - A refused request changes nothing. Once the other transaction commits, a rerun reads its result, and the checks above apply. The same holds without a rerun when the other request commits before this one's scan: its lock is gone, but its committed marker or ACL dependency is visible to the checks that follow.
  - Every role can take an advisory lock and read `pg_locks`, so `intake_dev_migrator` takes part without new rights. On the test server (PostgreSQL 17.10), a non-superuser role in one database saw another database's advisory lock in `pg_locks`. In one database, the migration lock already serializes requests. `check` takes no claim. A key collision between two logins can only make a request refuse.
  - Rejected: a no-op `ALTER ROLE` as a shared row lock, because a non-superuser needs CREATEROLE and ADMIN on the login for it, which `intake_dev_migrator` lacks. Also rejected: a session advisory lock in one designated database, because that lock can be lost while the provisioning transaction still commits.
  - Refusals: `access_login_missing`, `access_login_cannot_login`, `access_login_privileged`, `access_login_owns_objects`, `access_login_membership_unsupported`, `access_login_marked_non_writer`, `access_writer_login_shared`, `access_login_provisioning_concurrent`, `access_login_kind_conflict` (one kind per login per call).
  - These are refused rather than repaired, because fixing them means dropping ownership or memberships the matrix knows nothing about.
- **Effective access is tested, not inferred.** The PG tests compute each kind's expected effective privileges from the matrix plus `PUBLIC`'s recorded privileges, and compare them with `has_table_privilege`, `has_column_privilege`, `has_sequence_privilege`, `has_function_privilege`, `has_schema_privilege` and `has_database_privilege` for a real login of that kind.
  - They also connect as real logins and run representative denied and allowed statements, expecting SQLSTATE `42501` for each denial: the coordinator inserting an inbox row with `actor_id`, the API inserting into `executor_target_claim`, and the coordinator updating a capture lot's label.
  - They check `is_agent_writer()` returns true for the writer and false for every other kind.

### Where it runs, and with what permissions

It runs only in explicit provisioning steps, never in `migrate` and never in the web process or a worker:

| Environment | Step | Request | Runs as |
| --- | --- | --- | --- |
| Deployment | `provision` service: validate the declarations, then in one transaction check the logins, migrate, ensure `intake_api`, then `grant` on the same client | `intake_api` and every manifest login, by kind | `postgres` (`tooling/deployment/host.compose.yaml:28-38`) |
| Deployment, preview | `provision check`: validate the declarations, run the shared `dbos` owner check and the hand-managed writer checks, reporting their refusal codes, then `check`; no migration, login creation or password change | the same | `postgres` |
| Deployment, hand-managed settings | `provision settings --login <name> --kind <kind>`: role settings only | one hand-managed login | `postgres` |
| Deployment, after a restore | `provision post-restore` on the quarantined restore destination, once the restore's archive, gate, store identity and blob root show it completed there; then `provision` | — | `postgres` |
| Deployment, Apply upgrade | `apply-upgrade`: one `grant` call for its two logins, then the trusted bind | runner and writer, by kind, managed or hand-managed as declared | `postgres` |
| Development | `dev/setup.ts`: migrate, then `grant`; prints any `check` differences | every login in `app.json` and the writer, by kind | the development admin |
| Development services | `scripts/dev-services.cjs migrate`: `grant` | `intake_dev_app`, sets `foundation` | `intake_dev_migrator`, a non-superuser owner (`scripts/dev-services.cjs:183-196,215-220`) |
| Capture feature database | `scripts/capture-setup.cjs`: takes `migrate()`'s lock right after `BEGIN`, before its attribution reads and writes, then `grant` on its transaction client | `INTAKE_CAPTURE_ROLE`, sets `foundation` and `capture` | the database's migration role (`scripts/capture-setup.cjs:11-36`) |
| Tests | fixtures after creating their logins | by kind, or by sets | `postgres` (`tests/support/database.ts`) |

Provisioning connects as the role that ran the migrations, which owns every object in `public`. `relowner` was `postgres` for all 172 relations in the characterization run. What it needs depends on the request:

- ownership of, or grant option on, every object it grants, always;
- CREATEROLE, only when a request includes the marker membership;
- superuser, or `SET` on `log_parameter_max_length` and `log_parameter_max_length_on_error` granted with `GRANT SET ON PARAMETER` (PostgreSQL 15 and later), only when a request includes those settings, because the first is a superuser parameter.

So `intake_dev_migrator` can still grant `foundation` without being a superuser. Provisioning checks the needed rights up front and refuses with `access_provisioner_insufficient`, rather than failing midway.

Rejected:

- Provisioning inside `migrate`. `migrate` has no runtime login names, the test template is migrated once and cloned, and the spec keeps migration a separate step.
- Provisioning at web or worker startup. The spec forbids it, and a runtime login cannot grant itself.

### Deployment logins come from a manifest, and overlays require theirs

The `provision` service reads an optional manifest, `INTAKE_PROVISION_ROLES_FILE`, mounted read-only. It is a JSON list of `{ login, kind }` holding role names only, no secrets.

- **Validation.** `provision` validates the manifest (known kinds, valid names) before it migrates or touches a login. An invalid manifest refuses with no change to the ledger, `intake_api`'s password or any ACL.
- **One reader for every entry point.** One function reads the manifest, the hand-managed entries, the overlay declarations and `INTAKE_PROVISION_DATABASE`, and resolves each login's kind and whether it is managed or hand-managed. `provision`, `provision check`, `provision settings`, `apply-upgrade` and `post-restore` all use it, so they apply the same rule to the same login.
- **One transaction.** After those declaration checks, which read only the environment and the manifest, `provision` makes every change in one `READ COMMITTED` transaction on one client. It takes the migration lock, runs the login checks for each manifest login's kind and the hand-managed checks below, checks the `dbos` owner, migrates on that client, creates `intake_api` and sets its password, then calls `provisionAccess` joined to the transaction, which repeats the login checks under its claims. Today `migrate()` commits on its own and the password is set separately (`operations/migrate.service.ts:14-34`, `deployment-provision.service.ts:18-29`), so a manifest login refused after them, such as a replacement login not yet created, would leave a migrated database and a rotated password; `migrate()` therefore gains a client parameter. Role creation, passwords and role settings are transactional, so a refusal at any point leaves the ledger, the password and every ACL unchanged.
- **One kind per login, across every source.** In the same preflight, `provision` combines `intake_api` as `api`, every manifest entry, every hand-managed entry and every `<kind>:<login>` an enabled overlay declares. A login named under two kinds, or named in both the manifest and the hand-managed entries, refuses with `access_login_kind_conflict`, before any migration or password change. For example, the coordinator opens its runner and Examine writer URLs side by side (`agents/session/session-worker-main.ts:131-134`), so one login declared as both `agent-runner` and `agent-writer` would make the runner connection a writer too. That refuses whether the login is in the manifest or hand-managed.
- **Hand-managed logins get the writer checks only.** Before any migration or password change, the preflight runs two read-only checks for each hand-managed login against its declared kind, both as described under [direct privileges](#direct-privileges-and-effective-access-are-checked-separately):
  - a login that holds the marker, directly or inherited, must be declared `agent-writer`, or it refuses with `access_login_marked_non_writer`;
  - a login declared `agent-writer` must have no ACL or owner dependency in another database, either its own or one of any role it reaches through `pg_auth_members`, and must reach no predefined role, as defined there, or it refuses with `access_writer_login_shared`.

  These protect the dedicated-writer rule, which a declaration alone cannot: `is_agent_writer()` follows cluster-wide membership, not the declaration (`migrations/0019_evidence_observations.sql:103-113`). So a retained Examine writer redeclared as a hand-managed `agent-runner` refuses. The other login checks (attributes, ownership and memberships in other roles) are not applied, because existing hand-managed installations may reach their privileges through other roles, and refusing them would break setups this change does not otherwise touch. `provision` grants hand-managed logins nothing; `apply-upgrade` keeps refreshing hand-managed Apply logins, as it does today (see [the Apply upgrade](#the-apply-upgrade-keeps-its-gate)). `provisionAccess` applies the same checks to a hand-managed entry, so every entry point treats these logins alike.
- **`intake_api`.** It is always included, and is still created with its password by `provision`.
- **Other logins.** The operator still creates them and their passwords, as the README describes now; provisioning grants them and checks their access paths. Creating them in `provision` would mean handing every login's password to the one-shot container (open decision 1).
- **Overlays declare the logins their services use, on the provisioned database.** `provision` never reads the services' runtime files, which hold passwords. Instead, each overlay requires a non-secret Compose variable naming each login a service connects as.
  - `host.compose.yaml` holds one non-secret `INTAKE_PROVISION_DATABASE` endpoint (host, explicit port and database name, `127.0.0.1:5432/intake` by default; one without a port is refused). The `database` service creates that database (`POSTGRES_DB`, `host.compose.yaml:18`), and every packaged connection uses it, replacing today's hard-coded `/intake`: `provision` (`deployment-provision.service.ts:16`), the base API's `INTAKE_DATABASE_URL` (`host.compose.yaml:44`), the `apply-upgrade` admin connection (`operations/retained-apply-main.ts:10`) and every overlay service.
  - The overlay passes each declared login to `provision` under a distinct key, as `<kind>:<login>`; distinct keys survive Compose's merge of several overlay files.
  - It passes the same login to the service.
  - At startup, before connecting, the service checks each managed database URL. A URL with any query string or fragment is refused, because `pg` query parameters can override the host, port, database, user or options parsed from the URL (`dev/postgres-url.ts:9`). A URL without an explicit port is refused too, because `pg` would otherwise take `PGPORT`. The service then resolves the URL as the driver does, with `new Client({ connectionString })` as `agents/session/database-urls.ts:28` already does, and compares the resolved host, port, database and user with the declared endpoint and login. Any difference refuses with `database_connection_undeclared`, so a same-name login on another database never starts.

  So the login and database `provision` checks are the ones the service uses:

  | Overlay | Service and database URL | Kind | Declared by |
  | --- | --- | --- | --- |
  | `host-runner.compose.yaml` | coordinator (`agents/session/session-worker-main.ts:128-134`): `INTAKE_AGENT_DATABASE_URL` | `agent-runner` | `INTAKE_AGENT_LOGIN` |
  | `host-runner.compose.yaml` | coordinator: `INTAKE_AGENT_SCHEDULER_DATABASE_URL` | `scheduler` | `INTAKE_AGENT_SCHEDULER_LOGIN` |
  | `host-runner.compose.yaml` | coordinator: `INTAKE_AGENT_WRITER_DATABASE_URL` | `agent-writer` | `INTAKE_AGENT_WRITER_LOGIN` |
  | `host-media.compose.yaml` | `media`, `figure-render`: `INTAKE_DATABASE_URL` in the media runtime file (`media/runtime-config.ts:3`) | `media-worker` | `INTAKE_MEDIA_LOGIN` |
  | `host-apply.compose.yaml` | `apply`, `apply-upgrade`: `runnerDatabaseUrl` in `INTAKE_APPLY_CONFIG` | `manual-runner` | `INTAKE_APPLY_RUNNER_LOGIN` |
  | `host-apply.compose.yaml` | `apply`, `apply-upgrade`: `applyDatabaseUrl` in `INTAKE_APPLY_CONFIG` | `apply` | `INTAKE_APPLY_WRITER_LOGIN` |
  | `host-apply.compose.yaml` | `apply`: `schedulerDatabaseUrl` in `INTAKE_APPLY_CONFIG` (`review/runner-main.ts:33,57`) | `scheduler` | `INTAKE_APPLY_SCHEDULER_LOGIN` |

  The coordinator and Apply schedulers share DBOS's default `dbos` schema in the one database (`agents/session/session-worker-main.ts:267`, `review/runner-main.ts:31`), so a database has exactly one scheduler login. A manifest with more than one `scheduler` login, or overlays declaring different scheduler logins, refuses with `access_scheduler_login_conflict` before provisioning or `post-restore` has any effect. The retained database is checked too, by one helper that `provision` and `provision check` share: under the provisioning lock, if schema `dbos` exists, its owner must be the declared scheduler login. `provision` refuses otherwise with the same code before any effect, and `check` reports the same code and exits nonzero, so a check before a rollout that replaces scheduler login A with B reports what `provision` will refuse while A owns `dbos`. On a restored database the owner is the restoring role until `post-restore` runs; for that owner the helper returns `access_scheduler_state_unowned`, which `provision` refuses and `check` reports beside `access_function_privileges_drift`, as the expected state before the repair.

  Each declared `<kind>:<login>` must match a manifest entry, or a hand-managed entry, with that login and kind. Otherwise `provision` refuses with `access_service_login_unprovisioned`, naming the variable and kind, before any effect. That includes a stale manifest naming an older login. The overlay services all wait on `provision` completing successfully (`host-runner.compose.yaml:15-16`, `host-media.compose.yaml:39,64`, `host-apply.compose.yaml:10,35`), so they do not start with unprovisioned logins.
- **Hand-managed logins.** An installation that keeps hand-managed grants names each of those logins with its kind in `INTAKE_PROVISION_HAND_MANAGED=<kind>:<login>,...`. An entry without a known kind refuses as an invalid manifest does. For them the README keeps the legacy per-migration refresh instructions, marked as applying only to hand-managed logins, and the role-settings command below.
- **Role settings.** `provision` applies each kind's role settings to every manifest login of that kind. For a hand-managed login, the trusted command `provision settings --login <name> --kind <kind>` applies only that kind's settings, as the migration role, and grants nothing. It runs the same declaration checks and, in the transaction that applies the settings, the hand-managed checks, and refuses with `access_login_kind_conflict` unless the login is hand-managed under that kind. The README names it for hand-managed coordinators.

### Restoring migration-owned function privileges and scheduler state

Backup and restore use `--no-owner --no-acl` (`operations/pg-tools.ts:80-99`), so a restored database loses two things:

- Function privileges: every function is executable by `PUBLIC`, and the 13 `REVOKE ALL ... FROM PUBLIC` statements are lost. The restored ledger stops their migrations from running again, so nothing would ever restore them.
- Scheduler state: the archive includes the `dbos` schema and its workflow tables (`tests/operations/operations-recovery.functional.test.ts:116-124`), and they come back owned by the restoring role. On a fresh deployment, DBOS creates that schema itself when the scheduler login first launches, using its database CREATE, so the scheduler owns every `dbos` object. After a restore it owns none, and cannot read or write the retained workflows.

The trusted step `provision post-restore` fixes that:

- It runs as the migration role, after `operations restore` and before any login is provisioned. It uses the operations configuration of the restore it follows (`INTAKE_OP_DATABASE_URL`, `INTAKE_OP_GATE_ROOT`, `INTAKE_OP_ARCHIVE` and `INTAKE_OP_BLOB_ROOT`). It also reads the deployment declarations through the shared reader, and refuses `database_connection_undeclared` unless `INTAKE_PROVISION_DATABASE` names the restore destination's host, port and database: that is the endpoint `provision` runs on next, and the declarations name its scheduler.
- Before any ACL or ownership change it verifies that this archive's restore completed into this database. Store identity, gate binding and blobs alone cannot show that: successive backups of one store share its `store_id` (`archive.service.ts:171-190`), and two archives can hold the same blobs but different rows. It checks:
  - the destination: `requireOperationalDatabase`, `requireDisabledGate` and an `intake_restore_*` name (`operations/archive.service.ts:242-252`);
  - the archive: restore's own inspection (`inspectArchive`) of the manifest, the current migration list and the dump and blob hashes;
  - the archive bound to the gate: the manifest's `external_binding_sha256` equals the disabled gate's binding, or it refuses `archive_external_binding_mismatch` (`archive.service.ts:245-247`);
  - the database bound to the archive: its media store identity equals the manifest's `store_id`, as restore checks after `pg_restore` (`archive.service.ts:268-273`), or it refuses `restore_identity_mismatch`. Migration `0005` gives every database its own identity, so a database migrated under an `intake_restore_*` name without a restore fails here;
  - the restore's completion record, described below: it must exist in the blob root, which carries the media store marker for that `store_id`, and name the restore identifier this database's comment holds, the blob root's real path and the SHA-256 of this archive's `manifest.json` bytes, which include the dump's hash. The comment is read inside the transaction that makes the changes, on its connection. The blob root is only read, never created or bound. A missing record, a missing comment or any difference refuses with `access_restore_unverified`.
- A live source database fails the name check, a database that was never restored fails the identity check, a database restored from another archive of the same store fails the record check, and another database given this restore's archive and blob root, even one with the same name and OID on another cluster, holds a different identifier and fails it too, so their ACLs and owners stay unchanged. With the same evidence the step can be rerun until the destination is first provisioned, and not after.
- **The restore record is finalized by provisioning.** The receipt proves which restore completed, not that the database is still waiting to go live, and the gate binding leaves out `enabled` (`quiescence.ts:48-63`), so a database restored, provisioned, put into service and later disabled under the same binding would still pass every check above. The database comment therefore records the phase. `post-restore` commits it as `bench-intake-restore/1 <identifier> repaired`, and accepts the bare or `repaired` form, so a failed or repeated repair can be retried. The first `provision` that succeeds on the database rewrites it, in its own transaction, to `bench-intake-restore/1 <identifier> provisioned`. `post-restore` then refuses `access_restore_finalized` before any change. `provision` and `provision check` refuse or report `access_restore_unrepaired` on a database whose comment still has the bare form, so provisioning cannot finalize a restore that was never repaired.
- The gate is checked again after inspection. In its one transaction, immediately before the first change, it calls `requireDisabledGate` and compares the binding with the one it verified first; it does the same again just before `COMMIT`. A failing recheck rolls back, leaving ACLs and owners unchanged. The codes are `requireDisabledGate`'s own and restore's, so the two commands agree (`quiescence.ts:9-44`, `archive.service.ts:293-295`):
  - an enabled gate: `externally_disabled_apply_required`;
  - a writer claim: `physical_writer_not_reaped`;
  - a gate still disabled but with a different binding: `external_activation_changed`.
- The rechecks tie the step to a quarantined restore; they do not need to hold the gate, because no gate change can make the step's commit unsafe. `requireDisabledGate` reads files, so a gate changed after the final recheck goes unseen. But every change the step makes narrows access: the restored functions start with `PUBLIC` EXECUTE on all of them, and the matrix's state only revokes; and `dbos` moves from the restoring role to the declared scheduler, as a fresh deployment has it. No runtime login holds a privilege of its own on the restored database until `provision` runs after the step, since the archive carries no ACLs. A writer started meanwhile is no stronger for the commit, and Apply's own activation checks still govern it. The runbook still keeps Apply disabled until `provision` has run, as for any restore.
- In its transaction it takes the migration lock, requires a current ledger, and applies the matrix's `PUBLIC` EXECUTE state to every function in `public`. Only this step writes `PUBLIC` privileges.
- Given `--scheduler <login>`, it transfers ownership of schema `dbos` and every object in it to that login, matching what a fresh deployment produces. Restore checks only that the scheduler URL names the same endpoint (`archive.service.ts:34-42`), and `pg_restore --no-owner` leaves `dbos` to the restoring role (`pg-tools.ts:90-99`), so the database itself names no scheduler. The declarations are the source: the login must equal the one `scheduler` login they name, or the step refuses `access_scheduler_login_conflict`, also when they name none or two. It must exist and pass the scheduler kind's checks for its declared management mode. All of this is checked before the first change, and the transfer runs after the gate recheck in the same transaction. Taking the flag as the declaration would let an old login B take `dbos` while the deployment declares A, and the next `provision` for A would then refuse. It touches nothing outside `dbos`. Ownership in `dbos` is the one ownership the login checks allow, and only for the `scheduler` kind.
- A database with a `dbos` schema and no `--scheduler` refuses with `access_scheduler_state_unowned`.
- It leaves activation, claims and witnesses alone, so the restore stays quarantined.
- `check` reports `access_function_privileges_drift` on a restored database until it has run.

**The Examine writer login is replaced after a restore.** Restore leaves the source database in place on the same cluster and restores into another database (`archive.service.ts:236-273`), and the source writer login keeps its grants there (`processing/grants.ts:125-172`). So, rightly, `provision` refuses that login as the restored database's writer with `access_writer_login_shared`. The restore runbook therefore tells the operator, before `provision`, to create a fresh dedicated writer login and change, together, the manifest or hand-managed entry, the runner overlay's `INTAKE_AGENT_WRITER_LOGIN` and the coordinator's private writer URL. The handoff depends on the management mode, since `provision` grants a hand-managed login nothing:

- A manifest writer gets its grants and the marker from `provision`.
- A hand-managed writer needs them installed by the operator on the restored database, as the hand-managed instructions describe for a new writer (today's `grantAgentWriter` gives the capture writes and the marker, `processing/grants.ts:125-131`, `capture/grants.ts:64-78`), before the writer URL is switched and the coordinator starts.

The source writer login is left as it is for rollback. Other kinds may share a login across the two databases.

`operations restore` gains an up-front ownership check and two last effects, the database comment and its completion record; nothing else changes. After it has published every blob and its final gate check has passed (`archive.service.ts:275-295`), it writes `restore-receipt.json` exclusively, owner-only and synced, into the new blob root it created for this restore. Restore also generates a fresh random restore identifier. Just before the receipt it writes `bench-intake-restore/1 <identifier>` as the destination database's comment (`COMMENT ON DATABASE`, read back with `shobj_description`). The record holds that identifier, the blob root's real path, the manifest's SHA-256, its `store_id` and the gate binding. A database name and OID can repeat on another cluster; the identifier cannot.

Both places already exist, so no migration is needed. The database comment is the one place in the database restore can write without a table: the restored tables come from the archive, and `media_store_identity` is immutable. The blob root is the one place outside it that restore creates new for each restore; the archive and the gate root are external evidence that restore leaves unchanged. A comment needs the database's owner or a superuser, so restore checks that its role is one of them after its emptiness check and before it creates the blob root or runs `pg_restore`, refusing `restore_database_owner_required`. The `operations-backup-restore` delta records this prerequisite and the completion evidence. The media store marker check accepts other files in a bound root (`media/store-binding.ts:41-45`). A restore that fails earlier writes no record.

### The Apply upgrade keeps its gate

`upgradeRetainedApply` (`operations/retained-apply.service.ts:26-41`) changes only its first step: `refreshApplyGrants`, two `grantManual` calls that commit separately and check nothing (`retained-apply.service.ts:12-18`, `review/grants.ts:6-12`), becomes one `provisionAccess` call in `grant` mode for both logins by kind, so a refusal of either leaves both unchanged.

- PR-3's task 4 marks both entries hand-managed, which keeps today's behaviour with the writer-identity checks added.
- Task 5 then resolves them through the shared declaration reader, after checking the configuration's URLs against the declared Apply logins (`database_connection_undeclared`). A manifest login is managed and gets every login check, so a manifest runner login that inherits a group refuses `access_login_membership_unsupported`. A hand-managed one keeps today's refresh of its kind's sets with only the writer-identity checks, matching `provision`, so the same grouped login named as hand-managed is refreshed and bound. A login in neither refuses `access_service_login_unprovisioned`. The runner configuration reader checks no membership (`review/runner-config.ts:46-58`), so nothing else refuses it.

The grants are not gated on the confirmation, as today: grants do not open the gate, as the next paragraph shows. The bind that follows, with its `earlierWriterExited` confirmation (`execution/cutover-bind.service.ts:59`) and the `earlier_writer_still_claimed` refusal, does not change. Development setup keeps `bindRetainedRunner` after provisioning (`dev/setup.ts:187`).

Provisioning the Apply logins in the general `provision` step doesn't weaken that gate. Grants are not what stops a writer: a retained deployment's writer refuses with `claim_location_unbound` until the trusted bind names its gate (`execution/ARCHITECTURE.md`, "Switch"), and only the confirmed bind can do that. The PR-3 regressions keep this: after `provision` grants the Apply logins on a deployment retained from before `0065` and migrated through it, the writer still refuses, and `apply-upgrade` without `INTAKE_EARLIER_WRITER_EXITED=1` still refuses with `earlier_writer_exit_unconfirmed`.

### Direct grants to each login

Grants stay on each login, as today.

Rejected: granting the matrix to shared NOLOGIN group roles (one per kind) and making each login a member. Cloned test templates could then carry the grants, so a fixture would only add memberships. But:

- `PUBLIC` holds CONNECT on every database. A member login could connect to another checkout's database on the shared development or test server and use the same group's privileges there.
- Role settings are not inherited through membership, so BI-029's settings would still be per login.
- It changes every deployment's role model and its rollback.

### Test fixtures use production kinds

Fixtures (`tests/support/processing.ts`, `manual.ts`, `capture-process.ts`, `question-figures.ts`, `media-input-scopes.ts`, `dev-legacy.ts`) create their logins and provision them with production kinds in one call per fixture. The roughly 30 hand-written `grantMedia`/`grantManual` patches go away. Tests that rely on a role lacking a grant (for example `tests/processing/stage-briefs.integration.test.ts:1353` revokes settings reads to prove a refusal) keep doing so after provisioning, or request sets.

Accepted trade-off: the processing fixture's API login gains the `manual-api` and `media-api` sets it lacks today. That matches production, but a test that passed only because the API lacked a grant will fail. PR-4 runs the full tiers to find any.

### Fixture cost

Today's measured cost: 25-29 ms to grant the deployed API composition and 4-12 ms for each other kind, on an idle server with one connection. The API composition alone is about 45 round trips, most of them `to_regclass` checks and single GRANT statements. A processing fixture (API, coordinator, scheduler and writer) therefore spends about 45-55 ms granting, and a manual fixture with every option about 70 ms.

The two delivery states cost differently:

- **PR-2 (wrappers).** Each wrapper call is one transaction with one catalogue read, the lock and one batched statement. The deployed API composition calls five wrappers, so about 20 round trips against today's 45.
  - PR-2 measures this path itself.
  - If it misses the gate, task 3 batches the fixtures in `tests/support/` into one sets request per login, in PR-2, before it merges.
- **PR-4 (kinds).** One call per fixture: about three round trips whatever its size.

PR-1 records the baseline with a timing script over the fixture compositions, and PR-2 and PR-4 each repeat it with PG tier wall time. The gate is per-fixture provisioning time no worse than the baseline, and no tier slowdown beyond run-to-run noise.

## Coordination with plans adding grants

### BI-029 raw output (`capture-agent-raw-output`, PR-B)

Its design ("Grants") and tasks 3.2.6 and 5.3 at `656239c2` define the table `agent_session_raw_output` and two coordinator settings. As matrix rows:

- **Coordinator** (`processing-runner` set): INSERT; SELECT(`attempt_id`, `turn_count`, `captured_at`); DELETE. Denied: SELECT on `capture`, `meta`, `provider` and `settled_state`, and UPDATE.
- **API** (`processing-api`): SELECT. Denied: INSERT, UPDATE and DELETE.
- **Every other set**, including `agent-writer`, the executor, manual, capture, projection, foundation, research and media sets: nothing, deliberately, as a denial note.
- **Role settings** for `agent-runner`: `log_parameter_max_length = 0` and `log_parameter_max_length_on_error = 0`.
- Not in `processing-shared`'s SELECT list (`processing/grants.ts:13`), which would give the coordinator full SELECT.

Settings belong to kinds, and kinds reach deployed logins only from PR-3. Until PR-3 ships, the transitional wrappers grant sets, so they do not apply the settings. So in either order, BI-029 keeps its own trusted settings step, run by the grants step as its design says, until BI-033 PR-3 has merged. From PR-3 on, the settings are matrix rows with two trusted paths:

- `provision` applies them to every manifest coordinator login.
- `provision settings --login <name> --kind agent-runner` applies them to a hand-managed coordinator login.

BI-029's step is removed only then, and its README instructions point at whichever path the installation uses.

How it lands:

- **BI-033 PR-2 merged first:**
  - BI-029 PR-B adds the table row to `access/processing.ts`, and updates the PR-1 snapshot too, since the snapshot is checked until PR-4.
  - It does not touch `grantProcessing`, which by then wraps the matrix.
  - It keeps its settings step until PR-3, as above.
- **BI-029 PR-B merged first:**
  - It edits `grantProcessing` and adds its settings step, as its plan says.
  - If BI-033 PR-1 has merged, BI-029 regenerates the snapshot in the same PR.
  - BI-033 PR-2 then moves the grants into the matrix, and the equivalence test proves nothing changed. PR-3 adds the settings rows and removes BI-029's step.

Both orders test the settings on fresh connections reading `current_setting`, not through `SET ROLE`, which does not apply role settings. From PR-3 the test covers both paths: a manifest coordinator login, and a hand-managed one set by `provision settings`.

Recommendation: no hard ordering. If both are ready together, merge BI-033 PR-2 first, so BI-029 writes rows instead of code and its denials are checked by the catalogue test.

### BI-028 live activity (`push-agent-activity-live`)

PR-A (#321) and PR-B1 (#336) are merged without grant changes. Coming:

- **PR-B2:** a single-row `history_id` table, one migration. The API gets SELECT in the `foundation` set (today the allowlist at `operations/grants.ts:21`). INSERT, UPDATE and DELETE are denied: only the restore authority, as owner, rotates it, which needs no grant. Other sets are not decided yet; until they are, the row grants them nothing, and the classification test requires the row to exist.
- **PR-B4:** three nullable columns on `agent_session_inbox` (`expected_attempt_id`, `source_record_id`, `source_capture_revision`). The API's table-level INSERT covers them. The row's `columns` list gains the three, and the coordinator's and writer's column-scoped INSERT stays at its six columns, with a denial note.

The snapshot records a column inventory for every column-scoped table separately from the column grants. PR-B4's change then shows up as three new inventory lines with no new grant lines, so the snapshot proves the denial before the matrix exists.

How it lands:

- **Before BI-033 PR-2:** PR-B2 edits `grantFoundation`, and PR-B4 needs no grant change. Either regenerates the PR-1 snapshot if that has merged.
- **Between BI-033 PR-2 and PR-4:** both the matrix and the snapshot are checked. PR-B2 adds its row to `access/foundation.ts` and regenerates the snapshot. PR-B4 extends the inbox row's `columns`, adds the denial and regenerates the snapshot.
- **After BI-033 PR-4:** the matrix alone.

### BI-022 (`agent-stage-inputs-outputs`)

Open PR #338 touches no migration or grant code. Merged migrations `0062`-`0066` are already in the characterization.

### Which plan lands first in `grants.ts`

BI-033 PR-1 adds only a test and a snapshot, so it conflicts with nothing. PR-2 rewrites every `*/grants.ts`. A plan that edits `grantProcessing` or `grantFoundation` after PR-2 has merged edits the matrix instead, and one merged before it is absorbed by PR-2. From PR-2 until PR-4 merges, a grant change updates both the matrix and the snapshot.

## State, authority and failure behavior

- **Authority.** Only the provisioning steps above grant, as the migration role. Runtime logins never provision. The matrix grants nothing beyond today's privileges, and the characterization test enforces that.
- **Atomicity.** One transaction per call, or the caller's transaction for a client. A refused login, an insufficient provisioner, a stale schema or a failing statement leaves every login as it was. The deployment entry validates its declarations first, then migrates, sets `intake_api`'s password and grants in one transaction, so any refusal changes nothing at all. `apply-upgrade` grants both its logins in one call. Development setup and `provision` report the refusal code and stop, as they do now.
- **Concurrency.** Provisioning shares `migrate()`'s lock per database, so it never reads a ledger a migration is about to change. A caller that joins provisioning to its own transaction takes that lock first, before touching any table, so it cannot wait on the lock while holding a row or table lock a migration needs. Fixtures in different databases do not contend, except on the marker's creation, which tolerates a concurrent creator. Concurrent `grant` requests for one login in two databases do not wait for each other: at least one refuses with `access_login_provisioning_concurrent` and changes nothing (see [direct privileges](#direct-privileges-and-effective-access-are-checked-separately)).
- **Idempotence.** A second `grant` with the same matrix reports no changes.
- **No revocation.** No entry point revokes. On a database provisioned by today's code, `check` reports nothing extra, because the matrix equals today's grants. On a retained deployment it may report privileges an older build or an operator granted by hand; the operator removes them by hand after reading `check`.
- **Observability.** `provision` prints a summary line per login (granted, extra and settings counts) and, in `check`, the privileges by name. Neither the report nor a refusal includes connection strings or passwords.

## Verification strategy

| Check | Boundary | Tier | PR |
| --- | --- | --- | --- |
| Characterization: today's eight compositions granted to fresh logins equal the snapshot `tests/fixtures/access/current-grants.tsv`, which also lists every `public` object, the column inventory of column-scoped tables, `PUBLIC`'s privileges, memberships with their options, and role settings | real catalogue | PG | PR-1 |
| Negative control: removing one grant from a function makes the characterization test fail with that entry; restored afterwards | the test discriminates | PG, recorded on the PR | PR-1 |
| Matrix provisioning equals the snapshot for every kind, through the transitional wrappers | behaviour preserved | PG | PR-2 |
| Every relation, sequence and function in `public`, and every column of a column-scoped table, is classified; a scratch table, sequence, definer function and column each fail by name; no migration creates a `fake_*` object | new objects can't be missed | PG | PR-2 |
| `SECURITY DEFINER` functions' `PUBLIC` EXECUTE and the write-guard triggers match the matrix | migration-owned rules | PG | PR-2 |
| Effective access: `has_*_privilege` for a real login of each kind equals the matrix plus `PUBLIC`; real-login denials return `42501`; `is_agent_writer()` true only for the writer | effective access | PG | PR-2 |
| `grant` reruns report no changes and leave a stray privilege in place; `check` reports stray table, column, sequence, function, schema and database grants, a grant option, a marker membership and a setting; `grant` after `check` still leaves them | additive only, read-only check | PG | PR-2 |
| Two databases, both orders: a login provisioned as `agent-writer` in the first, then requested as `agent-runner` in the second, refuses `access_login_marked_non_writer`; a login provisioned as `api` in the first, then requested as `agent-writer` in the second, refuses `access_writer_login_shared`; each leaves both databases unchanged, and the writer still writes in the first. The same two orders mixing paths in sequence: the `grantAgentWriter` set wrapper in the first, then kind `api` in the second; kind `api` in the first, then `grantAgentWriter` in the second. Concurrent: for each of those four pairs, with either request held open on a joined client, the other request refuses with `access_login_provisioning_concurrent`, and its database's grants and the login's marker membership are unchanged. After the held request commits, the rerun refuses with the committed-state code | cluster-wide writer identity | PG | PR-2 |
| A real manual fixture, with its `fake_*` inventory tables, provisions by kind in `current` mode with `fixtureFakes`; the same `fake_*` table is refused without `fixtureFakes` or in a `protected-read-only` target database; a non-fake scratch table is still refused | fixture fakes | PG | PR-2 |
| Refusals: missing, privileged, owning, member-of-another-role and double-kind logins; a provisioner lacking the rights a request needs, while a non-superuser owner can still grant `foundation`; `current` on an old schema | inputs and authority | PG | PR-2 |
| `present-objects` before `0065` and before `0066` grants exactly the snapshot's entries for existing tables and columns, skipping `processing_job.step_instructions`, and runs no classification | historical fixtures | PG | PR-2 |
| Locks: provisioning started while another session holds the migration lock for longer than the pool's five-second statement timeout waits (`pg_blocking_pids`), then reads the committed ledger, and its next statement runs under the restored five-second timeout; a hold past the budget, with the budget shortened in the test, refuses `access_migration_lock_timeout` with no change; two databases provisioning the marker for the first time at once both succeed, using a random role name through the same creation helper | lock ordering and the cluster-wide role | PG | PR-2 |
| A failure partway leaves earlier grants unchanged; a client-joined call inside a caller's transaction rolls back with it | transaction | PG | PR-2 |
| `scripts/capture-setup.cjs` and `scripts/dev-services.cjs migrate` run through their documented commands on a disposable database and grant exactly their sets | the two scripts | PG, recorded on the PR | PR-2, PR-4 |
| The real `capture-setup.cjs` command started while another session holds the migration lock waits on that lock before writing any attribution row (`pg_locks`), then completes once the migration commits | capture lock order | PG | PR-2 |
| SQL rendering: identifier validation, grouping, column lists, quoting | pure | fast | PR-2 |
| Deployment entry: an invalid manifest and `check` leave the ledger, `intake_api`'s password hash and every ACL unchanged; with a migration pending, a manifest login the operator has not created refuses `access_login_missing` and leaves the ledger, the password hash and every ACL unchanged; a login named in both the manifest and the hand-managed entries refuses `access_login_kind_conflict`; `provision` grants every listed login; a declared service login missing from the manifest, or a stale manifest naming a different login, refuses with `access_service_login_unprovisioned` before any change; one login declared as the coordinator's runner and its Examine writer refuses with `access_login_kind_conflict` before any migration or password change, whether the manifest or the hand-managed entries name it under the two kinds; a login holding the marker, declared only as a hand-managed `agent-runner`, refuses with `access_login_marked_non_writer` before any migration or password change; a hand-managed `agent-writer` that inherits a group role holding a privilege in another database refuses with `access_writer_login_shared` before any migration or password change, and so does one whose group, with no grant in the second database, is a member of `pg_read_all_data`; an Apply-only rollout requires the runner, writer and scheduler logins; two scheduler logins refuse `access_scheduler_login_conflict`, and so does a second single-scheduler manifest naming login B against a retained database whose `dbos` login A owns, with no change; a service whose URL names a different login, host, port or database than declared, carries any query parameter, or omits its port while `PGPORT` names another, refuses `database_connection_undeclared`, including a declared login on a second database | entry point | PG and fast | PR-3 |
| Role settings from PR-3: a fresh connection by a manifest coordinator login, and by a hand-managed one after `provision settings`, each read both values from `current_setting` | settings paths | PG | PR-3 |
| Archive round trip: back up, restore into `intake_restore_*`, run `post-restore` and `provision` for restricted logins of every kind; the catalogue equals the matrix, `PUBLIC` function state included; with `--scheduler`, both the coordinator and the Apply runner launch DBOS as the one restricted scheduler login against the same restored `dbos` state and read and update its retained workflows, while Apply still starts as `apply_disabled`; without `--scheduler` the step refuses `access_scheduler_state_unowned`; with both scheduler logins A and B existing and the declarations naming A, `--scheduler B` refuses `access_scheduler_login_conflict`, and `INTAKE_PROVISION_DATABASE` naming another database refuses `database_connection_undeclared`, each with owners unchanged. It refuses before any change, leaving that database's ACLs and owners unchanged, when pointed at a current, unrestored source database; with the gate enabled; at an `intake_restore_*` database migrated to the current build but never restored, with a valid archive and a disabled gate bound to it (`restore_identity_mismatch`); with an archive bound to another gate; with no completion record; with a second archive of the same store, holding the same blobs but different database rows, against a database restored from the first; and with the database endpoint swapped to a second database restored from the same archive, keeping the first restore's archive and receipt together (`access_restore_unverified`). With the gate changed after the step's first database change or before its final check, it refuses with `externally_disabled_apply_required` when enabled and `external_activation_changed` when rebound, and the ACLs and owners are unchanged. `operations restore` writes the comment and the record only after its final gate check. The source database and its writer's grants are kept: `provision` reusing the source writer login refuses `access_writer_login_shared` with no change; after each documented handoff, manifest and hand-managed, the fresh writer completes a real restricted Examine write. A restore provisioned, then disabled under the same binding, refuses a second `post-restore` with `access_restore_finalized`; `provision` before `post-restore` refuses `access_restore_unrepaired` | restore | PG | PR-3 |
| `apply-upgrade` from Apply logins holding none of their grants gives each its kind in one call; a writer login holding the marker refuses `access_login_marked_non_writer` and leaves the runner without grants; a manifest runner login inheriting a group refuses `access_login_membership_unsupported` with neither login changed, the same login named hand-managed is refreshed and bound, and a login in neither refuses `access_service_login_unprovisioned` | Apply upgrade provisioning | PG | PR-3 |
| Preserved: `apply-upgrade` still refuses without the confirmation and with a held claim; after `provision` grants Apply logins on a deployment retained from before `0065`, the writer still refuses `claim_location_unbound` | the gate | PG and process | PR-3 |
| A disposable Compose project: `provision` with a manifest and the runner and media overlays; an Apply-only rollout; without a manifest, or with a stale one, the overlays refuse to start; naming the logins as hand-managed with their kinds starts them; a non-default `INTAKE_PROVISION_DATABASE` database name carries through `provision`, the API, every overlay service and `apply-upgrade`; a rerun of the one-shot `provision` after a simulated migration grants the new table before the workers restart | integration and rollout ordering | manual, recorded on the PR | PR-3 |
| Development setup reruns grant and report differences; the existing `dev-retained-grants` and `dev-agent-writer` tests pass | entry point | PG | PR-3 |
| Fixture provisioning time and PG tier wall time against the PR-1 baseline | cost | recorded on the PR | PR-2, PR-4 |
| Full fast, PG, process and serial process tiers | regressions | all | every PR |

Limits: the tests run on the test server's PostgreSQL 17, as deployment does. The Compose check uses a disposable project with a synthetic database, not a real retained deployment.

## Migration, rollout and recovery

No database migration. Rollout follows the PRs:

- **PR-1 and PR-2** change no privileges. Callers keep calling the same functions, which now render the matrix additively.
- **PR-3** changes the deployment upgrade procedure:
  - The README's per-migration grant notes (lines 162, 164, 166, 260 and 262) become "rerun `provision`" for manifest logins. Logins named as hand-managed keep the legacy notes and use `provision settings` for role settings.
  - `provision` runs on every `docker compose up` before any service. The existing order stays: drain and stop every old-build process, let `provision` migrate and grant, then start the new build.
  - Every rollout is additive. The README describes `provision check`, and says the operator removes reported extras by hand.
- **PR-4** changes tests only.

Rollback:

- **To an older binary.** The older API and workers refuse a database whose migrations differ from theirs, so rolling back across a migration still needs the backup taken before it (README line 225). After that restore, `post-restore` does not exist in the older build. The older build's provisioning grants as it does today, and the 13 functions keep default `PUBLIC` EXECUTE, as any restore does today; the README notes it.
- **Without a migration in between.** Nothing was revoked, so the older build works with the newer grants, which are a superset of its own.
- **Rolling back PR-3 itself** restores the hand-refresh procedure; the manifest file and the overlay variables are then ignored.

## Risks and open decisions

Risks:

- **Fixture API roles widen** to the production composition, which could hide a test that relied on a missing grant. PR-4 lists every test that requested a narrower set and runs the full tiers.
- **Drift stays on retained deployments** until an operator removes it by hand. `check` makes it visible on every development setup run, and in deployment when asked.
- **Concurrent provisioning of one login in two databases** refuses one request, or both when they look at the same moment. A refused request changes nothing, and the operator reruns it.
- **Concurrent plans** may add grants between PR-1 and PR-4. The snapshot catches each one, and the coordination rules say what each updates.

Known issues left open, out of the review bar (see `notes.md`):

- [#432](https://github.com/MitchReyno/InvenTree-Importer/issues/432): hand-managed logins get only the writer checks, as today they get none.

Decided by the coordinator: provisioning is additive everywhere. Automated revocation is out of scope; it is a follow-up in the register.

Decisions for the user:

1. **Deployment logins.** Should `provision` keep granting operator-created logins named in a manifest (recommended), or also create them and take their passwords as secrets?
2. **Broader grants found.** Keep the API's whole-row `outbox` UPDATE and its lineage and attempt-lot UPDATEs unchanged here and record them in the register (recommended), or narrow them in this change?
3. **`executor_deployment_origin_target()` and `PUBLIC`.** Revoke its `PUBLIC` EXECUTE in a small new migration outside this change (recommended), or leave it? The matrix records today's state either way.
4. **`PUBLIC` CONNECT and TEMP** on intake databases. Leave as is (recommended for this change), or revoke them and grant CONNECT per login?
5. **Role settings scope.** `ALTER ROLE ... IN DATABASE` (recommended) rather than BI-029's role-wide `ALTER ROLE ... SET`. BI-029's runtime check works with either.
