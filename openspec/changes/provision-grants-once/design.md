# Design assessment

## Context and grounding

The [proposal](proposal.md) describes the problem: grants come from per-area functions that callers compose in their own order, deployments provision one login out of seven, and upgrades depend on hand-written refresh steps. This assessment defines the matrix, the provisioning function, where it runs, how it is tested and how the work is sliced.

Complexity: moderate. The SQL is simple, but the change touches every runtime role, the deployment upgrade path and about 40 test files, and it must not change any role's privileges. The plan therefore pins today's catalogue first and moves callers only behind that test.

Evidence used throughout:

- The grant functions and their callers, cited by `file:line` in the [current matrix](#current-matrix) below.
- A characterization run for this plan: a scratch database on the test server (PostgreSQL 17.10) migrated to `0066`, each of today's role compositions granted to a fresh role, and the catalogue read back with `aclexplode` over `pg_class.relacl`, `pg_attribute.attacl`, `pg_proc.proacl`, `pg_namespace.nspacl` and `pg_database.datacl`, plus `pg_auth_members` and `pg_default_acl`. Its counts appear in the proposal; the database and roles were dropped afterwards.

## Goals and constraints

- Every role keeps exactly today's privileges until a separate change decides otherwise ([proposal: non-goals](proposal.md#scope-and-non-goals)).
- One function provisions every runtime login; development setup, deployment provisioning, the Apply upgrade step and the test fixtures call it ([spec: one matrix](specs/runtime-access-provisioning/spec.md)).
- A rerun is safe and converges on the matrix.
- Web startup and workers never provision (`openspec/specs/operations-backup-restore/spec.md`, "Operations explicit migration step").
- The Apply upgrade's confirmation that the earlier writer has exited keeps its meaning (`execution/ARCHITECTURE.md`, "Switch"; `execution/cutover-bind.ts:66`).
- The PG tier creates many databases, so provisioning a fixture must cost no more than today.

## Current matrix

This is today's role-to-privilege matrix, written as the grant sets the code already has. A **grant set** is one function, or one purpose branch of a function. A **role kind** is the union of sets one runtime login receives. Every row cites the statement that creates it. Statements guarded by `to_regclass` are marked *(if present)*. Paths are under `intake-server/src/` unless stated.

### Role kinds

| Kind | Runtime login | Sets | Provisioned today by | Entries / objects |
| --- | --- | --- | --- | --- |
| `api` | web API (`main.ts`), deployment `intake_api` | `foundation`, `capture`, `manual-api`, `media-api`, `processing-api` | `operations/deployment-provision.ts:25-29`, `dev/setup.ts:175-180`, `dev/readonly-setup.ts:43-47` | 372 / 167 |
| `agent-runner` | session coordinator (`INTAKE_AGENT_DATABASE_URL`) | `processing-runner` | `dev/setup.ts:70,181`, `dev/readonly-setup.ts:49`; hand-provisioned in deployment | 186 / 107 |
| `agent-writer` | Examine writer (`INTAKE_AGENT_WRITER_DATABASE_URL`) | `agent-writer` | `dev/agent-writer.ts:124`; hand-provisioned in deployment | 202 / 104 |
| `media-worker` | media worker and `figure-render` | `media-decoder`, `projection`, `capture-read`, `media-worker` | `dev/setup.ts:73-76,182-185`, `dev/readonly-setup.ts:51-54`; hand-provisioned | 93 / 59 |
| `media-gc` | optional separate `media:gc` login | `media-gc` | hand-provisioned only (README line 262) | 8 / 7 |
| `manual-runner` | Apply runner (`runnerDatabaseUrl`) | `manual-runner` | `operations/retained-apply.ts:15`, `tests/support/manual.ts:203` | 71 / 63 |
| `apply` | Apply writer child (`applyDatabaseUrl`) | `manual-apply` | `operations/retained-apply.ts:16`, `tests/support/manual.ts:203` | 79 / 61 |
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

- **Six of seven deployment logins have no provisioning code.** `deployment-provision.ts` creates and grants `intake_api` only. The coordinator, Examine writer, media, Apply and scheduler logins are granted by hand, and five README notes ask for a hand refresh after migrations `0038`, `0041`, `0042`, `0045` and `0049`.
- **The media worker's `UPDATE(revision) ON media_batch` is in no grant function.** It is written out at three source sites and one test (`tests/process/figure-renders.test.ts:359`).
- **Test API roles are narrower than the deployed API role.** `tests/support/processing.ts:124-127` omits `manual-api` and `media-api`, and about 30 test sites add them back by hand. `tests/support/manual.ts:188` adds `SELECT ON processing_job, processing_question` by hand.
- **One `SECURITY DEFINER` function keeps `PUBLIC` EXECUTE.** `executor_deployment_origin_target()` (`0065`) was not revoked, unlike the other 13. It is a trigger function, so it cannot be called directly; the inconsistency is the risk.
- **Explicit `USAGE ON SCHEMA public` grants change nothing**, because `PUBLIC` already holds USAGE. The coordinator receives it only through `media-processing-reader`.
- **`grantMedia`'s `apply` purpose has no caller.**
- **The grant functions never revoke.** Rerunning development setup keeps whatever older code granted.

Roles with more than they may need (unverified; this change keeps them):

- The API's `foundation` set updates every `outbox` column (`operations/grants.ts:23`); the delivery and coordinator roles update three.
- The API gets `processing-shared`'s `UPDATE(created_at)` on `agent_session_lineage` and `UPDATE(state, ended_at)` on `processing_attempt_lot` (`processing/grants.ts:24-25`). The comment explains both for inbox appends and lot membership; whether the API path takes those locks has not been checked.
- Every login on a shared PostgreSQL server can connect to every intake database and create temporary tables there (`PUBLIC` CONNECT and TEMP). It has no table privileges there.

Missing grants: none found. Every object in `public` is either granted to at least one kind or reached only through the definer triggers above.

Corrections to the BI-022 session's account (checked against the code at `086e8d39`):

- The coordinator does not get INSERT on `agent_session_lineage`, `processing_attempt_lot` or `processing_lot_group`, nor `UPDATE(unclaimed_since, queue_generation, retry_match, step_instructions)` on `processing_job`. Those belong to the Examine writer (`processing/grants.ts:144,147`) and, for the job columns, the API (`:104`).
- `UPDATE(created_at)` on the lineage and `UPDATE(state, ended_at)` on attempt lots are in the shared block, so both the API and the coordinator have them.
- Its other points hold: SELECT on the lot-group objects for both purposes; the control cursor grants; the API's `processing_lot_restart` INSERT; the `to_regclass`-guarded cutover SELECTs with INSERT on `executor_target_claim` for `apply` only; no runtime grant on the fence, switch, retirement or retained-deployment tables; `processing_lot_group` immutable by trigger; the runner's inbox INSERT without `actor_id`; the two `0062` functions revoked from `PUBLIC`; #338 touches no migration, grant file, `deployment-provision.ts` or `dev/setup.ts`.

## Decisions and alternatives

### Code, held as data

The matrix is TypeScript data under `intake-server/src/operations/access/`, one file per area (`foundation.ts`, `capture.ts`, `execution.ts`, `manual.ts`, `media.ts`, `processing.ts`, `agents.ts`), with `kinds.ts` composing sets into role kinds. `provision.ts` renders and applies it. Per-area files keep concurrent plans that add tables in different areas from editing the same file.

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

- **Exactness.** A set holds exactly the privileges its rows grant. Anything absent is denied, so `denials` adds no enforcement: it records intent, the reason, and what a reviewer must not "fix".
- **Column scope.** A grant is `'table'` (every column, including columns added later) or a column list. A table that any set grants by column lists all its columns in `columns`, so a migration that adds a column fails the classification test until the row is updated and each column-scoped set's decision is made. That is how BI-028 PR-B4's three new `agent_session_inbox` columns stay out of the coordinator's and writer's INSERT: the row must list them, and the catalogue test proves the column grants exclude them.
- **Owner-only objects.** `grants: {}` with an `ownerOnly` reason, for objects like `executor_origin_target`.
- **Functions.** EXECUTE grants by set, and the expected `PUBLIC` EXECUTE state (`revoked` or `default`), which migrations own; provisioning checks it but doesn't change it.
- **Write guards.** An optional `writeGuard` naming the trigger that refuses writes whatever the grants. The test checks the trigger exists; provisioning does not depend on it.
- **Schema and database.** USAGE on `public` for the sets that grant it today; CREATE on the database for `scheduler`; the expected `PUBLIC` privileges, checked only.
- **Memberships.** `capture-agent-writes` grants membership in `intake_agent_writer_marker`, which provisioning creates NOLOGIN if missing (as `capture/grants.ts:58-63` does).
- **Role settings.** Rows such as `{ kind: 'agent-runner', parameter: 'log_parameter_max_length', value: '0' }`, applied with `ALTER ROLE <login> IN DATABASE <db> SET`. Scoping to the database keeps a shared server's other databases unaffected, and PostgreSQL applies it at the session start of that login there, so BI-029's `current_setting` check reads it.

A new table therefore lands as one row in its area file. Sets stay the unit of composition because about ten tests deliberately use a narrower role than any production kind (for example `tests/pg/capture.test.ts:27-28` with `foundation` and `capture` only) to prove a refusal.

### One provisioning function

`provisionAccess(pool, request)`:

- **Input.** A list of `{ login, kind }`. A test-only entry in `tests/support` also accepts `{ login, sets }`; production entry points accept kinds only.
- **Modes.**
  - `apply` grants what is missing and revokes what the matrix does not allow, within the managed scope below.
  - `check` reports both lists and changes nothing.
  - `grant-only` grants missing privileges and revokes nothing. It exists only so PR-2's transitional wrappers keep today's additive behaviour; PR-4 removes it with them.
- **Schema.** `current`, the default, refuses with `access_schema_not_current` unless the applied migrations equal the binary's (`operations/compatibility.ts`). `present-objects` applies rows only for objects that exist, generalizing today's `to_regclass` checks; only fixtures on deliberately old schemas use it (`tests/support/manual.ts:106`, `tests/pg/dev-retained-grants.test.ts:17`).
- **Transaction.** One transaction holding `pg_advisory_xact_lock` on a fixed provisioning key, because concurrent GRANTs on one object can fail with "tuple concurrently updated". Either every login converges or nothing changes.
- **Round trips.** One catalogue read for all requested logins, one batched statement rendering every GRANT and REVOKE, and one statement for settings. Identifiers are validated as today (`^intake_[a-z0-9_]{1,55}$`) and quoted.
- **Login checks.** Each login must exist and be NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION and NOBYPASSRLS, as `dev/agent-writer.ts:80-83` already checks for the writer; a login may appear under one kind per call. Refusals: `access_login_missing`, `access_login_privileged`, `access_login_kind_conflict`.
- **Report.** The privileges granted, revoked and settings changed per login, as stable codes and object names, never connection details.

Managed scope, which `apply` converges and `check` compares:

- the requested logins' privileges on every table, view, sequence, column and function in `public`;
- USAGE and CREATE on schema `public`, and CREATE, CONNECT and TEMP on the current database, granted to the login itself;
- membership in `intake_agent_writer_marker`;
- the database-scoped values of the parameters the matrix names.

Outside it: `PUBLIC`'s privileges, other schemas (DBOS's own `dbos` schema, which the scheduler creates and owns), other databases, role attributes, connection limits, passwords and ownership.

