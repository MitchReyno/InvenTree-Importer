# Capability delta

## Purpose

Give every intake runtime database login exactly the privileges its role needs, from one role-to-privilege matrix, through one explicit provisioning step that development setup, deployment and the upgrade procedure all use and that is safe to rerun after every migration.

## ADDED Requirements

### Requirement: One matrix defines every runtime login's privileges

Every runtime database login SHALL be provisioned as one kind from one matrix that classifies every intake-schema object. It MUST have exactly its kind's privileges, memberships and role settings there, and effective access equal to the matrix plus `PUBLIC`'s recorded privileges. Writer logins MUST be dedicated as the writer requirement states. An unclassified object or column MUST fail the access check.

#### Scenario: A login matches its kind

- **GIVEN** a database migrated to the current build and a new login provisioned as `agent-runner`
- **WHEN** the access check compares the catalogue and the login's effective privileges with the matrix, and the login inserts an inbox row naming an actor
- **THEN** the login holds exactly the `agent-runner` privileges, and the insert is refused with SQLSTATE `42501`

#### Scenario: The Examine writer's marker

- **GIVEN** logins provisioned as `agent-writer` and as every other kind
- **WHEN** each calls `is_agent_writer()`
- **THEN** it returns true for the writer only

#### Scenario: A migration adds an unclassified table

- **GIVEN** a migration that creates a table with no matrix row
- **WHEN** the access check runs
- **THEN** it fails naming that table, before any role is granted access to it

#### Scenario: A migration adds a column to a column-scoped table

- **GIVEN** a table that some kind is granted by column, and a migration that adds a column the matrix does not list
- **WHEN** the access check runs
- **THEN** it fails naming the column, and once the row lists it, kinds granted by column hold no privilege on it unless the row grants one

### Requirement: Provisioning adds by default and refuses unsupported access paths

Provisioning SHALL run only in an explicit step as the role that runs migrations, after any migration in progress. Each run MUST be one transaction that grants what is missing and sets role settings, or changes nothing; it MUST NOT revoke, and a rerun MUST change nothing. It MUST refuse, before any change, a login whose attributes, ownership or memberships could exceed the matrix.

#### Scenario: Rerun after a migration

- **GIVEN** a retained database whose logins were provisioned by the previous build, and a new build whose migration adds a table the coordinator writes
- **WHEN** the operator stops the old build's processes and reruns provisioning
- **THEN** the coordinator login can write the new table, no other login gains access to it, and a second rerun reports no changes

#### Scenario: Provisioning during a migration

- **GIVEN** a migration in progress on the database, running longer than the connection's ordinary statement timeout
- **WHEN** provisioning starts
- **THEN** it waits for the migration to finish, within its lock wait budget, reads the committed ledger, and runs its later statements under the ordinary timeout

#### Scenario: A refused login

- **GIVEN** a requested login that is missing, is a superuser or can create roles or databases, owns an object in the schema, is a member of a role other than the agent-writer marker, holds the marker but is requested as another kind, has privileges in another database but is requested as the writer, or is named under two kinds
- **WHEN** provisioning runs
- **THEN** it refuses with `access_login_missing`, `access_login_privileged`, `access_login_owns_objects`, `access_login_membership_unsupported`, `access_login_marked_non_writer`, `access_writer_login_shared` or `access_login_kind_conflict`, and no login's privileges change

#### Scenario: A schema from another build

- **GIVEN** a database whose applied migrations differ from the provisioning build's
- **WHEN** provisioning runs
- **THEN** it refuses with `access_schema_not_current` and changes nothing

#### Scenario: A provisioner without enough rights

- **GIVEN** a request that needs the agent-writer marker or a superuser parameter setting, and a provisioning connection that cannot create roles or set that parameter
- **WHEN** provisioning runs
- **THEN** it refuses with `access_provisioner_insufficient` before changing anything

### Requirement: The access check reads only

A check SHALL report, without changing anything, every privilege, grant option, membership and setting in the managed scope that the matrix does not allow, each with a stable code and object name. Nothing in this capability SHALL revoke them.

#### Scenario: A hand-granted privilege on a non-API login

- **GIVEN** a coordinator login holding a privilege its kind does not allow, granted by hand
- **WHEN** provisioning runs, then a check, then provisioning again
- **THEN** the privilege is still held, and the check reports it by code and object name

### Requirement: Writer logins are dedicated across the cluster

