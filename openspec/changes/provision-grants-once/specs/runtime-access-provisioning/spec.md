# Capability delta

## Purpose

Give every intake runtime database login exactly the privileges its role needs, from one role-to-privilege matrix, through one explicit provisioning step that development setup, deployment and the upgrade procedure all use and that is safe to rerun after every migration.

## ADDED Requirements

### Requirement: One matrix defines every runtime login's privileges

Every runtime database login SHALL be provisioned as one role kind from one role-to-privilege matrix that classifies every object in the intake schema. After provisioning, a login MUST hold exactly its kind's privileges, memberships and role settings in that schema and database. An object or column the matrix does not classify MUST fail the access check.

#### Scenario: A login matches its kind

- **GIVEN** a database migrated to the current build and a new login provisioned as `agent-runner`
- **WHEN** the access check compares the catalogue with the matrix
- **THEN** the login holds exactly the `agent-runner` privileges, including column-scoped INSERT on `agent_session_inbox` without `actor_id`, and nothing else in the managed scope

#### Scenario: A migration adds an unclassified table

- **GIVEN** a migration that creates a table with no matrix row
- **WHEN** the access check runs
- **THEN** it fails naming that table, before any role is granted access to it

#### Scenario: A migration adds a column to a column-scoped table

- **GIVEN** a table that some kind is granted by column, and a migration that adds a column the matrix does not list
- **WHEN** the access check runs
- **THEN** it fails naming the column, and once the row lists it, kinds granted by column hold no privilege on it unless the row grants one

### Requirement: Provisioning is explicit, transactional and convergent

Provisioning SHALL run only through an explicit provisioning step, as the role that runs migrations, never from web startup or a worker. Each run MUST be one transaction: it grants missing privileges, revokes privileges in the managed scope that the matrix does not allow, and sets the matrix's role settings, or changes nothing. A rerun with the same matrix MUST change nothing. A check mode SHALL report what a run would grant and revoke without changing anything.

#### Scenario: Rerun after a migration

- **GIVEN** a retained database whose logins were provisioned by the previous build, and a new build whose migration adds a table the coordinator writes
- **WHEN** the operator stops the old build's processes and reruns provisioning
- **THEN** the coordinator login can write the new table, no other login gains access to it, and a second rerun reports no changes

#### Scenario: A privilege outside the matrix

- **GIVEN** a login holding a privilege its kind does not allow, granted by hand
- **WHEN** provisioning runs in check mode, then in apply mode
- **THEN** the check reports the privilege and changes nothing, and the apply run revokes it and reports the revocation

#### Scenario: A refused login

- **GIVEN** a requested login that is missing, is a superuser or can create roles or databases, or is named under two kinds
- **WHEN** provisioning runs
- **THEN** it refuses with `access_login_missing`, `access_login_privileged` or `access_login_kind_conflict` and no login's privileges change

#### Scenario: A schema from another build

- **GIVEN** a database whose applied migrations differ from the provisioning build's
- **WHEN** provisioning runs
- **THEN** it refuses with `access_schema_not_current` and changes nothing

#### Scenario: A provisioner without enough rights

- **GIVEN** a provisioning connection that does not own the schema's objects, cannot create roles, or cannot set the matrix's superuser parameters
- **WHEN** provisioning runs
- **THEN** it refuses with `access_provisioner_insufficient` before changing anything

### Requirement: Deployment provisions every named runtime login

The deployment's `provision` step SHALL migrate, ensure the `intake_api` login, and provision `intake_api` and every login named with its kind in the optional provisioning manifest. The manifest MUST hold login names and kinds only, no credentials. Without a manifest, `provision` SHALL provision `intake_api` alone. An unknown kind in the manifest MUST refuse provisioning before any change.

#### Scenario: Personal installation with the overlays

- **GIVEN** a manifest naming the coordinator, Examine writer, media worker and scheduler logins the operator created
- **WHEN** `provision` runs
- **THEN** each named login holds exactly its kind's privileges, and `provision` reports each login's granted and revoked counts

#### Scenario: Manifest with an unknown kind

- **GIVEN** a manifest naming a login as kind `superuser`
- **WHEN** `provision` runs
- **THEN** it refuses naming the entry, and no privileges change

### Requirement: Upgrading replaces per-migration grant refreshes

Upgrading a retained deployment to a build with a migration SHALL need no grant step beyond rerunning `provision` after the old build's processes have stopped and before the new build's processes start. The Apply upgrade step SHALL provision its runner and writer logins through the same matrix, and MUST still require the operator's confirmation that the earlier writer has exited before it binds the claim location.

#### Scenario: Upgrade with a migration that adds media tables

- **GIVEN** a deployment whose manifest names the media worker, and a new build whose migration adds a table the media worker reads
- **WHEN** the operator drains and stops the old build and starts the new build's `provision`, then its media worker
- **THEN** the media worker reads the new table with no other grant step

#### Scenario: Apply logins provisioned before the bind

- **GIVEN** a deployment retained from before migration `0065` whose manifest names the Apply runner and writer logins
- **WHEN** `provision` grants them and the Apply writer starts before the Apply upgrade step has run
- **THEN** the writer refuses with `claim_location_unbound`, and the Apply upgrade step without `INTAKE_EARLIER_WRITER_EXITED=1` refuses with `earlier_writer_exit_unconfirmed`
