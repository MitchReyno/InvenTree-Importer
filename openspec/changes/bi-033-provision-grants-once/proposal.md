# Change proposal

## Problem and intended outcome

Each intake runtime role (the web API, the agent coordinator, the Examine writer, the media worker, the Apply runner and writer, and the DBOS scheduler) gets its database privileges from per-area grant functions. Development setup, deployment provisioning and about 40 test files each call those functions in their own combinations and order. Nothing lists every role and what it may do, so a new table is granted only to the roles whose function someone edits. A retained deployment picks up a migration's new grants only through hand-written README steps, one per migration, that tell the operator to "refresh the grants the way they were provisioned". A missed step shows up at runtime as a refused query or a stuck dispatch ([#1181](https://github.com/MitchReyno/InvenTree-Importer/issues/1181)).

The outcome:

- One provisioning function and one role-to-privilege matrix, held as data, that cover every runtime role and every object in the schema, including deliberate denials, column-level grants and role settings.
- Development setup, the two development scripts that grant (`scripts/dev-services.cjs`, `scripts/capture-setup.cjs`), deployment provisioning and the test fixtures all provision through it.
- It is safe to rerun. A rerun grants what the matrix allows and revokes nothing, so after an upgrade the operator reruns the one provisioning step instead of following per-migration grant instructions. A read-only check reports privileges the matrix does not allow; removing them stays a manual operator task.
- A PG test compares the live catalogue with the matrix and fails when a migration adds a table, sequence, function or column-scoped column that the matrix does not classify.

The behaviour of every role must stay exactly as it is today. The first step pins today's grants in a catalogue test before anything moves.

## Change identity and linked items

Change name: `bi-033-provision-grants-once`. Branches and commit/PR subjects use it, for example `refactor(bi-033-provision-grants-once): grant from one matrix`.