A login holding the agent-writer marker MUST NOT be provisioned as another kind in any database. Every path that grants the marker, by kind or by set, MUST refuse a login with privileges or owned objects in another database, directly or through a role it is a member of. Every granting request MUST refuse before any change while another database's request for the same login is in progress.

#### Scenario: A writer requested as another kind

- **GIVEN** a login provisioned as `agent-writer` in one database
- **WHEN** provisioning requests it as `agent-runner` in a second database
- **THEN** it refuses with `access_login_marked_non_writer`, neither database changes, and the login still writes as the writer in the first

#### Scenario: Another kind requested as a writer

- **GIVEN** a login provisioned as `api` in one database
- **WHEN** provisioning requests it as `agent-writer` in a second database
- **THEN** it refuses with `access_writer_login_shared`, the login gains no marker membership, and neither database changes

#### Scenario: The set path grants the marker

- **GIVEN** a login provisioned as `api` in one database
- **WHEN** the transitional writer set wrapper grants it the writer sets in a second database
- **THEN** it refuses with `access_writer_login_shared`, and neither database changes

#### Scenario: Concurrent requests in two databases

- **GIVEN** a request provisioning a login as `agent-writer` in one database, still in progress
- **WHEN** a request for the same login as `api`, by kind or through a set wrapper, runs in a second database
- **THEN** it refuses with `access_login_provisioning_concurrent`, the second database's grants and the login's marker membership are unchanged, and once the first commits a rerun refuses with `access_login_marked_non_writer`

### Requirement: Deployment provisions every named runtime login

The deployment's `provision` step SHALL validate its manifest of login names and kinds before any effect, then migrate and provision `intake_api` and every manifest login in one transaction, so a refused login leaves the ledger, the password and every privilege unchanged. A deployment check SHALL change nothing. `provision` MUST refuse when a login an enabled overlay declares for a service is neither in the manifest nor named as hand-managed with that kind.

#### Scenario: Personal installation with the overlays

- **GIVEN** a manifest naming the coordinator, Examine writer, media worker and scheduler logins the operator created, with the runner and media overlays enabled
- **WHEN** `provision` runs
- **THEN** each named login holds its kind's privileges and role settings, `provision` reports each login's granted and extra counts, and the overlay services start

#### Scenario: A hand-managed coordinator's settings

- **GIVEN** a coordinator login named as hand-managed under `agent-runner`
- **WHEN** the operator runs `provision settings` for it as `agent-runner`
- **THEN** a fresh connection by that login reads both parameter-logging limits as `0`, and its privileges are unchanged

#### Scenario: A stale manifest

- **GIVEN** the media overlay declaring login `intake_media_b`, and a manifest naming `intake_media_a` as `media-worker`
- **WHEN** `provision` runs
- **THEN** it refuses with `access_service_login_unprovisioned` before migrating, and the media services do not start

#### Scenario: An Apply-only rollout

- **GIVEN** only the Apply overlay enabled, declaring runner, writer and scheduler logins, with the scheduler login missing from the manifest
- **WHEN** `provision` runs
- **THEN** it refuses naming the scheduler login, and the Apply services do not start

#### Scenario: A service using an undeclared login

- **GIVEN** a service whose database URL names a different login than its overlay declared
- **WHEN** the service starts
- **THEN** it refuses with `database_connection_undeclared` before connecting

#### Scenario: A URL without a port

- **GIVEN** a service whose database URL omits its port while `PGPORT` names a different port
- **WHEN** the service starts
- **THEN** it refuses with `database_connection_undeclared` before connecting

#### Scenario: A URL with query parameters

- **GIVEN** a service whose database URL matches the declared endpoint and login but carries a query parameter
- **WHEN** the service starts
- **THEN** it refuses with `database_connection_undeclared` before connecting

#### Scenario: Two scheduler logins

- **GIVEN** the runner and Apply overlays declaring different scheduler logins
- **WHEN** `provision` or the post-restore step runs
- **THEN** it refuses with `access_scheduler_login_conflict` before any effect

#### Scenario: A replaced scheduler login

- **GIVEN** a retained database whose `dbos` schema scheduler login A owns, and a manifest and overlays naming scheduler login B only
- **WHEN** `provision` runs
- **THEN** it refuses with `access_scheduler_login_conflict` before any effect

#### Scenario: A check before replacing the scheduler login

- **GIVEN** a retained database whose `dbos` schema scheduler login A owns, replacement login B prepared, and a manifest and overlays naming B only
- **WHEN** the operator runs `provision check`
- **THEN** it reports `access_scheduler_login_conflict` and exits nonzero, as `provision` would refuse

