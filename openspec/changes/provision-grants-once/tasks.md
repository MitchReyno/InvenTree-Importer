# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Spec: [runtime-access-provisioning](specs/runtime-access-provisioning/spec.md), a new capability.
- Change name: `provision-grants-once`. Linked item: BI-033. Technical debt register item 4.
- Recommendation carried from the proposal: a TypeScript matrix held as data and one provisioning function in the intake server; no new dependency.
- Every task reads `CODE_GUIDELINES.md`, `intake-server/CODE_GUIDELINES.md`, `intake-server/TESTING.md` and `intake-server/ARCHITECTURE.md` first, as `AGENTS.md` requires. Delegated work names them in the brief.

## Completion and commit ordering

Check off an action only after it is done and verified, and stage that `tasks.md` update in the commit with the work. Review, publication, CI and merge actions stay unchecked until they happen. Do not commit in a worktree while a PG or process tier is running there.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Pin today's grants in a catalogue test | Test-only | Plan merged | Design: [verification](design.md#verification-strategy) rows 1-2 |
| 2. The matrix and the provisioning function | Refactor with new module | Task 1 merged | Spec: one matrix, convergent provisioning; design rows 3-8 |
| 3. Grant functions render the matrix | Behaviour-preserving refactor | Task 2 | Characterization test unchanged; design row 3 |
| 4. Development and Apply entry points converge | Behaviour change | Tasks 2-3 merged | Spec: convergent provisioning, Apply gate; design rows 10-11 |
| 5. Deployment provisions every named login | Behaviour change and docs | Task 4 | Spec: deployment provisioning, upgrade; design row 9 |
| 6. Fixtures and tests use kinds | Test-only | Tasks 4-5 merged | Design: fixtures, fixture cost; design rows 12-13 |
| 7. Documentation and the register | Docs | Task 6 | Proposal scope |

Tasks 2 and 3 ship together because the wrappers are what proves the matrix equals today's grants on every existing caller.

## PR delivery map

| Bundle | Outcome and included work | Task coverage | Why this boundary | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| Plan | This plan, BI-033 and the register's item 4 status | None | Planning is reviewed before implementation | None | `interactive-app`, `docs/provision-grants-once`, `docs(provision-grants-once): plan one grant matrix` | Independent plan review; Markdown lint; OpenSpec strict validation; overlap check |
| PR-1 | The characterization test and snapshot, and the fixture-cost baseline | 1 | Pins behaviour before anything moves; conflicts with no other plan | Plan merged | `interactive-app`, `test/provision-grants-once-characterize`, `test(provision-grants-once): pin today's grants in a catalogue test` | Independent exact-head review; the negative control recorded on the PR; PG tier; CI green |
| PR-2 | The matrix, `provisionAccess`, its tests, and every grant function rendering the matrix | 2, 3 | Equivalence is proven on every current caller in one review | PR-1 merged; absorbs any grants merged since | `interactive-app`, `refactor/provision-grants-once-matrix`, `refactor(provision-grants-once): grant from one matrix` | Characterization test unchanged; fast, PG, process and serial tiers; cost against the baseline; CI green |
| PR-3 | Development setup, the Apply upgrade and deployment `provision` converge on the matrix, with the manifest, the README upgrade steps and the spec | 4, 5 | The operator-visible change and its documentation ship together | PR-2 merged | `interactive-app`, `feat/provision-grants-once-entry-points`, `feat(provision-grants-once): provision every runtime login on each upgrade` | Fast, PG, process and serial tiers; manual rerun on a retained development database recorded; CI green |
| PR-4 | Fixtures and tests on kinds, the wrappers and the snapshot removed, and the documentation | 6, 7 | Test-only churn across about 40 files, separate from the behaviour change | PR-3 merged | `interactive-app`, `test/provision-grants-once-fixtures`, `test(provision-grants-once): provision fixtures by kind` | All tiers; cost against the baseline; CI green |
| Done | BI-033 Done, register item 4 Done, archive if authorized | Lifecycle follow-up | Status changes only after PR-4 merges | PR-4 merged | `interactive-app`, `docs/provision-grants-once-done`, `docs(provision-grants-once): mark one grant matrix done` | Markdown lint; links checked |

