# Implementation notes

Not started: the plan is under review in #340.

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-07T19:40+11:00, review scope and bar:** agreed before the next plan review round, after nine rounds.
  - **Scope.** The plan must handle:
    - provisioning every runtime kind from the matrix, in `grant` and `check` modes, by kind or by sets;
    - additive reruns, including after a migration, and a migration in progress;
    - refusing logins whose attributes, ownership or memberships exceed the matrix, and keeping writer logins dedicated across databases, by every granting path;
    - deployment `provision` with the manifest, overlay declarations and hand-managed logins, including stale manifests and a replaced scheduler login;
    - the Apply upgrade keeping its confirmation gate;
    - `post-restore` on a completed, quarantined restore, refusing the live source, a database that was never restored, another archive of the same store and another database given this restore's evidence.
  - **Non-goals.** Changing any role's privileges; automated revocation; creating or rotating logins other than `intake_api`; shared group roles; holding the gate or serializing activation during `post-restore`; checking hand-managed logins beyond writer identity; changing how backup works.
  - **Blocking bar.** A plan defect that, implemented as written, gives a defect a real operator or caller reaches in normal use on the deployed path, or makes a required test unable to pass or unable to tell the right implementation from a plausible wrong one. The deployed path is deployment `provision`, `provision check`, `provision settings`, `apply-upgrade` and `post-restore` on a real installation. Development setup, the two development scripts and test fixtures get a lower bar: only a defect that breaks them or a test built on them blocks.
  - **Operator preconditions, out of the bar.** Two operators provisioning one login in two databases at once, and an operator changing the Apply gate while `post-restore` runs. The plan states both: the login claim refuses the first, and `post-restore` requires exclusive maintenance for the second.
  - **Rules the plan states once,** for the classes of finding the nine rounds kept hitting:
    1. Validate before the effect, on the connection and in the transaction that makes it, against state that statement can see (rounds 6 to 9: restore evidence, the gate recheck, the claim's fresh snapshot).
    2. A cluster-wide fact is checked across the cluster and through every role the login can reach, not only its direct entries in this database (rounds 5 to 9: the marker, `pg_shdepend`, group roles, predefined roles).
    3. Every entry point applies the same rule: kind and sets, the transitional wrappers, manifest and hand-managed logins, `provision` and `post-restore` (rounds 5 to 7).
    4. Evidence is bound to the exact instance it vouches for, never to a shared or repeatable identity such as a store ID or a database name and OID (rounds 6 to 8).
    5. A check's guarantee is stated as what it observes, and anything it cannot observe is an explicit operator precondition (rounds 8 and 9).
  - **Register overlap.** No `docs/KNOWN_ISSUES.md` entry covers grants, provisioning or restore. The plan delivers [technical debt](../../../docs/tech-debt.md) item 4, and automated revocation stays in its [other findings](../../../docs/tech-debt.md#other-findings).
- **2026-12-07T19:51+11:00, scoped review round 1 (at `036ed0e3`):** four blocking findings and one out-of-scope Low, all verified against the code and fixed.
  - **1 (rule 1).** `migrate()` commits on its own and the `intake_api` password is set separately (`operations/migrate.ts:7-34`, `deployment-provision.ts:18-29`), so a manifest login refused by `provisionAccess` left a migrated ledger and a rotated password. Fixed: after the declaration checks, `provision` checks the logins, migrates, sets the password and grants in one `READ COMMITTED` transaction on one client; `migrate()` gains a client parameter. New regression: a pending migration and a missing manifest login leave the ledger, password hash and ACLs unchanged.
  - **2 (rule 3).** `apply-upgrade` would have run ordinary `provisionAccess` on Apply logins `provision` accepts as hand-managed; today its refresh checks nothing (`retained-apply.ts:11-17`, `review/grants.ts:6-12`, `review/runner-config.ts:46-58`). Fixed: `provisionAccess` entries can be hand-managed (writer-identity checks and the claim only); one declaration reader resolves each login's mode for every deployment entry point; `apply-upgrade` grants both logins in one call by mode. Regression through the upgrade entry with a grouped runner login, managed and hand-managed.
  - **3 (rule 1).** Restore checks only that the scheduler URL names the same endpoint (`archive.ts:32-40`) and `pg_restore --no-owner` leaves `dbos` to the restoring role (`pg-tools.ts:90-99`), so nothing named the scheduler `--scheduler` was compared with. Fixed: `post-restore` reads the deployment declarations, requires `INTAKE_PROVISION_DATABASE` to name the restore destination, and requires `--scheduler` to equal the one declared scheduler login, which must exist and pass its checks, before any change. Regression: declared A, supplied B, both existing.
  - **4.** The Apply RED test passed today: the gate refusals already hold (`tests/pg/effects-cutover.test.ts:1526-1543`). Fixed: those assertions become preservation regressions, and the RED test starts from Apply logins without their grants and forces a writer refusal, which today's two separately committed `grantManual` calls cannot pass.
  - **Low.** Added task 9 and the Final delivery row for sync and archive, per `docs/openspec.md`; the Done bundle no longer archives.
  - **Rejected:** none.
  - **Sweep, rule 1** (every effect, what is validated before it, on which connection and transaction):
    - `provision`: migration DDL and ledger rows, `intake_api` creation and password, grants and role settings. Before: declaration checks (environment and manifest only); then, in the one transaction after the migration lock, the manifest login checks, the hand-managed checks and the `dbos` owner check; `provisionAccess` repeats the login checks under its claim. Was finding 1; fixed.
    - `provision check`: no effect.
    - `provision settings`: one role-settings change. The hand-managed checks were not stated to run with it; fixed to run them in the same transaction.
    - `apply-upgrade`: grants, then the bind. The grants were two separate commits; now one call. They stay ungated by the confirmation, as today, because grants do not open the gate; the bind keeps its own checks in its own transaction (`execution/cutover-bind.ts:66`).
    - `post-restore`: `PUBLIC` EXECUTE and `dbos` ownership, in one transaction after the evidence checks and the gate recheck. Gaps: the scheduler source (finding 3, fixed) and the ledger read, now stated after the migration lock in that transaction.
    - `operations restore`: the owner check before the blob root and `pg_restore`; the comment and receipt after the final gate check. No gap.
    - Development setup and `scripts/dev-services.cjs` still migrate and grant separately. Lower bar, and no no-change guarantee is claimed for them; left as is.
  - **Sweep, rule 3** (every entry point, and whether it applies the same management-mode rule):
    - `provision`, `check`, `settings`, `apply-upgrade`, `post-restore`: now all resolve mode through one declaration reader. `apply-upgrade` and `post-restore` were outside it (findings 2 and 3); `settings` and `check` already used the declarations.
    - The transitional wrappers ran the full login checks, so in the PR-2 window `apply-upgrade`, which calls `grantManual`, would already have refused grouped hand-managed Apply logins. Same class as finding 2; fixed by having the wrappers send hand-managed entries, as today's functions check nothing. The writer-identity checks and the claim still apply to them.
    - A login named in both the manifest and the hand-managed entries had no defined mode; it now refuses `access_login_kind_conflict`.
    - Development entry points, fixtures and the two scripts have no hand-managed logins; unchanged.
  - **Pre-review impact check:**
    - Readers of the one deployment transaction: `provisionAccess` joined to it needs `READ COMMITTED` (it is), retakes the migration lock the transaction holds, and reads the ledger after `migrate` in the same transaction, so `access_schema_not_current` sees the new rows. The claim still follows the migration lock. `migration_drift` still refuses before any write, since only read-only checks precede it.
    - Wrappers losing the attribute, ownership and membership checks: the PR-2 refusal tests use kinds; the four cross-database pairs through `grantAgentWriter` rely only on the marker, cross-database and claim checks, which wrappers keep. Searched `grep -n -i 'wrapper' design.md`: lines 246, 265, 267, 407, 426, 486, 491; each is consistent with hand-managed entries.
    - `post-restore` now depends on `INTAKE_PROVISION_DATABASE`; task 6's README bullet says to set it to the restore destination. The "Two scheduler logins" scenario already covered `post-restore`.
    - Searched `grep -n -i 'no grant\|grants nothing\|then migrates\|one scheduler login'` across the change for statements the fixes contradict; updated task 5's outcome and the spec's "gets no grant" to say `provision` grants hand-managed logins nothing.
- **2026-12-07T20:00+11:00, scoped review round 2 (at `1775b329`):** three blocking findings, one out-of-scope High and one Low, all verified against the code. Findings 1 to 3 are further cases of rules 1, 3 and 2.
  - **1 (rule 1).** `database()` pools cancel statements after five seconds (`db/database.ts:25-34`), so the migration lock wait could time out while a migration is still running. Fixed: one helper takes the lock under a 15-minute `SET LOCAL statement_timeout` budget for that statement only, then restores the timeout it read; past the budget it refuses `access_migration_lock_timeout`. `migrate()`, `provisionAccess`, the deployment transaction and `post-restore` use it. The lock test now holds the lock past five seconds and checks the restored timeout.
  - **2 (rule 3).** `provision check` did not run the retained `dbos` owner check that `provision` runs. Fixed: one helper shared by both; `check` reports `access_scheduler_login_conflict` and exits nonzero, and on a restored database it reports `access_scheduler_state_unowned` beside the function drift. The A-to-B regression now runs both commands; new spec scenario.
  - **3 (rule 2).** Restore leaves the source database and its writer's grants on the same cluster (`archive.ts:238-275`, `processing/grants.ts:125-172`), so reusing the source writer login after a restore is refused by `access_writer_login_shared`, correctly, with no handoff in the runbook. Fixed: the design and task 6's README bullet tell the operator to create a fresh writer login and change the manifest or hand-managed entry, `INTAKE_AGENT_WRITER_LOGIN` and the writer URL together; the round trip keeps the source and proves reuse refuses and the handoff works; new spec scenario. The writer check is unchanged.
  - **Low.** `docs/PLANNED_FUNCTIONALITY.md` BI-033 now says the added privileges reach operator-created logins enrolled in the manifest, not hand-managed ones.
  - **Out of scope, High.** The packaged database `intake` is refused by the operations naming rule, so the default deployment cannot be backed up. Registered as KI-036 (first allocated as KI-044).
  - **Rejected:** none.
  - **Pre-review impact check:**
    - Lock helper: readers of `statement_timeout` after the lock are every later statement in the transaction, which get the restored value; `SET LOCAL` ends with the transaction, so a pool connection is returned unchanged. `capture-setup.cjs` takes the lock itself on its own pool and is a development script; it keeps its own statement and is left as is. Searched `grep -n -i 'migration lock\|migrate()' design.md tasks.md`: the Locks bullet, the deployment transaction, `post-restore`, task 2's scope, 2.2.7, task 3.2 and the verification row; each now names the helper or is the development script.
    - Shared owner check: `check` now exits nonzero on a restored database before `post-restore`, which it already did for function drift, so no runbook step changes.
    - Writer handoff: the new login gets the marker from `provision` as a manifest `agent-writer`, or must be hand-managed under that kind; the source writer keeps its marker, which is harmless while no declaration names it.
- **2026-12-07T20:30+11:00, register rule:** the register now holds only defects in merged code, one file per entry, and trunk took KI-032 to KI-034, so this branch's entries were re-sorted after merging `interactive-app`:
  - KI-038 (`post-restore` does not hold the gate): a limit of this plan, fixed in the plan. Every change the step makes narrows access (functions start with `PUBLIC` EXECUTE and the matrix only revokes; `dbos` moves to the declared scheduler), and no runtime login holds a privilege of its own on the restored database until `provision` runs after it, so a gate change missed after the final recheck cannot make the commit unsafe. The rechecks stay, to tie the step to a quarantined restore; the exclusive-maintenance precondition and the non-goal above are dropped.
  - KI-040 (fixed list of predefined roles): a limit of this plan, fixed in the plan. The writer check refuses any reached role with an OID below 16384, which on PostgreSQL 17.10 is `postgres` and all 15 `pg_*` roles, `pg_maintain` included (checked on the test server). A `pg_maintain` case joins the task 5 regression.
  - KI-039 (hand-managed logins): describes today's code, where no hand-provisioned login is checked; registered as KI-035.
  - KI-044 (packaged database name): today's code; registered as KI-036.

## Open items

- KI-035: hand-provisioned deployment logins have their access paths unchecked; hand-managed ones keep only the writer checks this plan adds.
- KI-036: the packaged database name `intake` is refused by the operations backup command (out of scope; found in round 2).