### Where it runs, and with what permissions

It runs only in explicit provisioning steps, never in `migrate` and never in the web process or a worker:

| Environment | Step | Runs as |
| --- | --- | --- |
| Deployment | `provision` service: migrate, ensure `intake_api`, then `apply` for `intake_api` and every login in the manifest | `postgres` (`tooling/deployment/host.compose.yaml:28-38`) |
| Deployment, Apply upgrade | `apply-upgrade`: `apply` for the runner and writer logins from the runner configuration, then the trusted bind | `postgres` |
| Development | `dev/setup.ts`: migrate, then `apply` for every login in `app.json` and the writer; `dev/readonly-setup.ts` at creation | the development admin |
| Tests | fixtures after creating their logins | `postgres` (`tests/support/database.ts`) |

Provisioning connects as the role that ran the migrations, which owns every object in `public` (`relowner` was `postgres` for all 172 relations in the characterization run). It needs:

- ownership of, or grant option on, every object, to GRANT and REVOKE;
- CREATEROLE, to create the marker role;
- superuser, or `SET` on `log_parameter_max_length` and `log_parameter_max_length_on_error` granted with `GRANT SET ON PARAMETER` (PostgreSQL 15 and later), because the first is a superuser parameter.

Every current environment provisions as a superuser. Provisioning checks these up front and refuses with `access_provisioner_insufficient`, rather than failing midway.

