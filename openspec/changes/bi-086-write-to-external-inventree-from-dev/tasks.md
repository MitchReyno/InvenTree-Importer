# Implementation and delivery tasks

## Plan context

- Change name: `bi-086-write-to-external-inventree-from-dev` (appears in every delivering branch and commit/PR subject).
- Related changes: [`bi-085-write-to-inventree-1-7`](../bi-085-write-to-inventree-1-7/proposal.md) and [`bi-043-import-parity-with-cli`](../bi-043-import-parity-with-cli/proposal.md).
- Artifacts: [proposal](proposal.md), [design](design.md) and the [`development-launcher`](specs/development-launcher/spec.md) and [`inventory-target-protection`](specs/inventory-target-protection/spec.md) deltas.
- Reuse decision: extend the launcher, designation and the runner's setup. No new package.
- Tasks are written for EW-1 to EW-4 as recommended. Revise them if Mitch decides otherwise.
- Tasks 1 to 4 use test data only. Only task 5 touches a real server.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type               | Outcome                                                                          | Prerequisites                                     |
| ---- | ------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------- |
| 1    | Behaviour          | A separate database server for live data, which development commands can't reach | EW-1 to EW-4 decided                              |
| 2    | Behaviour          | Live data can be copied, read back and unblocked without risking a second send   | 1                                                 |
| 3    | Behaviour          | `pnpm dev` designates and writes to an external server, with every safeguard on  | 1 and 2; BI-085 delivered; BI-043's task 8 merged |
| 4    | Rehearsal and docs | Recovery is rehearsed, the guide is complete, and the data rule is changed       | 3                                                 |
| 5    | Operation          | The first real write, checked by Mitch                                           | 4; Mitch's go-ahead at each step                  |
| 6    | Sync and archive   | Specs synced and change archived                                                 | Every other PR merged, and BI-043 archived        |

## PR delivery map

