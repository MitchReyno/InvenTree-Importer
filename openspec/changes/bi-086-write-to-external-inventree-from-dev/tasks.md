# Implementation and delivery tasks

## Plan context

- Change name: `bi-086-write-to-external-inventree-from-dev` (appears in every delivering branch and commit/PR subject).
- Related changes: [`bi-085-write-to-inventree-1-7`](../bi-085-write-to-inventree-1-7/proposal.md) and [`bi-043-import-parity-with-cli`](../bi-043-import-parity-with-cli/proposal.md).
- Artifacts: [proposal](proposal.md), [design](design.md) and the [`development-launcher`](specs/development-launcher/spec.md), [`inventory-target-protection`](specs/inventory-target-protection/spec.md) and [`operations-backup-restore`](specs/operations-backup-restore/spec.md) deltas.
- Reuse decision: extend the launcher, designation, the runner's setup and the archive tool. No new package.
- Tasks are written for EW-1 to EW-4 as recommended. Revise them if Mitch decides otherwise.
- Tasks 1 to 4 use test data only. Only task 5 touches a real server.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type               | Outcome                                                                          | Prerequisites                                     |
| ---- | ------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------- |
| 1    | Behaviour          | A separate database server for live data, which development commands can't reach | EW-1 to EW-4 decided                              |
| 2    | Behaviour          | Backup works before an upgrade, and turns writing off and on safely              | 1                                                 |
| 3    | Behaviour          | `pnpm dev` designates and writes to an external server, with every safeguard on  | 1 and 2; BI-085 delivered; BI-043's task 8 merged |
| 4    | Rehearsal and docs | Recovery is rehearsed, and the operator's guide is complete                      | 3                                                 |
| 5    | Operation          | The first real write, checked by Mitch                                           | 4; Mitch's go-ahead at each step                  |
| 6    | Sync and archive   | Specs synced and change archived                                                 | Every other PR merged                             |

## PR delivery map