Rejected:

- Provisioning inside `migrate`. `migrate` has no runtime login names, the test template is migrated once and cloned, and the spec keeps migration a separate step.
- Provisioning at web or worker startup. The spec forbids it, and a runtime login cannot grant itself.

### Deployment logins come from a manifest

The `provision` service reads an optional manifest, `INTAKE_PROVISION_ROLES_FILE`, mounted read-only. It is a JSON list of `{ login, kind }` holding role names only, no secrets. `intake_api` is always included and is still created with its password by `provision`. Without a manifest, `provision` behaves as today: the API login only.

The operator still creates the other logins and their passwords, as the README describes now. Provisioning grants them and checks their attributes. Creating them in `provision` would mean handing every login's password to the one-shot container, and is left as an open question.

### The Apply upgrade keeps its gate

`upgradeRetainedApply` (`operations/retained-apply.ts:25-43`) changes only its first step: `refreshApplyGrants` becomes `provisionAccess` in `apply` mode for its two logins. The bind that follows, with its `earlierWriterExited` confirmation (`execution/cutover-bind.ts:66`) and the `earlier_writer_still_claimed` refusal, does not change. Development setup keeps `bindRetainedRunner` after provisioning (`dev/setup.ts:187`).

Provisioning the Apply logins in the general `provision` step, when the manifest names them, doesn't weaken that gate. Grants are not what stops a writer: a retained deployment's writer refuses with `claim_location_unbound` until the trusted bind names its gate (`execution/ARCHITECTURE.md`, "Switch"), and only the confirmed bind can do that. The PR-3 tests prove it: after `provision` grants the Apply logins on a database migrated before `0065`, the writer still refuses, and `apply-upgrade` without `INTAKE_EARLIER_WRITER_EXITED=1` still refuses with `earlier_writer_exit_unconfirmed`.