| Bundle | Outcome and included work                                          | Task/checklist coverage | Why this boundary is sensible                             | Prerequisites and merge order                  | Base, branch and subject                                                                                                                                                             | Verification and merge gates                                                                                    |
| ------ | ------------------------------------------------------------------ | ----------------------- | --------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| PR-A   | The live database server and the wipe refusal                      | Task 1                  | Protects the data before any can exist                    | None                                           | Base `main`; branch `feat/bi-086-write-to-external-inventree-from-dev-database`; subject `feat(bi-086-write-to-external-inventree-from-dev): give live data its own database server` | Unit and functional tests, review, CI green                                                                     |
| PR-B   | Copying, opening and release                                       | Task 2                  | Recovery exists before any data does                      | PR-A                                           | Base `main`; branch `feat/bi-086-write-to-external-inventree-from-dev-recovery`; subject `feat(bi-086-write-to-external-inventree-from-dev): copy live data and read it back`        | Unit, functional and sequence tests at deep profile, review, CI green                                           |
| PR-C   | Settings, code check, designation command and the runner           | Task 3                  | Turns writes on, so every safeguard is in the same review | PR-A, PR-B, BI-085 and BI-043's PR-H           | Base `main`; branch `feat/bi-086-write-to-external-inventree-from-dev-live-app`; subject `feat(bi-086-write-to-external-inventree-from-dev): write to a designated external server`  | Unit, launcher and functional tests, security review, review, CI green                                          |
| PR-D   | Rehearsed recovery, the guide, and the rule that live data is kept | Task 4                  | The rule must hold before real data exists                | PR-C                                           | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-guide`; subject `docs(bi-086-write-to-external-inventree-from-dev): add the live app guide`                    | Rehearsal evidence, review, CI green                                                                            |
| PR-E   | The record of the first write                                      | Task 5                  | Closes the operation with what was found                  | PR-D and the first real write                  | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-first-write`; subject `docs(bi-086-write-to-external-inventree-from-dev): record the first real write`         | Evidence without server details, review, CI green                                                               |
| PR-Z   | Sync delta specs into main specs and archive the change            | Task 6                  | Closes the change once all delivered work has merged      | Every other bundle merged, and BI-043 archived | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-archive`; subject `docs(bi-086-write-to-external-inventree-from-dev): sync specs and archive`                  | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup |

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

## 2. Copy, open and unblock live data

- PR delivery: PR-B.

- Outcome: a stopped live app can be copied, a copy can be opened for reading, and a writer claim that a crash left can be released.

- Scope and approach: design L5 and L6. New modules under `intake-server/src/dev/`, using the live container's own PostgreSQL tools, and `publishExclusive` in `intake-server/src/execution/ownership.service.ts`. The archive tool isn't changed. Task 3 adds the package commands, the calls at start and stop, and `--start-again`.

- Prerequisites: task 1.

- Acceptance: "Live data is copied while the app is stopped" apart from its calls at start and stop, "Copies are only for reading", and "Interrupted writer is cleared only when it can't send".

- TDD approach: RED with a copy that holds a queued run, opened beside an owned fake that must receive nothing.

- Verification: unit tests, functional tests on a throwaway server with the owned fake, and the seeded sequence test (at `TEST_PROFILE=deep` before the PR is ready).

- Risks and decisions: a history app that could write might add stock twice. It is refused in three places: no deployment, no runner configuration and no gate.

- [ ] 2.1 RED: add the copy, stop-after-each-step, open, release and sequence tests.

- [ ] 2.2 GREEN: implement the check for old data once, then the copy that runs it, with private files, digests and shared photos.

- [ ] 2.3 GREEN: implement opening a copy as a history app.

- [ ] 2.4 GREEN: implement the release of a writer claim. Take the wait from the transport's own deadlines.

- [ ] 2.5 Publish witnesses and claims whole, with temporary files outside both directories. This fixes #607. The RED test stops between the write and the rename, then starts another run.

- [ ] 2.6 Search each copy for tokens, sign-in secrets and sessions in a test, using known values.

- [ ] 2.7 Check every reader of the gate, the claim and the state file.

## 3. Write to a designated external server from `pnpm dev`

- PR delivery: PR-C.

- Outcome: with complete settings and a designation, `pnpm dev` runs the live app. Without them it refuses, untouched.

- Scope and approach: design L1, L2 and L4. `tooling/dev.cjs`, `tooling/dev/{settings,environment,stack,watch}.cjs`, `intake-server/src/dev/{setup,state,target,local-writer}.ts`, and the commands `dev:designate`, `dev:backup`, `dev:open-copy` and `dev:release-writer`. Also `tooling/codex-login.cjs` and `agents:reap`, which use the same state.

- Prerequisites: tasks 1 and 2, BI-085 delivered, and BI-043's task 8 merged.

- Acceptance: "Live app settings are named and complete", "Live app runs only code on main", "At most one live app", "Old live data is refused", "Live data is copied while the app is stopped" and "Launcher writes to an external server only as a live app".

- TDD approach: RED with complete settings and a designated fake HTTPS server; the launcher refuses today.

- Verification: unit, launcher and functional tests, the `dev-launcher` and `target-protection` flow tests, and a security review of the diff.

- Risks and decisions: EW-1. Nothing here may be pointed at a real server.

- [ ] 3.1 RED: add the settings table, code check, change during startup, designation, second designation, starting again, missing gate, older gate, start, source change and stop tests.

- [ ] 3.2 GREEN: resolve the settings, add the code check and the state version, and make the local writer code general.

- [ ] 3.3 GREEN: add the four commands, the copies at start and stop, and the startup lines.

- [ ] 3.4 Check that the writer token reaches only setup, designation and the runner: search environments, logs, arguments, state files and saved runs.

- [ ] 3.5 Check every place that branches on the target kind or state version.

## 4. Rehearse recovery and write the guide

- PR delivery: PR-D.

- Outcome: the operator can set up, upgrade, back up and recover from the guide alone.

- Scope and approach: design L6. A new guide beside `docs/sign-in.md`, linked from the development and release guides. Rehearse with the owned fake on a throwaway server that has its own Compose project name, state directory and backup directory, so that the real ones stay empty for task 5.

- Prerequisites: task 3.

- Acceptance: each recovery in L6 was carried out as written.

- TDD approach: a rehearsal, so there is no RED step.

- Verification: the rehearsal's output on the PR, and `pnpm lint:markdown`.

- Risks and decisions: EW-2. A rehearsal that fails is fixed in the code before task 5 starts.

- [ ] 4.1 Rehearse each row of the recovery table in L6, including starting again.

- [ ] 4.2 Write the guide: InvenTree users and sign-in, settings, designation, first start, upgrades of each side, backups, recovery and stopping.

- [ ] 4.3 Correct the guides that say an external server can't be written to.

- [ ] 4.4 Change the data rule in the project instructions, so that every migration must keep live data. This merges before any designation.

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

- [ ] 5.4 File the known issue about moving a designated server to a later plan version.

## 6. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete, every other PR bundle has merged, and BI-043 is archived.

- Verification: `pnpm openspec:overlap --change bi-086-write-to-external-inventree-from-dev`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 6.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 6.2 Add a delta that corrects "Target development profiles", which says external targets never start an apply worker. BI-043 changes that requirement too, so this waits for its archive.

- [ ] 6.3 Run `pnpm openspec:overlap --change bi-086-write-to-external-inventree-from-dev`, then sync the delta specs into the main specs.

- [ ] 6.4 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