Linked item: BI-033 (Provision database grants from one matrix), tracked in `.openspec.yaml` under Maintenance by this change. It clears [#1181](https://github.com/MitchReyno/InvenTree-Importer/issues/1181).

## Current behavior and evidence

Grant sources, all in `intake-server/src/`:

- Per-area functions: `operations/grants.ts` (`grantProjection`, `grantFoundation`), `capture/grants.ts` (`grantCaptureRead`, `grantCaptureInputLocks`, `grantCapture`, `grantCaptureAgentWrites`), `execution/grants.ts` (`grantExecutor` by purpose), `review/grants.ts` (`grantManual` by purpose), `media/grants.ts` (`grantMedia` by six purposes), `research/grants.ts` and `processing/grants.ts` (`grantProcessing` by purpose, `grantAgentWriter`). They only add privileges; none revokes.
- Grants outside any function: the media worker's `UPDATE(revision) ON media_batch` is written out at `dev/setup.ts:76`, `dev/setup.ts:185`, `dev/readonly-setup.ts:54` and `src/media/figure-renders.functional.test.ts:359`; the scheduler's `CREATE ON DATABASE` at `dev/readonly-setup.ts:41`, `tests/support/manual.ts:201` and `tests/support/processing.ts:130`.
- `grantExecutor` and `grantManual` check `to_regclass` before eight table groups, so they run on databases migrated only up to an older migration, which `tests/support/manual.ts:106` and `src/dev/retained-grants.integration.test.ts:17` rely on.
- Migrations own function privileges: 13 of the 14 `SECURITY DEFINER` functions are revoked from `PUBLIC` in the migration that creates them. Migration `0019` notes that a migration never creates roles.

Callers:

- Development setup (`dev/setup.ts:171-186`) migrates, then calls the functions for the API, coordinator and media roles, `dev/retained-grants.ts` for the fake target's Apply runner and writer, and `dev/agent-writer.ts:124` for the Examine writer.
- Deployment provisioning (`operations/deployment-provision.service.ts:18-29`) migrates as `postgres`, then creates and grants `intake_api` only. The README (`tooling/deployment/README.md:96`) says the coordinator, scheduler, Examine writer, media and Apply logins are "pre-provisioned": no command grants them. The upgrade notes for migrations `0038`, `0041`, `0042`, `0045` and `0049` (README lines 162-166, 260-262) each ask the operator to refresh named roles' grants by hand.
- The Apply upgrade step (`operations/retained-apply.service.ts:12-41`, Compose profile `apply-upgrade`) refreshes the Apply runner and writer grants and then performs the trusted claim-location bind, which needs the operator's `INTAKE_EARLIER_WRITER_EXITED=1` confirmation (`execution/cutover-bind.service.ts:59`).
- Test fixtures compose their own roles: `tests/support/processing.ts:113-135` gives its API role foundation, capture and processing grants only, so about 30 test sites add `grantMedia(..., 'api')` or `grantManual(..., 'api')` by hand; `tests/support/manual.ts:176-211` adds an ad hoc `SELECT ON processing_job, processing_question`.

Characterization run for this plan (a scratch database on the test server, migrated to `0066`, each role composition granted to a fresh role exactly as the callers above do):

- The schema has 168 tables, 1 view, 3 sequences and 36 functions in `public`. Today's grants produce 1,012 privilege entries over eight role kinds: 771 table-level, 224 column-level on 36 tables, 7 schema, 2 sequence, 7 function and 1 database entry, plus the Examine writer's membership in `intake_agent_writer_marker`.
- Two objects are granted to no role on purpose: `executor_origin_target` and `processing_transition_sequence_seq`, both reached only through `SECURITY DEFINER` triggers.
- Granting today's API composition took 25-29 ms on an idle server; the coordinator 7 ms, the Examine writer 6-8 ms, the media worker 4-6 ms, the Apply runner and writer 10-12 ms each. A rerun took the same time and changed nothing.

The full findings, including grants that look broader or narrower than needed, are in the design's [characterization findings](design.md#characterization-findings).

## Scope and non-goals

Included:

- A characterization PG test that pins today's catalogue privileges for every role kind, before any refactor.
- The matrix as typed data in `intake-server/src`, the provisioning function with apply and check modes, and the PG tests comparing it with the catalogue, including the unclassified-object test.
- Moving development setup, the Examine writer setup, the two development scripts, the retained Apply grant refresh, deployment provisioning and the test fixtures onto it, and removing the per-area grant functions.
- Deployment provisioning for every runtime login, named in a provisioning manifest that is validated before any effect, with the migration, `intake_api`'s password and the grants made in one transaction. Each overlay declares the login each of its services connects as, by name only; `provision` refuses when a declared login is neither in the manifest nor named as hand-managed with that kind, or is named under two kinds, so the overlays do not start. The README's per-migration grant refresh steps are replaced by rerunning `provision` for manifest logins; hand-managed logins get role settings through a trusted `provision settings` command. Every deployment entry point, the Apply upgrade included, reads which logins are managed and which hand-managed from the same declarations.
- A read-only `check` that reports extra privileges, grant options, memberships and settings with stable codes.
- A trusted step after an archive restore that brings back the function privileges the migrations set and gives the scheduler login the deployment declares ownership of the restored `dbos` objects, since archives carry no privileges or owners.
- Role settings in the matrix, needed first by BI-029's runner parameter-logging limits.

Non-goals:

- Changing what any role may do. Where the characterization shows a grant that looks unneeded, the design records it as an open question; removing it is separate work.
- Creating or rotating the passwords of deployment logins other than `intake_api`. The operator still creates them; provisioning grants them and checks their attributes.
- Changing function privileges set by migrations, or the default privileges `PUBLIC` holds on the database and schema. The matrix records them and the test checks them; only the post-restore step writes function privileges, to the state the migrations set.
- Changing the claim-location bind or its confirmation. The Apply upgrade step keeps it.
- Changing the backup command, or how restore validates and restores. Archives are dumped and restored with `--no-acl` (`operations/pg-tools.ts:86,95`). `operations restore` gains only a check that it owns the destination, then, written last, a restore identifier in the destination database's comment and a completion record in its new blob root; the new post-restore step verifies it, runs after `operations restore` and leaves the restore quarantined.
- Revoking anything. Provisioning only adds, and there is no automated revoke or restore. The operator removes what `check` reports by hand; automating that is a follow-up, [#1182](https://github.com/MitchReyno/InvenTree-Importer/issues/1182).
- Moving runtime roles to shared group roles (see the design's [rejected alternatives](design.md#direct-grants-to-each-login)).

## Reuse and dependency assessment

The work is SQL privilege management inside the existing intake server, which already depends on `pg` and runs migrations through `operations/migrate.service.ts`.

| Option and relevant version                                                                                                                                                      | Goal fit and strengths                                                                                                                                                              | Limitations, risks and total adoption cost                                                                                                                                                                                                             | Primary evidence and date checked                                                                                                                                                                                                                          | Unknowns / proof of fit                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Extend the existing TypeScript provisioning with a data matrix (recommended)                                                                                                     | Keeps today's callers, transaction handling and role checks; the matrix is readable by the tests and type-checked; reruns can compare against the catalogue in the same transaction | Custom SQL generation and diffing, about one module; must be tested against the real catalogue                                                                                                                                                         | `intake-server/src/*/grants.ts`, `operations/deployment-provision.service.ts`; PostgreSQL 17 [`aclexplode`](https://www.postgresql.org/docs/17/functions-info.html) and [privileges](https://www.postgresql.org/docs/17/ddl-priv.html), checked 2026-12-07 | Per-database cost, measured against today's in PR-2 and PR-4 |
| A provisioning SQL file or `plpgsql` procedure created by a migration                                                                                                            | No TypeScript generation                                                                                                                                                            | Migrations are immutable, so every matrix change needs a new migration; role names are runtime input; the tests could not read the matrix as data                                                                                                      | `intake-server/migrations/`, [migration names](../../../intake-server/ARCHITECTURE.md#postgresql-and-exact-authority)                                                                                                                                          | —                                                            |
| Declarative schema or role tools: [pgroll](https://github.com/xataio/pgroll), [Atlas](https://atlasgo.io/), [Sqitch](https://sqitch.org/), [pgschema](https://www.pgschema.com/) | Some can declare grants or diff a schema                                                                                                                                            | A new runtime or binary dependency in deployment images; each owns migrations or a schema model, which would compete with the reviewed SQL migrations and `migrate.service.ts`; none models this app's role kinds, column-scope rules or role settings | Project sites linked, checked 2026-12-07                                                                                                                                                                                                                   | Not adopted; no proof of fit attempted                       |

Recommendation: extend the existing TypeScript provisioning. The contract that matters here (exactly which login may do what, with deliberate denials and the Apply confirmation gate) is this application's policy; a schema tool would add a dependency without owning it.

## Capabilities

### New capabilities

- `runtime-access-provisioning`: provisioning every runtime login's database privileges from one matrix; additive reruns that refuse unsupported access paths; the read-only check; deployment provisioning of every login named in the manifest, with overlay requirements; the upgrade step that replaces per-migration grant refreshes; and the post-restore step for function privileges and scheduler state.

### Modified capabilities

- `operations-backup-restore`: "Operations quarantined restore" gains a prerequisite, that the restoring role owns the destination database or is a superuser, and completion evidence: a restore identifier in the database's comment and a receipt in the new blob root, which the post-restore step verifies. Its "Operations explicit migration step" requirement already forbids web startup and workers from provisioning grants, and this change keeps that.

## Impact and dependencies

- Intake server: new `src/operations/access/` module (matrix and provisioning); every `*/grants.ts` removed by the end; `dev/setup.ts`, `dev/readonly-setup.ts`, `dev/agent-writer.ts`, `dev/retained-grants.ts`, `operations/deployment-provision.service.ts`, `operations/retained-apply.service.ts`, `scripts/dev-services.cjs` and `scripts/capture-setup.cjs` changed; test fixtures under `tests/support/` and the tests that grant by hand.
- Deployment: `host.compose.yaml`'s `provision` service gains an optional provisioning manifest and subcommands; each overlay declares the logins its services use on one declared database endpoint; the README's provisioning, upgrade and restore steps change.
- Documentation: `tooling/deployment/README.md`, `intake-server/ARCHITECTURE.md`, `intake-server/TESTING.md`.
- Plans that add grants while this is in flight:

  - BI-029 (`bi-029-capture-agent-raw-output`) PR-B adds `agent_session_raw_output` and the coordinator's parameter-logging settings.
  - BI-028 (`bi-028-push-agent-activity-live`) PR-B2 adds a single-row history table read by the API, and PR-B4 adds three server-only columns to `agent_session_inbox`.

  The design's [coordination](design.md#coordination-with-plans-adding-grants) section says how each lands whichever merges first.

## Open decisions and assumptions

Questions for the user are listed in the design's [open decisions](design.md#risks-and-open-decisions). Assumptions:

- Every environment provisions with the role that runs migrations. That is a superuser in deployment, development setup and tests (`postgres`), and the non-superuser owner `intake_dev_migrator` for `scripts/dev-services.cjs`. Provisioning refuses a request needing rights the connection lacks.
- Revocation is never automated here. An operator who wants a retained deployment to match the matrix exactly runs `check` and removes the reported extras by hand.