### Direct grants to each login

Grants stay on each login, as today.

Rejected: granting the matrix to shared NOLOGIN group roles (one per kind) and making each login a member. Cloned test templates could then carry the grants, so a fixture would only add memberships. But:

- `PUBLIC` holds CONNECT on every database. A member login could connect to another checkout's database on the shared development or test server and use the same group's privileges there.
- Role settings are not inherited through membership, so BI-029's settings would still be per login.
- It changes every deployment's role model and its rollback.

### Test fixtures use production kinds

Fixtures (`tests/support/processing.ts`, `manual.ts`, `capture-process.ts`, `question-figures.ts`, `media-input-scopes.ts`, `dev-legacy.ts`) create their logins and provision them with production kinds in one call per fixture. The roughly 30 hand-written `grantMedia`/`grantManual` patches go away. Tests that rely on a role lacking a grant (for example `tests/pg/stage-briefs.test.ts:1353` revokes settings reads to prove a refusal) keep doing so after provisioning, or request sets.

Accepted trade-off: the processing fixture's API login gains the `manual-api` and `media-api` sets it lacks today. That matches production, but a test that passed only because the API lacked a grant will fail. PR-4 runs the full tiers to find any.

### Fixture cost

Today's measured cost: 25-29 ms to grant the deployed API composition and 4-12 ms for each other kind, on an idle server with one connection. The API composition alone is about 45 round trips, most of them `to_regclass` checks and single GRANT statements. A processing fixture (API, coordinator, scheduler and writer) therefore spends about 45-55 ms granting, and a manual fixture with every option about 70 ms.

The new path uses about three round trips per fixture whatever its size, so it should be faster; the plan does not rely on that. PR-1 records the baseline with a timing script over the fixture compositions, PR-2 and PR-4 repeat it, and both record PG tier wall time before and after. The gate: per-fixture provisioning time no worse than the baseline, and no tier slowdown beyond run-to-run noise.

## Coordination with plans adding grants

### BI-029 raw output (`capture-agent-raw-output`, PR-B)

Its design ("Grants") and tasks 3.2.6 and 5.3 at `656239c2` define the table `agent_session_raw_output` and two coordinator settings. As matrix rows:

- **Coordinator** (`processing-runner` set): INSERT; SELECT(`attempt_id`, `turn_count`, `captured_at`); DELETE. Denied: SELECT on `capture`, `meta`, `provider` and `settled_state`, and UPDATE.
- **API** (`processing-api`): SELECT. Denied: INSERT, UPDATE and DELETE.
- **Every other set**, including `agent-writer`, the executor, manual, capture, projection, foundation, research and media sets: nothing, deliberately, as a denial note.
- **Role settings** for `agent-runner`: `log_parameter_max_length = 0` and `log_parameter_max_length_on_error = 0`.
- Not in `processing-shared`'s SELECT list (`processing/grants.ts:13`), which would give the coordinator full SELECT.

