# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Spec: [runtime-access-provisioning](specs/runtime-access-provisioning/spec.md), a new capability. Delta: [operations-backup-restore](specs/operations-backup-restore/spec.md), a modified restore requirement (task 6).
- Change name: `bi-033-provision-grants-once`. Linked item: BI-033. Clears [#1181](https://github.com/MitchReyno/InvenTree-Importer/issues/1181).
- Recommendation carried from the proposal: a TypeScript matrix held as data and one provisioning function in the intake server; no new dependency.
- Every task reads `CODE_GUIDELINES.md`, `intake-server/CODE_GUIDELINES.md`, `intake-server/TESTING.md` and `intake-server/ARCHITECTURE.md` first, as `AGENTS.md` requires. Delegated work names them in the brief.

## Completion and commit ordering

Check off an action only after it is done and verified, and stage that `tasks.md` update in the commit with the work. Review, publication, CI and merge actions stay unchecked until they happen. Do not commit in a worktree while a PG or process tier is running there.

## Task map and dependencies

| Task                                                               | Type                          | Prerequisites                | Acceptance                                                                                                     |
| ------------------------------------------------------------------ | ----------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1. Pin today's grants in a catalogue test                          | Test-only                     | Plan merged                  | Design: [verification](design.md#verification-strategy), characterization and negative control                 |
| 2. The matrix and the provisioning function                        | New module                    | Task 1 merged                | Spec: one matrix; adds by default; read-only check; dedicated writer logins. Design verification rows for PR-2 |
| 3. Grant functions render the matrix                               | Behaviour-preserving refactor | Task 2                       | Characterization test unchanged; both development scripts unchanged in effect; cost gate                       |
| 4. Development and Apply entry points                              | Behaviour change              | Tasks 2-3 merged             | Spec: upgrade, Apply gate; design rows for development setup and the gate                                      |
| 5. Deployment provisions every named login                         | Behaviour change and docs     | Task 4                       | Spec: deployment provisioning, upgrade; design rows for the entry point and Compose                            |
| 6. Restore migration-owned function privileges and scheduler state | Behaviour change              | Task 2 merged                | Spec: restored database; design archive round-trip row                                                         |
| 7. Fixtures, tests and development scripts use kinds or sets       | Test and tooling              | Tasks 4-6 merged             | Design: fixtures, fixture cost; the two scripts' rows                                                          |
| 8. Documentation and the register                                  | Docs                          | Task 7                       | Proposal scope                                                                                                 |
| 9. Sync specs and archive                                          | Lifecycle                     | Every other task's PR merged | `docs/openspec.md`, "Final step: sync and archive"                                                             |

Tasks 2 and 3 ship together because the wrappers are what proves the matrix equals today's grants on every existing caller. Tasks 4, 5 and 6 ship together as the operator-visible change.

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                                                                | Task coverage       | Why this boundary                                                                   | Prerequisites and merge order                     | Base, branch and subject                                                                                                                      | Verification and merge gates                                                                                                                                                                                                                                           |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan   | This plan and BI-033                                                                                                                                                                                                                     | None                | Planning is reviewed before implementation                                          | None                                              | `main`, `docs/bi-033-provision-grants-once`, `docs(bi-033-provision-grants-once): plan one grant matrix`                                      | Independent plan review; Markdown lint; OpenSpec strict validation; overlap check                                                                                                                                                                                      |
| PR-1   | The characterization test and snapshot, and the fixture-cost baseline                                                                                                                                                                    | 1                   | Pins behaviour before anything moves; conflicts with no other plan                  | Plan merged                                       | `main`, `test/bi-033-provision-grants-once-characterize`, `test(bi-033-provision-grants-once): pin today's grants in a catalogue test`        | Independent exact-head review; the negative control recorded on the PR; PG tier; CI green                                                                                                                                                                              |
| PR-2   | The matrix, `provisionAccess`, its tests, every grant function rendering the matrix, and `capture-setup.cjs` passing its transaction client                                                                                              | 2, 3                | Equivalence is proven on every current caller in one review                         | PR-1 merged; absorbs any grants merged since      | `main`, `refactor/bi-033-provision-grants-once-matrix`, `refactor(bi-033-provision-grants-once): grant from one matrix`                       | Characterization test unchanged; fast, PG, process and serial tiers; both scripts run through their documented commands; cost gate met on the wrapper path; CI green                                                                                                   |
| PR-3   | Development setup, the Apply upgrade and deployment `provision` on kinds; the manifest, overlay requirements and `check`; the post-restore step; the README and the spec                                                                 | 4, 5, 6             | The operator-visible change, its recovery steps and its documentation ship together | PR-2 merged                                       | `main`, `feat/bi-033-provision-grants-once-entry-points`, `feat(bi-033-provision-grants-once): provision every runtime login on each upgrade` | Fast, PG, process and serial tiers; disposable Compose check recorded; manual rerun on a retained development database recorded; CI green                                                                                                                              |
| PR-4   | Fixtures, tests and both development scripts on kinds or sets; the wrappers and the snapshot removed; the documentation                                                                                                                  | 7, 8                | Test and tooling churn across about 40 files, separate from the behaviour change    | PR-3 merged                                       | `main`, `test/bi-033-provision-grants-once-fixtures`, `test(bi-033-provision-grants-once): provision fixtures by kind`                        | All tiers; cost against the baseline; both scripts run through their documented commands; CI green                                                                                                                                                                     |
| Done   | BI-033 Done and #1181 closed                                                                                                                                                                                                             | Lifecycle follow-up | Status changes only after PR-4 merges                                               | PR-4 merged                                       | `main`, `docs/bi-033-provision-grants-once-done`, `docs(bi-033-provision-grants-once): mark one grant matrix done`                            | Markdown lint; links checked                                                                                                                                                                                                                                           |
| Final  | Reconcile `tasks.md`, run the overlap check, sync the delta specs, record the final open items and archive. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then. | 9                   | The repository's final step for every change, after all other work has merged       | Done merged; obeys any hold the user places on it | `main`, `docs/bi-033-provision-grants-once-archive`, `docs(bi-033-provision-grants-once): sync specs and archive`                             | `pnpm openspec:overlap --change bi-033-provision-grants-once`; OpenSpec strict validation; Markdown lint; `pnpm test:known-issues`; after this pull request merges into `main`, the change's worktrees and local branches are removed and the change is fully archived |

Coordination with BI-029 PR-B and BI-028 PR-B2 and PR-B4 is in the design's [coordination](design.md#coordination-with-plans-adding-grants) section. From PR-1 until PR-2, a plan that adds grants regenerates the snapshot; from PR-2 until PR-4, it updates both the matrix and the snapshot. BI-029 keeps its own settings step until PR-3 has merged.

## 1. Pin today's grants in a catalogue test

- PR delivery: PR-1.

- Outcome: a PG test fails whenever any role kind's privileges change, or an object or column-scoped column appears in `public`, so the refactor can't change behaviour unseen.

- Scope and approach:
  - `intake-server/src/db/access-characterization.integration.test.ts` creates eight fresh logins in one migrated database and grants each today's composition from the design's [role kinds](design.md#role-kinds) table, calling the existing functions exactly as their production callers do.
  - It reads the catalogue with `aclexplode` (tables, views, sequences, columns with grant options, functions, schema `public`, the database), `pg_auth_members` with its `inherit_option`, `set_option` and `admin_option`, and `pg_db_role_setting`. It replaces login names with kind names and compares the sorted result with `tests/fixtures/access/current-grants.tsv`.
  - The snapshot also lists, separately from the grants:
    - every relation, sequence and function in `public`, with its owner-only state;
    - the full column inventory of every table that some kind is granted by column;
    - `PUBLIC`'s privileges on the schema, the database and every function.
  - On a mismatch the failure prints the added and missing lines. `INTAKE_ACCESS_SNAPSHOT=update` rewrites the snapshot for a developer; the diff is reviewed like code.
  - A timing script outside the test tree, kept out of the repository, measures each fixture composition's grant time on an idle server; its output goes on the PR.

- Prerequisites: the plan merged.

- Acceptance: the design's characterization and negative-control rows.

- TDD approach: characterization.
  - Write the test against an empty snapshot and watch it fail listing every entry.
  - Generate the snapshot and check its counts against the plan: 1,012 grant entries over eight kinds at `0066`, plus any grants merged since.
  - Then run the negative control.

- Verification: `pnpm --filter @invimport/intake-server test:pg` for the new file, then `pnpm db:intake test`; `pnpm typecheck:intake`; `pnpm lint:readability`; `pnpm format:check`.

- Risks and decisions: test-database role names are random, so normalizing them to kinds must not hide a privilege granted to the wrong login. Each login receives one kind, and the test asserts each normalized name comes from exactly one login.

- [ ] 1.1 Read the guidelines and `TESTING.md`, and confirm the eight compositions against the callers at the current trunk head, including any grants merged since `086e8d39`.

- [ ] 1.2 RED: add the test with an empty snapshot and confirm it fails listing the catalogue.

- [ ] 1.3 GREEN: generate the snapshot, review it against the design's matrix, and confirm the test passes twice in a row.

- [ ] 1.4 Negative control: remove one column from one grant statement, confirm the test fails naming that entry, then restore the file from a backup copy taken before the edit and confirm its SHA-256 matches.

- [ ] 1.5 Measure the fixture-cost baseline and record it, with a PG tier wall time, in the PR description.

- [ ] 1.6 Run the PG tier and the required checks, and record the results.

## 2. The matrix and the provisioning function

- PR delivery: PR-2.

- Outcome: one matrix holds every role's privileges as data, and `provisionAccess` grants and checks, in one transaction or the caller's.

- Scope and approach:
  - New `intake-server/src/operations/access/`, in erasable TypeScript:
    - one matrix file per area, and `kinds.ts`;
    - `provision.ts`: login and provisioner checks, catalogue read, diff, and SQL rendering;
    - a sets request for tests and the two development scripts.
  - Rows follow the design's [matrix shape](design.md#matrix-shape):
    - object rows, with column lists for column-scoped tables;
    - denials with reasons, and owner-only objects;
    - function rows with their `PUBLIC` state, and write guards;
    - the schema and database rows;
    - the marker membership with its options, and role settings;
    - the `fake_*` exception.
  - Translate the [current matrix](design.md#current-matrix) row by row.
  - Modes `grant` and `check`; schemas `current` and `present-objects`, with column projection; pool (own transaction begun as `READ COMMITTED`) or joined client (refusing `access_transaction_isolation_unsupported` above `READ COMMITTED`); `migrate()`'s lock taken before the ledger read, through one helper shared with `migrate()` (add its file to the test-template digest inputs in `intake-server/tests/support/database.ts` and run `migrate.integration.test.ts`, and the file list in `intake-server/TESTING.md`, as `bi-052-intake-services-and-repositories` requires of whichever change adds the helper) that waits up to a 15-minute budget under `SET LOCAL statement_timeout` and then restores the timeout it read (`access_migration_lock_timeout`); race-tolerant marker creation; the cluster-wide login claim in `grant` mode (a per-login transaction advisory lock, then `pg_locks` checked for the same key in any other backend, refusing `access_login_provisioning_concurrent`), taken by kind or by set before any role state is read; the cluster-wide writer checks (`access_login_marked_non_writer`, and `pg_shdepend` for the login and every role it reaches through `pg_auth_members`, plus a refusal when it reaches any role with an OID below 16384, the bootstrap superuser and every predefined role, before any marker grant, by kind or by set); the refusals the spec names.

- Prerequisites: task 1 merged.

- Acceptance: the spec requirements "One matrix defines every runtime login's privileges", "Provisioning adds by default and refuses unsupported access paths", "The access check reads only" and "Writer logins are dedicated across the cluster"; the design's verification rows for PR-2.

- TDD approach:
  - RED first for each behaviour in `intake-server/src/db/access-provisioning.integration.test.ts`, as listed below.
  - Fast tests for SQL rendering in `intake-server/src/db/access-render.test.ts`.
  - The equivalence case provisions each kind through `provisionAccess` and compares with the PR-1 snapshot; it fails until every row is translated.

- Verification: the new files, then `pnpm test:intake`, `pnpm db:intake test`; `pnpm typecheck:intake`; `pnpm lint:readability`; `pnpm format:check`.

- Risks and decisions:
  - The classification test must read the same catalogue a migration produces. It runs against a cloned template, not hand-made tables, except for the scratch objects it creates on purpose.
  - The marker race test must not drop the real marker on the shared server. It calls the same creation helper with a random role name and drops that.

- [ ] 2.1 Confirm the snapshot on the current trunk, and list grants merged since PR-1 to translate.

- [ ] 2.2 RED: add the PG and fast tests and confirm each fails for the stated reason.
  - [ ] 2.2.1 classification: a scratch table, sequence, `SECURITY DEFINER` function and a scratch column on a column-scoped table each fail by name; no migration creates a `fake_*` object;
  - [ ] 2.2.2 effective access: `has_*_privilege` for a real login of each kind equals the matrix plus `PUBLIC`; the coordinator's inbox insert with `actor_id`, the API's insert into `executor_target_claim` and the coordinator's capture-lot label update return `42501`; `is_agent_writer()` is true only for the writer;
  - [ ] 2.2.3 additive only: `grant` reruns report nothing and leave a stray privilege; `check` reports stray table, column, sequence, function, schema and database grants, a grant option, a marker membership and a setting, and changes nothing;
  - [ ] 2.2.4 a row narrowed from a table grant to column grants: `grant` keeps the table grant and `check` reports it as extra;
  - [ ] 2.2.5 refusals: missing, privileged, object-owning, member-of-another-role and double-kind logins; a provisioner lacking CREATEROLE or the parameter SET when the request needs them; a non-superuser owner granting `foundation` succeeds; `current` on a database before `0065`; an unknown set;
  - [ ] 2.2.6 `present-objects` on databases before `0065` and before `0066` grants exactly the snapshot's entries for the tables and columns that exist, skipping `processing_job.step_instructions`, with no classification;
  - [ ] 2.2.7 locks: provisioning started while another session holds the migration lock for longer than the pool's five-second statement timeout waits, shown by `pg_blocking_pids`, then reads the committed ledger and runs its next statement under the restored five-second timeout; with the budget shortened, a longer hold refuses `access_migration_lock_timeout` with no change; two databases creating the same new cluster role at once both succeed;
  - [ ] 2.2.8 a forced failure partway leaves earlier grants unchanged; a call joined to a caller's transaction rolls back with it; a call joined to a `REPEATABLE READ` or `SERIALIZABLE` transaction refuses `access_transaction_isolation_unsupported` before any change;
  - [ ] 2.2.9 role settings: a fresh connection by a newly provisioned `agent-runner` login reads both parameter values from `current_setting`;
  - [ ] 2.2.10 equivalence with the snapshot for all eight kinds;
  - [ ] 2.2.11 two databases, both orders: `agent-writer` in the first then `agent-runner` in the second refuses `access_login_marked_non_writer`; `api` in the first then `agent-writer` in the second refuses `access_writer_login_shared`; neither database changes and the writer still writes in the first; the same orders mixing the `grantAgentWriter` set wrapper with kind `api`. Concurrent: for each of those four pairs, hold either request open on a joined client after it has provisioned, and run the other; it refuses `access_login_provisioning_concurrent`, and its database's grants and the login's marker membership are unchanged. Commit the held request, and the rerun refuses with the committed-state code. Commit before scan: let the other request commit after this request's transaction has begun but before its claim scans `pg_locks`; it refuses with the committed-state code and changes nothing;
  - [ ] 2.2.12 fixture fakes: a real manual fixture with its `fake_*` inventory tables provisions by kind in `current` mode with `fixtureFakes`; a `fake_*` table is refused without it or in a `protected-read-only` target database; a non-fake scratch table is still refused.

- [ ] 2.3 GREEN: add the matrix, kinds and `provisionAccess`, and make every test pass.

- [ ] 2.4 Refactor within the module, and check that every matrix file stays readable as a table a reviewer can compare with migrations.

## 3. Grant functions render the matrix

- PR delivery: PR-2.

- Outcome: every existing caller, including the two development scripts, gets its grants from the matrix with no change in privileges, so a new grant is a matrix row from this PR on.

- Scope and approach:
  - Each `grant*` function in `operations/`, `capture/`, `execution/`, `review/`, `media/`, `research/` and `processing/` becomes a thin wrapper. The wrappers granting the marker (`grantCaptureAgentWrites`, `grantAgentWriter`) apply the same cluster-wide writer checks as the kind path. It calls `provisionAccess` in `grant` mode with the `present-objects` schema and its sets, keeping its signature, and accepts a pool or a client.
  - The ad hoc `UPDATE(revision) ON media_batch` and `CREATE ON DATABASE` statements in `dev/setup.ts`, `dev/readonly-setup.ts` and the fixtures call the `media-worker` and `scheduler` sets instead.
  - `scripts/capture-setup.cjs` moves its work into an explicit transaction on one client. It takes `migrate()`'s lock immediately after `BEGIN`, before its attribution reads and writes, and passes that client to the wrappers, so provisioning joins its transaction rather than committing it early. `scripts/dev-services.cjs` is unchanged: its wrapper call runs as the non-superuser owner, which `foundation` allows.
  - Fixture batching, if the gate needs it, is part of this task.

- Prerequisites: task 2.

- Acceptance: the PR-1 characterization test passes unchanged; both scripts grant exactly what they did; the cost gate holds on the wrapper path.

- TDD approach:
  - Behaviour-preserving refactor; the characterization test and the full tiers are the regression.
  - For `capture-setup.cjs`, first run it against a disposable database on the current code and record its grants, then compare after the change.

- Verification: `pnpm db:intake test`, `pnpm db:intake test:functional` (including serial); `pnpm test:intake`; typecheck, lint and format checks; both scripts through their documented commands (`intake-server/README.md:34`, `pnpm --filter @invimport/intake-server db:dev migrate`) against disposable databases; the fixture-cost measurement.

- Risks and decisions: each wrapper call is its own transaction and catalogue read. The measurement decides whether batching is needed.

- [ ] 3.1 Replace each function's body with its sets, keeping signatures, and move the ad hoc statements onto sets.

- [ ] 3.2 Move `capture-setup.cjs` onto one transaction client that takes the migration lock first, and confirm both scripts' grants are unchanged. Start the real command while another session holds the migration lock, and confirm through `pg_locks` that it waits on that lock before writing any attribution row, then completes once the migration commits.

- [ ] 3.3 Confirm the characterization test passes without a snapshot change.

- [ ] 3.4 Run the fast, PG, process and serial tiers, and record the results.

- [ ] 3.5 Measure the wrapper path's fixture cost and PG tier wall time against the PR-1 baseline. If it misses the gate, batch the composite fixtures in `tests/support/` into one sets request per login, then measure again. PR-2 does not merge until the gate holds; record the final figures.

## 4. Development and Apply entry points

- PR delivery: PR-3.

- Outcome: development setup and the Apply upgrade provision their logins by kind in `grant` mode, development setup reports any extra privileges, and the claim-location bind is unchanged.

- Scope and approach:
  - `dev/setup.ts` provisions the API, coordinator, media and writer logins and, for the fake target, the Apply runner and writer, in one call after `migrate`. This replaces the grant calls at lines 175-185 and `grantRetainedRunner`. It then runs `check` and prints any extra privileges. Development setup has no bind to keep (BI-042 D8).
  - `dev/readonly-setup.ts` and `dev/agent-writer.ts` provision by kind.
  - `operations/retained-apply.service.ts` replaces `refreshApplyGrants` with one `provisionAccess` call for its two logins, both marked hand-managed until task 5 resolves their mode, then binds as before.
  - Role settings now reach the coordinator login through its kind. BI-029's own settings step can be removed once this PR and task 5's `provision settings` command have merged; record that on the PR.

- Prerequisites: tasks 2-3 merged.

- Acceptance: the spec requirement "Upgrading replaces per-migration grant refreshes" (Apply scenario); the design rows for development setup and the gate.

- TDD approach:
  - RED: a PG test provisions a development login with a stray privilege and expects setup's report to name it and leave it in place. It fails because setup reports nothing today.
  - RED: an Apply upgrade test starts from Apply runner and writer logins holding none of their grants. The upgrade gives each its kind, and the catalogue equals the matrix for both. With the writer login also holding the agent-writer marker, the upgrade refuses `access_login_marked_non_writer` and the runner login gains nothing. It fails today because `refreshApplyGrants` refuses nothing and commits the runner's grants first.
  - Preservation regressions, passing before and after: on a deployment retained from before `0065` and migrated through it, the writer still refuses `claim_location_unbound` after provisioning, and the upgrade refuses without the confirmation (as `tests/execution/effects-cutover.functional.test.ts:1526-1543` already checks).
  - GREEN with the entry-point changes. `dev-retained-grants` and `dev-agent-writer` move to the new calls and keep their assertions.

- Verification: the PG and process tiers including `tests/system/serial/`; a manual rerun of development setup against a retained development database created with today's build, recorded on the PR with what `check` reported.

- Risks and decisions: none beyond the design's.

- [ ] 4.1 Confirm the Apply gate's current refusals and the setup order at the trunk head.

- [ ] 4.2 RED: add the report and Apply-gate tests and confirm they fail for the stated reasons.

- [ ] 4.3 GREEN: change `dev/setup.ts`, `dev/readonly-setup.ts`, `dev/agent-writer.ts` and `operations/retained-apply.service.ts`, and remove `dev/retained-grants.ts`'s grant function.

- [ ] 4.4 Run the tiers and the manual retained-database rerun, and record the results.

## 5. Deployment provisions every named login

- PR delivery: PR-3.

- Outcome: `provision` validates its manifest first, then migrates and grants `intake_api` and every manifest login in one transaction. It refuses when a login an enabled overlay's service uses is unprovisioned. It offers a read-only `check` and `settings` for hand-managed logins. The README's upgrade procedure needs no per-migration grant step for manifest kinds.

- Scope and approach:
  - One declaration reader resolves each login's kind and management mode from the manifest, the hand-managed entries, the overlay declarations and `INTAKE_PROVISION_DATABASE`; `provision`, `check`, `settings`, `apply-upgrade` and `post-restore` all use it. A login named in both the manifest and the hand-managed entries refuses `access_login_kind_conflict`.
  - `operations/deployment-provision.service.ts` gains subcommands:
    - The default validates the manifest (`INTAKE_PROVISION_ROLES_FILE`) and the hand-managed entries (`INTAKE_PROVISION_HAND_MANAGED=<kind>:<login>,...`); one kind per login across `intake_api`, the manifest, the hand-managed entries and the overlay declarations (`access_login_kind_conflict`); for every hand-managed login, only the marker check (`access_login_marked_non_writer`) and, for a declared `agent-writer`, the cross-database check (`access_writer_login_shared`), granting it nothing; one scheduler login per database, and, under the provisioning lock, that an existing `dbos` schema is owned by that login (both `access_scheduler_login_conflict`); and every overlay-declared `<kind>:<login>` against a manifest or hand-managed entry with that login and kind. The declaration checks read only the environment and the manifest. Then, in one `READ COMMITTED` transaction on one client, it takes the migration lock, runs the login checks for every manifest login's kind and the hand-managed checks, checks the `dbos` owner, migrates on that client (`migrate()` gains a client parameter), ensures `intake_api` and sets its password, and calls `provisionAccess` joined to the transaction, which grants and applies each manifest login's role settings. Any refusal rolls all of it back.
    - `check` validates, runs the shared `dbos` owner check and the hand-managed writer checks, reporting the codes `provision` would refuse with, and reports without migrating, creating a login or setting a password, and exits nonzero when there are differences.
    - `settings --login <name> --kind <kind>` runs the same declaration checks, then in one transaction the hand-managed checks and that kind's role settings, for a login hand-managed under that kind; it refuses `access_login_kind_conflict` otherwise.
  - `operations/retained-apply.service.ts` resolves its two logins through the declaration reader after checking its configuration URLs: a manifest login as managed, a hand-managed one as hand-managed, and a login in neither refuses `access_service_login_unprovisioned`. The `apply-upgrade` service receives the manifest, `INTAKE_PROVISION_HAND_MANAGED` and the Apply login variables.
  - `tooling/deployment/host.compose.yaml` mounts the manifest read-only when set, and defines `INTAKE_PROVISION_DATABASE`. The `database` service's `POSTGRES_DB`, `provision`, the base API's `INTAKE_DATABASE_URL` and the `apply-upgrade` admin connection (`operations/retained-apply-main.ts:10`) all use it in place of the hard-coded `/intake`, and every overlay service receives it. Each overlay requires the non-secret login variables in the design's [overlay table](design.md#deployment-logins-come-from-a-manifest-and-overlays-require-theirs), passes them to `provision` under distinct keys and to its services. The Apply overlay includes its scheduler login.
  - The API entry (`main.ts`) and each overlay service's entry point (`agents/session/session-worker-main.ts`, `media/runtime-config.ts` for both media entries, `review/runner/runner-main.ts`, `operations/retained-apply-main.ts`) check each managed database URL before connecting: any query string or fragment, or a missing explicit port, refuses; then the host, port, database and user resolved by `new Client({ connectionString })` (as `agents/session/database-urls.ts:28` does) must equal `INTAKE_PROVISION_DATABASE`, which also needs an explicit port, and the declared login, or it refuses `database_connection_undeclared`.
  - `tooling/deployment/README.md`:
    - the provisioning section names the manifest, the kinds and the overlay requirements;
    - the notes for migrations `0038`, `0041`, `0042`, `0045` and `0049`, and the overlay prerequisites at line 96, say to rerun `provision`, keeping the legacy refresh wording and naming `provision settings` for logins named as hand-managed;
    - every rollout is additive; `check` reports extras, which the operator removes by hand;
    - the Apply upgrade note keeps its confirmation step.
  - The spec delta lands in this PR.

- Prerequisites: task 4.

- Acceptance: the spec requirements "Deployment provisions every named runtime login", "Deployment logins have one kind across every source" and "Upgrading replaces per-migration grant refreshes"; the design rows for the entry point and Compose.

- TDD approach:
  - RED, in a PG test driving the entry functions:
    - an invalid manifest, and a `check` run, each leave the ledger, the `intake_api` password hash and every ACL unchanged;
    - a declared service login missing from the manifest, or a stale manifest naming a different login, refuses with `access_service_login_unprovisioned` before migrating;
    - an Apply-only rollout requires the runner, writer and scheduler logins;
    - one login declared as both the coordinator's runner and its Examine writer refuses `access_login_kind_conflict` before migrating, and the ledger, the `intake_api` password hash and every ACL are unchanged, whether the manifest or the hand-managed entries name it under the two kinds;
    - a retained Examine writer, still holding the marker, redeclared only as a hand-managed `agent-runner`, refuses `access_login_marked_non_writer` before migrating, and `check` reports the same code and exits nonzero, each with the same nothing-changed assertions;
    - with a migration pending, a manifest role created without LOGIN refuses `access_login_cannot_login`, and the ledger, the `intake_api` password hash and every ACL are unchanged;
    - a hand-managed `agent-writer` that inherits a group role with SELECT on a table in a second database refuses `access_writer_login_shared` before migrating or rotating the `intake_api` password, with the same nothing-changed assertions;
    - the same, where the group has no grant in the second database but is a member of `pg_read_all_data`, and again of `pg_maintain`;
    - different coordinator and Apply scheduler logins refuse `access_scheduler_login_conflict` before migrating;
    - two successive single-scheduler manifests against one retained database: the first provisions login A and DBOS creates `dbos` as A; with B created and granted database CREATE, `check` with the second manifest, naming B, reports `access_scheduler_login_conflict` and exits nonzero, and `provision` with it refuses the same code with no change;
    - a manifest coordinator login, and a hand-managed one after `provision settings`, each read both settings on a fresh connection;
    - a manifest of four logins grants each its kind;
    - with a migration pending, a manifest naming a replacement coordinator login the operator has not created refuses `access_login_missing`, and the ledger, the `intake_api` password hash and every ACL are unchanged;
    - one login named in both the manifest and the hand-managed entries refuses `access_login_kind_conflict` with the same nothing-changed assertions.
  - RED, through the `apply-upgrade` entry: an Apply runner login that inherits a group role, in the manifest, refuses `access_login_membership_unsupported` with neither login changed; named hand-managed as `manual-runner` instead, it is refreshed and, with the confirmation, bound; a runner login in neither refuses `access_service_login_unprovisioned`.
  - RED: a hand-granted privilege on the coordinator login survives `provision` and is reported by `check`.
  - RED, fast: each service entry, the API's included, refuses `database_connection_undeclared` when its URL carries a query parameter, omits its port while `PGPORT` names another, or its username, host, port or database differs from the declared login and `INTAKE_PROVISION_DATABASE`.
  - All fail before the entry changes. GREEN with them.

- Verification:
  - the PG tier, and `docker compose config` with each overlay;
  - a disposable Compose project, recorded on the PR, covering:
    - the manifest path;
    - an Apply-only rollout;
    - no manifest, and a stale manifest, each refusing the overlays;
    - a non-default database name in `INTAKE_PROVISION_DATABASE`, carried end to end through `provision`, the API, every overlay service and `apply-upgrade`;
    - naming the logins as hand-managed with their kinds;
    - a one-shot `provision` rerun after a simulated migration and before the workers restart;
  - `npx remark tooling/deployment/README.md --frail --no-stdout`.

- Risks and decisions: the entry point is a one-shot container. Keep its output and refusal codes free of secrets, as today (`deployment_provision_failed`).

- [ ] 5.1 Confirm how each overlay's runtime login is named and documented today, and that every overlay service waits on `provision`.

- [ ] 5.2 RED: add the entry-point tests and confirm they fail.

- [ ] 5.3 GREEN: change the entry point, add the subcommands, and change the Compose files.

- [ ] 5.4 Update the README's provisioning and upgrade sections, and check every changed claim against the code.

- [ ] 5.5 Run the tiers and the disposable Compose check, and record them.

## 6. Restore migration-owned function privileges and scheduler state

- PR delivery: PR-3.

- Outcome: a restored database regains the function privileges its migrations set and its scheduler's ownership of `dbos`, through one trusted step, and the archive round trip is qualified with restricted roles.

- Scope and approach:
  - `provision post-restore` runs as the migration role with the operations configuration of the restore it follows (database, gate root, archive and blob root), and with the deployment declarations, refusing `database_connection_undeclared` unless `INTAKE_PROVISION_DATABASE` names the restore destination. Before any ACL or ownership change it verifies the restore completed there, from evidence restore already checks or leaves, as the design's [restoring](design.md#restoring-migration-owned-function-privileges-and-scheduler-state) section lists: `restoreArchive`'s destination checks (`operations/archive.service.ts:242-252`); the archive's inspection; its `external_binding_sha256` equal to the disabled gate's binding (`archive_external_binding_mismatch`); the database's media store identity equal to the manifest's `store_id` (`restore_identity_mismatch`, as `archive.service.ts:268-273`); and restore's completion record in the blob root, only read, naming the restore identifier in this database's comment, read on the transaction's own connection, the blob root and this archive's manifest SHA-256 (`access_restore_unverified`). `operations/archive.service.ts` gains that record: `restoreArchive` checks its role owns the destination database or is a superuser, before creating the blob root or running `pg_restore` (`restore_database_owner_required`), and after blob publication and its final gate check writes a fresh random identifier as the database comment, then `restore-receipt.json` exclusively into its new blob root. Nothing else in restore changes. It requires a current ledger, and sets every `public` function's `PUBLIC` EXECUTE state to the matrix's. It commits the database comment's `repaired` form, accepting the bare or `repaired` form and refusing `provisioned` (`access_restore_finalized`); deployment `provision` refuses a bare form (`access_restore_unrepaired`) and, in its transaction, rewrites a `repaired` one to `provisioned`, and `check` reports both codes. With `--scheduler <login>`, which must equal the one scheduler login the declarations name (`access_scheduler_login_conflict` otherwise, also when they name none or two), exist and pass that kind's checks for its management mode, all before the first change, it transfers ownership of schema `dbos` and its objects to that scheduler login, as a fresh DBOS launch would create them; with a `dbos` schema and no `--scheduler` it refuses `access_scheduler_state_unowned`. It changes no activation, claim or witness.
  - `check` reports `access_function_privileges_drift` until it has run.
  - The operations README section on restore names the step, before `provision`, and says `INTAKE_PROVISION_DATABASE` must name the restore destination when it runs. It also says, before `provision`, to create a fresh dedicated Examine writer login and change the manifest or hand-managed entry, `INTAKE_AGENT_WRITER_LOGIN` and the coordinator's writer URL together, since the source writer keeps its grants in the source database. It splits that handoff by mode: `provision` grants a manifest writer; for a hand-managed writer the operator installs the writer grants and the marker on the restored database before switching the writer URL. It says `post-restore` can be retried until the first `provision`, and not after.

- Prerequisites: task 2 merged.

- Acceptance: the spec requirements "A restored database regains migration-owned function privileges and scheduler state" "The post-restore step verifies that the restore completed", and the `operations-backup-restore` delta's "Operations quarantined restore".

- TDD approach: RED with a PG test using the real `operations backup` and `operations restore` into `intake_restore_*`.
  - After restore and before the step, `check` reports the drift.
  - After the step and provisioning of restricted logins of every kind, the catalogue equals the matrix including `PUBLIC` function state.
  - The coordinator and the Apply runner each launch DBOS as the one restricted scheduler login against the same restored `dbos` state, and read and update its retained workflows.
  - With scheduler logins A and B both existing and the declarations naming A, `--scheduler B` refuses `access_scheduler_login_conflict` before any change, with the `dbos` owners unchanged; `INTAKE_PROVISION_DATABASE` naming another database refuses `database_connection_undeclared` the same way.
  - Starting apply against it still fails with `apply_disabled`.
  - Negative, each refusing before any change with that database's function ACLs and `dbos` owners unchanged:
    - the step pointed at a current, unrestored source database, or run with the gate enabled;
    - an `intake_restore_*` database migrated to the current build but never restored, with a valid archive bound to the disabled gate, refusing `restore_identity_mismatch`;
    - an archive whose binding differs from the gate's, refusing `archive_external_binding_mismatch`;
    - a restored database whose blob root has no completion record, refusing `access_restore_unverified`;
    - two archives of one store with identical blobs but different database rows: a database restored from the first, with the second archive supplied, refusing `access_restore_unverified`;
    - the endpoint swapped: the same archive restored into two databases, and the step pointed at the second with the first's archive and blob root, refusing `access_restore_unverified`;
    - the gate changed through a test hook, at two points: after the step's first database change, and just before its final check. At each point, once enabled (refusing `externally_disabled_apply_required`) and once rebound with a new epoch while still disabled (refusing `external_activation_changed`). Each rolls back with ACLs and owners unchanged.
  - `operations restore` stopped by a gate change after blob publication writes no record.
  - The source database stays on the cluster with its writer's grants. `provision` for the restored database with the declarations still naming the source writer login refuses `access_writer_login_shared` with no change. After the README's handoff it succeeds, once with the fresh writer in the manifest and once hand-managed with its grants and marker installed as the README says; each time the fresh writer completes a real restricted Examine write.
  - `provision` on a restored database before `post-restore` refuses `access_restore_unrepaired`. After `post-restore` and `provision`, a restore put into service and then disabled under the same binding refuses a second `post-restore` with `access_restore_finalized`, with function ACLs and `dbos` owners unchanged; a second `post-restore` before `provision` succeeds.
  - `operations restore` run by a role that neither owns the destination nor is a superuser, with everything else eligible, refuses `restore_database_owner_required` before creating the blob root or running `pg_restore`: the blob-root path does not exist afterwards and the database has no tables.

- Verification: the PG and process tiers.

- Risks and decisions: the restore runs as the migration role with `--no-owner`, so the restored objects belong to it; the test asserts that, since provisioning needs ownership.

- [ ] 6.1 RED: add the archive round-trip test and confirm it fails at the drift check.

- [ ] 6.2 GREEN: add the step and its report code.

- [ ] 6.3 Document the step in the deployment README's restore guidance, and run the tiers.

## 7. Fixtures, tests and development scripts use kinds or sets

- PR delivery: PR-4.

- Outcome: every fixture provisions its logins by kind in one call, tests that need a narrower role ask for sets, both development scripts call `provisionAccess` directly with their sets, and the transitional wrappers and the snapshot are gone.

- Scope and approach:
  - Fixtures: `tests/support/processing.ts`, `manual.ts`, `manual-process.ts`, `capture-process.ts`, `question-figures.ts`, `media-input-scopes.ts`, `dev-legacy.ts`, and `tests/qualification/media-load.ts`.
  - Tests that call `grant*` directly (listed in the design's [fixtures](design.md#test-fixtures-use-production-kinds) section and found with `grep -rn "grant[A-Z]" tests`): drop the hand-written `grantMedia`/`grantManual` patches the widened API kind now covers, and move deliberate narrow roles onto sets.
  - `scripts/dev-services.cjs` requests `foundation` for `intake_dev_app` as `intake_dev_migrator`. `scripts/capture-setup.cjs` requests `foundation` and `capture` on its transaction client. Neither gains a wider kind.
  - `src/execution/executor.functional.test.ts:564` creates its apply role NOLOGIN; when it moves to sets it creates it with LOGIN, since managed entries refuse `access_login_cannot_login`.
  - Remove every `*/grants.ts` wrapper. Replace the snapshot comparison with the matrix-versus-catalogue and effective-access tests from task 2, keeping the classification test.

- Prerequisites: tasks 4-6 merged.

- Acceptance: the design's fixture and cost rows, and the two scripts' rows.

- TDD approach: test and tooling change. The full tiers are the regression. A test that fails because the API kind widened is either moved to sets, with the reason in the PR description, or shows a real gap to raise.

- Verification: `pnpm test:intake`, `pnpm db:intake test`, `pnpm db:intake test:functional` with serial; both scripts through their documented commands against disposable databases; fixture cost and PG tier wall time against the PR-1 baseline.

- Risks and decisions: widening the fixture API role can hide a refusal a test meant to prove; list each test moved to sets.

- [ ] 7.1 List every direct grant call in `tests/` and `scripts/` and decide kind or sets for each.

- [ ] 7.2 Move the fixtures, then the tests, running the affected files as each moves.

- [ ] 7.3 Move both development scripts and run them through their documented commands.

- [ ] 7.4 Remove the wrappers and the snapshot, and confirm nothing imports them.

- [ ] 7.5 Run every tier and the cost measurement, and record them.

## 8. Documentation and the register

- PR delivery: PR-4.

- Outcome: the documents describe one matrix and how to add a grant.

- Scope and approach:
  - `intake-server/ARCHITECTURE.md`: the access module, kinds and sets, and where provisioning runs.
  - `intake-server/TESTING.md`: fixtures provision by kind; how to ask for sets; the classification test's failure and how to add a row.
  - `intake-server/README.md:34`, `src/agents/ARCHITECTURE.md` and other references to the grant functions point to the matrix.
  - \#1181: closed once PR-4 merges, or updated to describe what is left.

- Prerequisites: task 7.

- Acceptance: proposal scope.

- TDD approach: documentation; check each claim against the code and run reference checks.

- Verification: `npx remark <changed .md files> --frail --no-stdout`; `grep -rn "grantProcessing\|grantFoundation\|grantMedia\|grantManual\|grantExecutor\|grantCapture\|grantResearch\|grantProjection\|grantAgentWriter" --include=*.md .` finds no stale reference.

- [ ] 8.1 Update the architecture, testing and README documents.

- [ ] 8.2 Remove stale references to the grant functions.

- [ ] 8.3 Run Markdown lint and the reference search.

## 9. Sync specs and archive

- PR delivery: Final.

- Outcome: the delta specs are synced into the main specs and the change is archived, with active links repaired. The change is fully archived only after this pull request has merged into `main` and the worktrees and local branches used by the change have been removed.

- Scope and approach: follow `docs/openspec.md`, "Final step: sync and archive", in its order. Check any box outside this task whose action has already been done, and never one whose action has not; finish it first or ask the user.

- Prerequisites: every other task's PR, and the Done bundle, merged.

- Acceptance: no unchecked box in `tasks.md`; no pending delta; each open item in `notes.md` has a `docs/KNOWN_ISSUES.md` entry.

- TDD approach: none; lifecycle work.

- Verification: `pnpm openspec:overlap --change bi-033-provision-grants-once` before syncing; `openspec validate --strict` on the synced specs; `npx remark <changed .md files> --frail --no-stdout`; `pnpm test:known-issues`. After this pull request has merged into `main`, the change's worktrees and local branches are removed, and only then is the change fully archived.

- [ ] 9.1 Reconcile `tasks.md` against the merged PRs.

- [ ] 9.2 Run the overlap check and resolve anything it reports.

- [ ] 9.3 Sync the delta specs and confirm none is left pending.

- [ ] 9.4 Record the final open items in `notes.md`, archive the change and repair active links to the archive.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

For each PR, record the reviewed commit, check results and merged state after they exist.

- [ ] Plan: independent review clean; OpenSpec strict validation and Markdown lint pass; merged.
- [ ] PR-1: independent exact-head review clean; negative control and baseline on the PR; CI green; merged.
- [ ] PR-2: independent exact-head review clean; tier results, script runs and the cost comparison on the PR; CI green; merged.
- [ ] PR-3: independent exact-head review clean; tier results, the Compose check and the retained-database rerun on the PR; CI green; merged.
- [ ] PR-4: independent exact-head review clean; tier results, script runs and the cost comparison on the PR; CI green; merged.
- [ ] Done: BI-033 set to Done and #1181 closed after PR-4 merges; merged.
- [ ] Final: task 9 complete; CI green; merged.

Before each publication, update `notes.md` with departures from this plan, attach evidence to the PR description rather than committing it, and re-check the docs and the PR body against the code.