#### Scenario: A declared login on another database

- **GIVEN** a service whose database URL names the declared login but a database other than the provisioned endpoint
- **WHEN** the service starts
- **THEN** it refuses with `database_connection_undeclared` before connecting

#### Scenario: A manifest login not yet created

- **GIVEN** a pending migration and a manifest naming a replacement coordinator login the operator has not created
- **WHEN** `provision` runs
- **THEN** it refuses with `access_login_missing`, and the migration ledger, the `intake_api` password and every privilege are unchanged

#### Scenario: A manifest role that cannot log in

- **GIVEN** a pending migration and a manifest naming a role created without LOGIN
- **WHEN** `provision` runs
- **THEN** it refuses with `access_login_cannot_login`, and the migration ledger, the `intake_api` password and every privilege are unchanged

#### Scenario: An invalid manifest or a check

- **GIVEN** a manifest naming a login as kind `superuser`, or a valid manifest run as a check
- **WHEN** `provision` runs
- **THEN** the migration ledger, the `intake_api` password and every privilege are unchanged afterwards

### Requirement: Deployment logins have one kind across every source

Before any migration or password change, `provision` MUST refuse a login named under two kinds across `intake_api`, the manifest, the hand-managed entries and the enabled overlays' declarations. A hand-managed login, named with its kind, gets no `provision` grant. It MUST be refused if it holds the marker but is declared as another kind, or is declared `agent-writer` with access in another database, directly or through a role it reaches, predefined roles included; no other login check applies.

#### Scenario: A retained writer redeclared as a hand-managed coordinator

- **GIVEN** a login holding the agent-writer marker, declared by the runner overlay only as the coordinator's runner and named hand-managed as `agent-runner`
- **WHEN** `provision` runs
- **THEN** it refuses with `access_login_marked_non_writer`, and the migration ledger, the `intake_api` password and every privilege are unchanged, and `provision check` run first reports the same code and changes nothing

#### Scenario: A hand-managed writer reaching another database through a group

- **GIVEN** a hand-managed `agent-writer` login that inherits a group role holding a privilege in a second database
- **WHEN** `provision` runs
- **THEN** it refuses with `access_writer_login_shared`, and the migration ledger, the `intake_api` password and every privilege are unchanged

#### Scenario: A hand-managed writer reaching a predefined data role

- **GIVEN** a hand-managed `agent-writer` login that inherits a group with no grant in a second database but membership in `pg_read_all_data`
- **WHEN** `provision` runs
- **THEN** it refuses with `access_writer_login_shared`, and the migration ledger, the `intake_api` password and every privilege are unchanged

#### Scenario: A coordinator sharing its writer's login

- **GIVEN** the runner overlay declaring one login as both the coordinator's runner and its Examine writer, named under both kinds in the manifest or in the hand-managed entries
- **WHEN** `provision` runs
- **THEN** it refuses with `access_login_kind_conflict`, and the migration ledger, the `intake_api` password and every privilege are unchanged

### Requirement: Upgrading replaces per-migration grant refreshes

Upgrading a retained deployment to a build with a migration SHALL need no grant step for manifest kinds beyond rerunning `provision` after the old build's processes stop and before the new build's start. The Apply upgrade step SHALL provision its runner and writer logins from the matrix in one call, managed or hand-managed as declared, and MUST still require the operator's confirmation that the earlier writer has exited before it binds the claim location.

#### Scenario: Upgrade with a migration that adds media tables

- **GIVEN** a deployment whose manifest names the media worker, and a new build whose migration adds a table the media worker reads
- **WHEN** the operator drains and stops the old build and starts the new build's `provision`, then its media worker
- **THEN** the media worker reads the new table with no other grant step

#### Scenario: Apply logins provisioned before the bind

- **GIVEN** a deployment retained from before migration `0065` whose manifest names the Apply runner and writer logins
- **WHEN** `provision` grants them and the Apply writer starts before the Apply upgrade step has run
- **THEN** the writer refuses with `claim_location_unbound`, and the Apply upgrade step without `INTAKE_EARLIER_WRITER_EXITED=1` refuses with `earlier_writer_exit_unconfirmed`

#### Scenario: Apply logins provisioned together

- **GIVEN** Apply runner and writer logins holding none of their grants, the writer login holding the agent-writer marker
- **WHEN** the Apply upgrade step runs
- **THEN** it refuses with `access_login_marked_non_writer`, and neither login gains a privilege

#### Scenario: A hand-managed Apply runner in a group