How it lands:

- **BI-033 PR-2 merged first:** BI-029 PR-B adds the row and the two settings to `access/processing.ts`. It does not touch `grantProcessing`, which by then wraps the matrix. Its task 3.2.6 test runs against the provisioned coordinator login.
- **BI-029 PR-B merged first:** it edits `grantProcessing` as its plan says, and its grants step sets the two parameters. If BI-033 PR-1 has merged, BI-029 regenerates the characterization snapshot in the same PR. BI-033 PR-2 then moves those statements and settings into the matrix, and the equivalence test proves nothing changed.

Recommendation: no hard ordering. If both are ready together, merge BI-033 PR-2 first, so BI-029 writes rows instead of code and its denials are checked by the catalogue test.

### BI-028 live activity (`push-agent-activity-live`)

PR-A (#321) and PR-B1 (#336) are merged without grant changes. Coming:

- **PR-B2:** a single-row `history_id` table, one migration. The API gets SELECT in the `foundation` set (today the allowlist at `operations/grants.ts:21`). INSERT, UPDATE and DELETE are denied: only the restore authority, as owner, rotates it, which needs no grant. Other sets are not decided yet; until they are, the row grants them nothing, and the classification test requires the row to exist.
- **PR-B4:** three nullable columns on `agent_session_inbox` (`expected_attempt_id`, `source_record_id`, `source_capture_revision`). The API's table-level INSERT covers them. The row's `columns` list gains the three, and the coordinator's and writer's column-scoped INSERT stays at its six columns, with a denial note.

How it lands:

- **Before BI-033 PR-2:** PR-B2 edits `grantFoundation`, and PR-B4 needs no grant change. Either regenerates the PR-1 snapshot if that has merged; PR-B4's snapshot change shows the three columns absent from the column grants.
- **After BI-033 PR-2:** PR-B2 adds one row to `access/foundation.ts`; PR-B4 extends the inbox row's `columns` and adds the denial. Neither edits a grant function.

### BI-022 (`agent-stage-inputs-outputs`)

Open PR #338 touches no migration or grant code. Merged migrations `0062`-`0066` are already in the characterization.

### Which plan lands first in `grants.ts`

BI-033 PR-1 adds only a test and a snapshot, so it conflicts with nothing. PR-2 rewrites every `*/grants.ts`. A plan that edits `grantProcessing` or `grantFoundation` after PR-2 has merged edits the matrix instead, and one merged before it is absorbed by PR-2.

## State, authority and failure behavior

- **Authority.** Only the provisioning steps above grant or revoke, as the migration role. Runtime logins never provision. The matrix grants nothing beyond today's privileges, and the characterization test enforces that.
- **Atomicity.** One transaction per call. A refused login, an insufficient provisioner, a stale schema or a failing statement leaves every login as it was. Development setup and `provision` report the refusal code and stop, as they do now.
- **Concurrency.** The advisory lock serializes provisioning per database. Fixtures in different databases do not contend.
- **Idempotence.** A second `apply` with the same matrix reports no changes.
- **Revocation.** `apply` revokes privileges in the managed scope that the matrix does not allow. On a database provisioned by today's code it revokes nothing, because the matrix equals today's grants. On a retained deployment it also removes privileges an older build or an operator granted by hand; `check` lists them first.
- **Observability.** `provision` prints a summary line per login (granted, revoked and settings counts) and the revoked privileges by name. Neither the report nor a refusal includes connection strings or passwords.

## Verification strategy

| Check | Boundary | Tier | PR |
| --- | --- | --- | --- |
| Characterization: today's eight compositions granted to fresh logins equal the snapshot `tests/fixtures/access/current-grants.tsv`, which also lists every `public` object, `PUBLIC`'s privileges, memberships and role settings | real catalogue | PG | PR-1 |
| Negative control: removing one grant from a function makes the characterization test fail with that entry; restored afterwards | the test discriminates | PG, recorded on the PR | PR-1 |
| Matrix provisioning equals the snapshot for every kind, through the transitional wrappers | behaviour preserved | PG | PR-2 |
| Every relation, sequence and function in `public`, and every column of a column-scoped table, is classified; a scratch table created in the test fails it, naming the table | new objects can't be missed | PG | PR-2 |
| `SECURITY DEFINER` functions' `PUBLIC` EXECUTE and the write-guard triggers match the matrix | migration-owned rules | PG | PR-2 |
| Rerun reports no changes; a stray table, column, sequence, function or schema grant, a marker membership and a setting are revoked by `apply` and reported by `check` | convergence | PG | PR-2 |
| Refusals: missing, privileged and double-kind logins; non-superuser provisioner without the needed rights; `current` on an old schema; `present-objects` on a database before `0065` grants only the existing objects | inputs and compatibility | PG | PR-2 |
| A failure partway leaves earlier grants unchanged; two concurrent calls on one database both succeed | transaction and lock | PG | PR-2 |
| SQL rendering: identifier validation, grouping, column lists, quoting | pure | fast | PR-2 |
| Deployment `provision` with a manifest grants every listed login; without one only `intake_api`; refuses an unknown kind | entry point | PG | PR-3 |
| `apply-upgrade` still refuses without the confirmation and with a held claim; after `provision` grants Apply logins on a pre-`0065` database, the writer still refuses `claim_location_unbound` | the gate | PG and process | PR-3 |
| Development setup reruns converge; the existing `dev-retained-grants` and `dev-agent-writer` tests pass | entry point | PG | PR-3 |
| Fixture provisioning time and PG tier wall time against the PR-1 baseline | cost | recorded on the PR | PR-2, PR-4 |
| Full fast, PG, process and serial process tiers | regressions | all | every PR |

Limits: the tests run on the test server's PostgreSQL 17, as deployment does. They do not exercise a real deployment upgrade; PR-3 records a manual rerun of `provision` against a retained development database migrated with today's build.

## Migration, rollout and recovery

No database migration. Rollout follows the PRs:

- **PR-1 and PR-2** change no privileges: callers keep calling the same functions, which now render the matrix.
- **PR-3** changes the deployment upgrade procedure:
  - The README's per-migration grant notes (lines 162, 164, 166, 260 and 262) become "rerun `provision`".
  - It runs on every `docker compose up` before the API starts. The existing order stays: drain and stop every old-build process, let `provision` migrate and provision, then start the new build.
  - For a retained deployment, the README asks the operator to write the manifest and run `provision` in `check` mode once, to see what the first `apply` will revoke.
- **PR-4** changes tests only.

Rollback to an older binary:

- The older API and workers refuse a database whose migrations differ from theirs. Rolling back across a migration still needs the backup taken before it (README line 225). A restored database has no grants (`--no-acl`), so the older build's own provisioning must run against it, as it does today.
- Without a migration in between, the older build's grant functions only add. Its rerun re-grants anything the newer matrix removed, and leaves anything the newer matrix added until the newer build's next `provision` revokes it. The older build therefore works after a rollback.
- Rolling back PR-3 itself restores the hand-refresh procedure; the manifest file is then ignored.

## Risks and open decisions

Risks:

- **Fixture API roles widen** to the production composition, which could hide a test that relied on a missing grant. PR-4 lists every test that requested a narrower set and runs the full tiers.
- **The first convergent run on a retained deployment** removes hand-granted privileges an operator relied on. `check` mode and the README step mitigate it.
- **Concurrent plans** may add grants between PR-1 and PR-2. The snapshot catches each one, and PR-2 absorbs them.

Decisions for the user:

1. **Deployment logins.** Should `provision` keep granting operator-created logins named in a manifest (recommended), or also create them and take their passwords as secrets?
2. **First convergent run.** Is revoking unlisted privileges on a retained deployment acceptable after a `check` preview (recommended), or should deployments stay `grant-only` for a release?
3. **Broader grants found.** Keep the API's whole-row `outbox` UPDATE and its lineage and attempt-lot UPDATEs unchanged here and record them in the register (recommended), or narrow them in this change?
4. **`executor_deployment_origin_target()` and `PUBLIC`.** Revoke its `PUBLIC` EXECUTE in a small new migration outside this change (recommended), or leave it?
5. **`PUBLIC` CONNECT and TEMP** on intake databases. Leave as is (recommended for this change), or revoke them and grant CONNECT per login?
6. **Role settings scope.** `ALTER ROLE ... IN DATABASE` (recommended) rather than BI-029's role-wide `ALTER ROLE ... SET`. BI-029's runtime check works with either.