Coordination with BI-029 PR-B and BI-028 PR-B2 and PR-B4 is in the design's [coordination](design.md#coordination-with-plans-adding-grants) section. A plan that merges between PR-1 and PR-2 regenerates the snapshot; PR-2 absorbs its grants.

## 1. Pin today's grants in a catalogue test

- PR delivery: PR-1.
- Outcome: a PG test fails whenever any role kind's privileges change, or an object appears in `public`, so the refactor can't change behaviour unseen.
- Scope and approach:
  - `intake-server/tests/pg/access-characterization.test.ts` creates eight fresh logins in one migrated database and grants each today's composition from the design's [role kinds](design.md#role-kinds) table, calling the existing functions exactly as their production callers do.
  - It reads the catalogue with `aclexplode` (tables, views, sequences, columns, functions, schema `public`, the database), `pg_auth_members` and `pg_db_role_setting`, replaces login names with kind names, and compares the sorted result with `tests/fixtures/access/current-grants.tsv`.
  - The snapshot also lists every relation, sequence and function in `public` with its owner-only state, and `PUBLIC`'s privileges on the schema, database and `SECURITY DEFINER` functions.
  - On a mismatch the failure prints the added and missing lines. `INTAKE_ACCESS_SNAPSHOT=update` rewrites the snapshot for a developer; the diff is reviewed like code.
  - A timing script outside the test tree, kept out of the repository, measures each fixture composition's grant time on an idle server; its output goes on the PR.
- Prerequisites: the plan merged.
- Acceptance: design verification rows 1-2.
- TDD approach: characterization. Write the test against an empty snapshot and watch it fail listing every entry; generate the snapshot; check its counts against the plan (1,012 entries over eight kinds at `0066`, plus any grants merged since); then run the negative control.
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
- Outcome: one matrix holds every role's privileges as data, and `provisionAccess` applies, checks or (transitionally) only grants them in one transaction.
- Scope and approach:
  - New `intake-server/src/operations/access/`: one matrix file per area, `kinds.ts`, `provision.ts` (catalogue read, diff, SQL rendering, login and provisioner checks), and a test-support entry in `tests/support/` that accepts sets.
  - Rows follow the design's [matrix shape](design.md#matrix-shape): object rows with column lists for column-scoped tables, denials with reasons, owner-only objects, function rows with their `PUBLIC` state, write guards, the schema and database rows, the marker membership and role settings.
  - Translate the [current matrix](design.md#current-matrix) row by row, citing nothing in code comments beyond the reason a denial exists.
  - Modes `apply`, `check` and `grant-only`; schemas `current` and `present-objects`; one advisory transaction lock; refusals as the spec names them.
- Prerequisites: task 1 merged.
- Acceptance: spec requirements "One matrix defines every runtime login's privileges" and "Provisioning is explicit, transactional and convergent"; design verification rows 3-8.
- TDD approach:
  - RED first for each behaviour in the PG file `tests/pg/access-provisioning.test.ts`: the classification test with a scratch table and a scratch column; the convergence cases; the refusals; the partial-failure and concurrency cases.
  - Fast tests for SQL rendering in `tests/access-render.test.ts`.
  - The equivalence case provisions each kind through `provisionAccess` and compares with the PR-1 snapshot; it fails until every row is translated.
- Verification: the new files, then `pnpm test:intake`, `pnpm db:intake test`; `pnpm typecheck:intake`; `pnpm lint:readability`; `pnpm format:check`.
- Risks and decisions: the classification test must read the same catalogue a migration produces, so it runs against a cloned template, not hand-made tables, except for the scratch table it creates on purpose.

- [ ] 2.1 Confirm the snapshot on the current trunk, and list grants merged since PR-1 to translate.
- [ ] 2.2 RED: add the PG and fast tests listed above and confirm each fails for the stated reason.
  - [ ] 2.2.1 classification: a scratch table, a scratch sequence, a scratch `SECURITY DEFINER` function and a scratch column on a column-scoped table each fail by name;
  - [ ] 2.2.2 convergence: a stray table, column, sequence, function, schema and database grant, a marker membership and a role setting are reported by `check` and revoked by `apply`; a rerun reports nothing;
  - [ ] 2.2.3 refusals: missing, privileged and double-kind logins; a non-superuser provisioner lacking ownership, CREATEROLE or parameter SET; `current` on a database before `0065`; an unknown set;
  - [ ] 2.2.4 `present-objects` on a database before `0065` grants exactly the snapshot's entries for objects that exist there;
  - [ ] 2.2.5 a forced failure partway (an invalid row injected through the test entry) leaves earlier grants unchanged; two concurrent calls on one database both succeed;
  - [ ] 2.2.6 equivalence with the snapshot for all eight kinds.
- [ ] 2.3 GREEN: add the matrix, kinds and `provisionAccess`, and make every test pass.
- [ ] 2.4 Refactor within the module, and check that every matrix file stays readable as a table a reviewer can compare with migrations.

## 3. Grant functions render the matrix

- PR delivery: PR-2.
- Outcome: every existing caller gets its grants from the matrix with no change in privileges, so a new grant is a matrix row from this PR on.
- Scope and approach: each `grant*` function in `operations/`, `capture/`, `execution/`, `review/`, `media/`, `research/` and `processing/` becomes a thin wrapper that calls `provisionAccess` in `grant-only` mode, `present-objects` schema, with its sets. The ad hoc `UPDATE(revision) ON media_batch` and `CREATE ON DATABASE` statements in `dev/setup.ts`, `dev/readonly-setup.ts` and the fixtures call the `media-worker` and `scheduler` sets instead.
- Prerequisites: task 2.
- Acceptance: the PR-1 characterization test passes unchanged.
- TDD approach: behaviour-preserving refactor; the characterization test and the full tiers are the regression. No new RED step.
- Verification: `pnpm db:intake test`, `pnpm db:intake test:process` (including serial); `pnpm test:intake`; typecheck, lint and format checks; the fixture-cost measurement against the baseline.
- Risks and decisions: wrappers run a catalogue read per call where the old functions ran several `to_regclass` queries; the measurement must show no slowdown, and fixtures that call several wrappers may batch them if it does.

- [ ] 3.1 Replace each function's body with its sets, keeping signatures, and move the ad hoc statements onto sets.
- [ ] 3.2 Confirm the characterization test passes without a snapshot change.
- [ ] 3.3 Run the fast, PG, process and serial tiers, and record the results.
- [ ] 3.4 Measure fixture cost and PG tier wall time against the PR-1 baseline and record both.

## 4. Development and Apply entry points converge

- PR delivery: PR-3.
- Outcome: development setup and the Apply upgrade provision their logins by kind, in `apply` mode, with the claim-location bind unchanged.
- Scope and approach:
  - `dev/setup.ts` provisions the API, coordinator, media and writer logins and, for the fake target, the Apply runner and writer, in one call after `migrate`, replacing the grant calls at lines 175-185 and `grantRetainedRunner`. `bindRetainedRunner` stays after it.
  - `dev/readonly-setup.ts` and `dev/agent-writer.ts` provision by kind.
  - `operations/retained-apply.ts` replaces `refreshApplyGrants` with `provisionAccess` for its two logins, then binds as before.
  - Setup prints the per-login summary and the names of any revoked privileges.
- Prerequisites: tasks 2-3 merged.
- Acceptance: spec "Provisioning is explicit, transactional and convergent" and "Upgrading replaces per-migration grant refreshes" (Apply scenario); design rows 10-11.
- TDD approach:
  - RED: a PG test that grants a stray privilege to a development login and reruns setup's provisioning expects it revoked; it fails because today's functions only add.
  - RED: an Apply upgrade test on a database before `0065` asserts the writer still refuses `claim_location_unbound` after provisioning, and the upgrade refuses without the confirmation; it fails until the upgrade calls `provisionAccess`.
  - GREEN with the entry-point changes; `dev-retained-grants` and `dev-agent-writer` are updated to the new calls and keep their assertions.
- Verification: the PG and process tiers including `tests/process/serial/`; a manual rerun of development setup against a retained development database created with today's build, recorded on the PR.
- Risks and decisions: an existing retained development database may hold privileges older code granted. The first rerun revokes them and prints them; record what it removed on the PR.

- [ ] 4.1 Confirm the Apply gate's current refusals and the setup order at the trunk head.
- [ ] 4.2 RED: add the convergence and Apply-gate tests and confirm they fail for the stated reasons.
- [ ] 4.3 GREEN: change `dev/setup.ts`, `dev/readonly-setup.ts`, `dev/agent-writer.ts` and `operations/retained-apply.ts`, and remove `dev/retained-grants.ts`'s grant function.
- [ ] 4.4 Run the tiers and the manual retained-database rerun, and record what the first rerun revoked.

## 5. Deployment provisions every named login

- PR delivery: PR-3.
- Outcome: `provision` provisions `intake_api` and every login in the optional manifest on each start, and the README's upgrade procedure needs no per-migration grant step.
- Scope and approach:
  - `operations/deployment-provision.ts` reads `INTAKE_PROVISION_ROLES_FILE` when set, validates it (logins, known kinds, one kind per login), and calls `provisionAccess` once after `migrate` and the `intake_api` creation. It supports a `check` run that prints the differences and exits nonzero when there are any.
  - `tooling/deployment/host.compose.yaml` mounts the manifest read-only when the variable is set.
  - `tooling/deployment/README.md`: the provisioning section names the manifest and kinds; the notes for migrations `0038`, `0041`, `0042`, `0045` and `0049`, and the overlay prerequisites at line 96, replace "refresh the grants the way they were provisioned" with rerunning `provision`; a retained deployment's first upgrade runs `check` first; the Apply upgrade note keeps its confirmation step.
  - The spec delta lands in this PR.
- Prerequisites: task 4.
- Acceptance: spec "Deployment provisions every named runtime login" and "Upgrading replaces per-migration grant refreshes"; design row 9.
- TDD approach: RED with a PG test that runs the provisioning entry against a manifest naming four logins and expects each to match its kind, and one with an unknown kind expecting a refusal with no change; both fail before the manifest exists. GREEN with the entry change.
- Verification: the PG tier; `docker compose config` on `host.compose.yaml` with and without the manifest variable; Markdown lint on the README. No existing deployment smoke test runs `provision`, so a live `provision` run against a disposable Compose project is recorded on the PR if one is done, and its absence is stated otherwise.
- Risks and decisions: the entry point is a one-shot container. Keep it free of secrets in its output and refusal codes, as today (`deployment_provision_failed`).

- [ ] 5.1 Confirm how each overlay's runtime login is named and documented today.
- [ ] 5.2 RED: add the manifest tests and confirm they fail.
- [ ] 5.3 GREEN: change the entry point and the Compose file, and add the `check` run.
- [ ] 5.4 Update the README's provisioning and upgrade sections, and check every changed claim against the code.
- [ ] 5.5 Run the tiers and `npx remark tooling/deployment/README.md --frail --no-stdout`.

## 6. Fixtures and tests use kinds

- PR delivery: PR-4.
- Outcome: every fixture provisions its logins by kind in one call, tests that need a narrower role ask for sets, and the transitional wrappers, `grant-only` mode and the snapshot are gone.
- Scope and approach:
  - Fixtures: `tests/support/processing.ts`, `manual.ts`, `manual-process.ts`, `capture-process.ts`, `question-figures.ts`, `media-input-scopes.ts`, `dev-legacy.ts`, and `tests/qualification/media-load.ts`.
  - Tests that call `grant*` directly (listed in the design's [fixtures](design.md#test-fixtures-use-production-kinds) section and found with `grep -rn "grant[A-Z]" tests`): drop the hand-written `grantMedia`/`grantManual` patches the widened API kind now covers; move deliberate narrow roles onto sets.
  - Remove every `*/grants.ts` wrapper and `grant-only` mode; replace the snapshot comparison with the matrix-versus-catalogue test from task 2, keeping the classification test.
- Prerequisites: tasks 4-5 merged.
- Acceptance: design rows 12-13; the fixture-cost gate.
- TDD approach: test-only change. The full tiers are the regression; any test that fails because the API kind widened is either moved to sets, with the reason in the PR description, or shows a real gap to raise.
- Verification: `pnpm test:intake`, `pnpm db:intake test`, `pnpm db:intake test:process` with serial; fixture cost and PG tier wall time against the PR-1 baseline.
- Risks and decisions: widening the fixture API role can hide a refusal a test meant to prove; list each test moved to sets.

- [ ] 6.1 List every direct grant call in `tests/` and decide kind or sets for each.
- [ ] 6.2 Move the fixtures, then the tests, running the affected files as each moves.
- [ ] 6.3 Remove the wrappers, `grant-only` mode and the snapshot, and confirm nothing imports them.
- [ ] 6.4 Run every tier and the cost measurement, and record them.

## 7. Documentation and the register

- PR delivery: PR-4.
- Outcome: the documents describe one matrix and how to add a grant.
- Scope and approach:
  - `intake-server/ARCHITECTURE.md`: the access module, kinds and sets, and where provisioning runs.
  - `intake-server/TESTING.md`: fixtures provision by kind; how to ask for sets; the classification test's failure and how to add a row.
  - `src/agents/ARCHITECTURE.md` and other references to `grantAgentWriter` or `grantProcessing` point to the matrix.
  - `docs/tech-debt.md` item 4: Status updated to Done after merge, in the Done bundle.
- Prerequisites: task 6.
- Acceptance: proposal scope.
- TDD approach: documentation; check each claim against the code and run reference checks.
- Verification: `npx remark <changed .md files> --frail --no-stdout`; `grep -rn "grantProcessing\|grantFoundation\|grantMedia\|grantManual\|grantExecutor\|grantCapture\|grantResearch\|grantProjection\|grantAgentWriter" --include=*.md .` finds no stale reference.

- [ ] 7.1 Update the architecture and testing documents.
- [ ] 7.2 Remove stale references to the grant functions.
- [ ] 7.3 Run Markdown lint and the reference search.

## Delivery evidence and lifecycle follow-up

For each PR, record the reviewed commit, check results and merged state after they exist.

- [ ] Plan: independent review clean; OpenSpec strict validation and Markdown lint pass; merged.
- [ ] PR-1: independent exact-head review clean; negative control and baseline on the PR; CI green; merged.
- [ ] PR-2: independent exact-head review clean; tier results and cost comparison on the PR; CI green; merged.
- [ ] PR-3: independent exact-head review clean; tier results and the retained-database rerun on the PR; CI green; merged.
- [ ] PR-4: independent exact-head review clean; tier results and cost comparison on the PR; CI green; merged.
- [ ] Done: BI-033 set to Done and register item 4 updated after PR-4 merges; change synced and archived only when authorized.

Before each publication, update `notes.md` with departures from this plan, attach evidence to the PR description rather than committing it, and re-check the docs and the PR body against the code.