| Bundle | Outcome and included work                                   | Task/checklist coverage | Why this boundary is sensible                             | Prerequisites and merge order        | Base, branch and subject                                                                                                                                                             | Verification and merge gates                                                                                    |
| ------ | ----------------------------------------------------------- | ----------------------- | --------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| PR-A   | The live database server and the wipe refusal               | Task 1                  | Protects the data before any can exist                    | None                                 | Base `main`; branch `feat/bi-086-write-to-external-inventree-from-dev-database`; subject `feat(bi-086-write-to-external-inventree-from-dev): give live data its own database server` | Unit and functional tests, review, CI green                                                                     |
| PR-B   | Backup of an older database, and turning writing off for it | Task 2                  | The archive tool changes on its own terms                 | PR-A                                 | Base `main`; branch `feat/bi-086-write-to-external-inventree-from-dev-backup`; subject `feat(bi-086-write-to-external-inventree-from-dev): back up before an upgrade`                | Unit, integration and functional tests, review, CI green                                                        |
| PR-C   | Settings, code check, designation command and the runner    | Task 3                  | Turns writes on, so every safeguard is in the same review | PR-A, PR-B, BI-085 and BI-043's PR-H | Base `main`; branch `feat/bi-086-write-to-external-inventree-from-dev-live-app`; subject `feat(bi-086-write-to-external-inventree-from-dev): write to a designated external server`  | Unit, launcher and functional tests, security review, review, CI green                                          |
| PR-D   | Rehearsed recovery and the guide                            | Task 4                  | Docs that describe what was tried                         | PR-C                                 | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-guide`; subject `docs(bi-086-write-to-external-inventree-from-dev): add the live app guide`                    | Rehearsal evidence, review, CI green                                                                            |
| PR-E   | The data rule, and the record of the first write            | Task 5                  | The rule changes when real data exists                    | PR-D and the first real write        | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-first-write`; subject `docs(bi-086-write-to-external-inventree-from-dev): keep live data from now on`          | Evidence without server details, review, CI green                                                               |
| PR-Z   | Sync delta specs into main specs and archive the change     | Task 6                  | Closes the change once all delivered work has merged      | Every other bundle merged            | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-archive`; subject `docs(bi-086-write-to-external-inventree-from-dev): sync specs and archive`                  | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup |

## 1. Give live data its own database server

- PR delivery: PR-A.

- Outcome: the live database server can be created and started, and no reset or wipe can reach it.

- Scope and approach: design L3. `intake-server/src/dev/pg-identity.ts`, `scripts/dev-services.cjs`, a new Compose file, `tooling/dev/wipe-batches.cjs`.

- Prerequisites: EW-1 to EW-4 decided.

- Acceptance: "Live data is out of reach of development commands".

- TDD approach: RED with a wipe of a database that holds an external designation; it removes the rows today.

- Verification: unit tests, the wipe functional test, `pnpm test:tooling`.

- Risks and decisions: the image and limits must stay the same as the shared server's, so both use one definition.

- [ ] 1.1 RED: add the server identity, reset and wipe tests, including one that lists everything a reset names.

- [ ] 1.2 GREEN: describe both servers in one place, add the Compose project and refuse the wipe.

- [ ] 1.3 Search every script for a volume, container, database or state deletion. Record each, and why it can't reach live data.

- [ ] 1.4 Update the development guide.

## 2. Back up before an upgrade

- PR delivery: PR-B.

- Outcome: a database one or more migrations behind can be backed up with writing off, by the live server's own tools.

- Scope and approach: design L5. `intake-server/src/operations/{archive,compatibility}.service.ts`, `pg-tools.ts`, and the launcher's maintenance step.

- Prerequisites: task 1.

- Acceptance: "Backup of a database older than the code", and "Live app backs up before an upgrade" apart from its launcher start.

- TDD approach: RED with a backup of a database one migration behind; it fails today with `database_version_quarantined`.

- Verification: unit and integration tests, the `operations-maintenance` flow test, and the stop-after-each-step table test.

- Risks and decisions: an activation left off by mistake stops writes, which is safe. One turned on by mistake isn't, so it is put back only when it matches what the launcher saved.

- [ ] 2.1 Baseline: run the archive and activation tests.

- [ ] 2.2 RED: add the older database, changed digest, container tools and maintenance tests.

- [ ] 2.3 GREEN: implement the older database option, the container tools and the maintenance step.

- [ ] 2.4 Check every reader of the activation file for the moment it is off, including the runner's gate, designation and restore.

- [ ] 2.5 Update the operations guide.

## 3. Write to a designated external server from `pnpm dev`

- PR delivery: PR-C.

- Outcome: with complete settings and a designation, `pnpm dev` runs the live app. Without them it refuses, untouched.

- Scope and approach: design L1, L2 and L4. `tooling/dev.cjs`, `tooling/dev/{settings,environment,stack,watch}.cjs`, `intake-server/src/dev/{setup,state,target,local-writer}.ts`, `dev:designate` and `dev:backup`.

- Prerequisites: tasks 1 and 2, BI-085 delivered, and BI-043's task 8 merged.

- Acceptance: "Live app settings are named and complete", "Live app runs only code on main", "Live app backs up before an upgrade" and "Launcher writes to an external server only as a live app".

- TDD approach: RED with complete settings and a designated fake HTTPS server; the launcher refuses today.

- Verification: unit, launcher and functional tests, the `dev-launcher` and `target-protection` flow tests, and a security review of the diff.

- Risks and decisions: EW-1. Nothing here may be pointed at a real server.

- [ ] 3.1 RED: add the settings table, code check, designation, start, source change and stop tests.

- [ ] 3.2 GREEN: resolve the settings, add the code check and the state version, and make the local writer code general.

- [ ] 3.3 GREEN: add `dev:designate` and `dev:backup`, the backup before migrations and the startup lines.

- [ ] 3.4 Check that the writer token reaches only setup, designation and the runner: search environments, logs, arguments, state files and saved runs.

- [ ] 3.5 Check every place that branches on the target kind or state version.

- [ ] 3.6 Correct "Target development profiles", which says external targets never start an apply worker. BI-043 is changing that requirement too, so add the delta here once BI-043 is archived.

## 4. Rehearse recovery and write the guide

- PR delivery: PR-D.

- Outcome: the operator can set up, upgrade, back up and recover from the guide alone.

- Scope and approach: design L6. A new guide beside `docs/sign-in.md`, linked from the development and release guides. Rehearse on a throwaway live server with the owned fake.

- Prerequisites: task 3.

- Acceptance: each recovery in L6 was carried out as written.

- TDD approach: a rehearsal, so there is no RED step.

- Verification: the rehearsal's output on the PR, and `pnpm lint:markdown`.

- Risks and decisions: if pointing the app at a restored database needs new code, add it to the design and to this PR.

- [ ] 4.1 Rehearse a failed upgrade, a bad upgrade recovered from its backup, and a lost state directory.

- [ ] 4.2 Write the guide: InvenTree users and sign-in, settings, designation, first start, upgrades of each side, backups, recovery and stopping.

- [ ] 4.3 Correct the guides that say an external server can't be written to.

## 5. Make the first real write

- PR delivery: PR-E.

- Outcome: one approved lot is in the real InvenTree and is right.

- Scope and approach: EW-4. Mitch runs or approves each step. No server name, address or token goes in the repository or the PR.

- Prerequisites: task 4, a supported InvenTree 1.7.x with sign-in set up, and a recent backup of that server. Mitch's go-ahead for designation and again for the first run.

- Acceptance: Mitch confirms the Part, stock, notes and photo in InvenTree.

- TDD approach: an operation, so there is no RED step.

- Verification: the run's own result in Changes, compared with InvenTree.

- Risks and decisions: the records are real and nothing in the app removes them.

- [ ] 5.1 Ask Mitch, then designate the server.

- [ ] 5.2 Prepare one lot, and ask Mitch again before the run.

- [ ] 5.3 Compare every written field with InvenTree, and take a backup.

- [ ] 5.4 Change the data rule in the project instructions, so that migrations must keep live data.

- [ ] 5.5 File the known issue about moving a designated server to a later plan version.

## 6. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-086-write-to-external-inventree-from-dev`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 6.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 6.2 Run `pnpm openspec:overlap --change bi-086-write-to-external-inventree-from-dev`, then sync the delta specs into the main specs.

- [ ] 6.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