- **GIVEN** an Apply runner login that inherits a group role
- **WHEN** the Apply upgrade step runs with the login named hand-managed as `manual-runner`, and again with it in the manifest
- **THEN** the first refreshes its grants and binds after confirmation, and the second refuses with `access_login_membership_unsupported` with neither login changed

### Requirement: A restored database regains migration-owned function privileges and scheduler state

After an archive is restored, a trusted step SHALL, once it has verified the restore as the next requirement states, set every function's `PUBLIC` EXECUTE state to the matrix's and give the one scheduler login the deployment declares for that database ownership of the restored `dbos` objects, before runtime logins are provisioned, without changing apply activation, claims or witnesses. Until it has run, the access check MUST report the function privileges as drifted.

#### Scenario: Archive round trip

- **GIVEN** an archive of a provisioned database restored into a fresh `intake_restore_*` database
- **WHEN** the trusted step runs and restricted logins of every kind are provisioned
- **THEN** the catalogue equals the matrix including `PUBLIC` function state, the coordinator and the Apply runner, both connecting as that restricted scheduler login, read and update the same retained workflow state, and starting apply still fails with `apply_disabled`

#### Scenario: The source writer login reused after a restore

- **GIVEN** a source database kept on the cluster with its Examine writer's grants, and a restored database after the trusted step
- **WHEN** `provision` runs with declarations still naming the source writer login, and again after a fresh writer login replaces it in the manifest, overlay and writer URL
- **THEN** the first refuses with `access_writer_login_shared` and changes nothing, and the second provisions the fresh login as the writer, which completes an Examine write

#### Scenario: A hand-managed writer after a restore

- **GIVEN** a fresh writer login named hand-managed as `agent-writer`, with the writer grants and marker installed on the restored database by the operator
- **WHEN** `provision` runs and the coordinator starts with the new writer URL
- **THEN** `provision` grants the login nothing, and the writer completes an Examine write

#### Scenario: A supplied scheduler other than the declared one

- **GIVEN** a verified restore destination, scheduler logins A and B both existing, and declarations naming A
- **WHEN** the trusted step runs with `--scheduler B`
- **THEN** it refuses with `access_scheduler_login_conflict` before any change, and the `dbos` owners are unchanged

### Requirement: The post-restore step verifies that the restore completed

Before any change, the post-restore step SHALL verify an `intake_restore_*` destination with the gate disabled, an archive bound to that gate and to the destination's store identity, and restore's receipt naming this archive, its blob root and the identifier the destination holds. It MUST refuse any other database, and one already provisioned, unchanged. It SHALL recheck the gate before its changes and before commit, rolling back if it sees it enabled or rebound.

#### Scenario: Pointed at the live source

- **GIVEN** a current, unrestored source database
- **WHEN** the trusted step runs against it
- **THEN** it refuses before any change, and that database's function privileges and owners are unchanged

#### Scenario: A database that was never restored

- **GIVEN** an `intake_restore_*` database migrated to the current build without a restore, and a valid archive bound to the disabled gate
- **WHEN** the trusted step runs against it with that archive
- **THEN** it refuses with `restore_identity_mismatch` before any change, and that database's function privileges and owners are unchanged

#### Scenario: Another archive of the same store

- **GIVEN** two archives of one store with the same blobs but different database rows, and a database restored from the first
- **WHEN** the trusted step runs against it with the second archive
- **THEN** it refuses with `access_restore_unverified` before any change, and that database's function privileges and owners are unchanged

#### Scenario: Another database with this restore's evidence

- **GIVEN** one archive restored into two databases, and the step pointed at the second with the first restore's archive and blob root
- **WHEN** the trusted step runs
- **THEN** it refuses with `access_restore_unverified` before any change, and the second database's function privileges and owners are unchanged

#### Scenario: A restore already put into service

- **GIVEN** a restored database that `post-restore` repaired and `provision` then provisioned, later disabled again under the same gate binding
- **WHEN** the trusted step runs with the original restore evidence
- **THEN** it refuses with `access_restore_finalized` before any change, and the `dbos` owners and function privileges are unchanged

#### Scenario: The gate changes during inspection

- **GIVEN** a verified restore destination whose gate is enabled, or rebound while still disabled, after the step's first database change or before its final check
- **WHEN** the step rechecks the gate
- **THEN** it refuses with `externally_disabled_apply_required` for an enabled gate or `external_activation_changed` for a rebound one, rolls back, and that database's function privileges and owners are unchanged
