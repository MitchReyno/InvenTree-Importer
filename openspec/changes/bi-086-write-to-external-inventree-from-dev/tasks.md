# Implementation and delivery tasks

## Plan context

- Change name: `bi-086-write-to-external-inventree-from-dev` (appears in every delivering branch and commit/PR subject).
- Related changes: [`bi-085-write-to-inventree-1-7`](../archive/2026-12-29-bi-085-write-to-inventree-1-7/proposal.md) and [`bi-043-import-parity-with-cli`](../archive/2026-12-29-bi-043-import-parity-with-cli/proposal.md).
- Artifacts: [proposal](proposal.md), [design](design.md) and the [`development-launcher`](specs/development-launcher/spec.md) and [`inventory-target-protection`](specs/inventory-target-protection/spec.md) deltas.
- Reuse decision: extend the launcher, designation and the runner's setup. No new package.
- Decisions EW-1 to EW-4 are settled in the proposal.
- Tasks 1 and 2 use test data only. Only task 3 touches a real server.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                         | Prerequisites                              |
| ---- | ---------------- | ------------------------------------------------------------------------------- | ------------------------------------------ |
| 1    | Behaviour        | `pnpm dev` designates and writes to an external server, with every safeguard on | BI-085 delivered; BI-043's task 8 merged   |
| 2    | Docs             | The operator can set up and use the live app from the guide                     | 1                                          |
| 3    | Operation        | The first real write, checked by Mitch                                          | 2; Mitch says the server is ready          |
| 4    | Sync and archive | Specs synced and change archived                                                | Every other PR merged, and BI-043 archived |

## PR delivery map

| Bundle | Outcome and included work                                | Task/checklist coverage | Why this boundary is sensible                             | Prerequisites and merge order                  | Base, branch and subject                                                                                                                                                            | Verification and merge gates                                                                                    |
| ------ | -------------------------------------------------------- | ----------------------- | --------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| PR-A   | Settings, code check, designation command and the runner | Task 1                  | Turns writes on, so every safeguard is in the same review | BI-085 and BI-043's PR-H                       | Base `main`; branch `feat/bi-086-write-to-external-inventree-from-dev-live-app`; subject `feat(bi-086-write-to-external-inventree-from-dev): write to a designated external server` | Unit, launcher and functional tests, security review, review, CI green                                          |
| PR-B   | The guide                                                | Task 2                  | Describes what was built                                  | PR-A                                           | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-guide`; subject `docs(bi-086-write-to-external-inventree-from-dev): add the live app guide`                   | Followed once on the fake, review, CI green                                                                     |
| PR-C   | The record of the first write                            | Task 3                  | Closes the operation with what was found                  | PR-B and the first real write                  | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-first-write`; subject `docs(bi-086-write-to-external-inventree-from-dev): record the first real write`        | Evidence without server details, review, CI green                                                               |
| PR-Z   | Sync delta specs into main specs and archive the change  | Task 4                  | Closes the change once all delivered work has merged      | Every other bundle merged, and BI-043 archived | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-archive`; subject `docs(bi-086-write-to-external-inventree-from-dev): sync specs and archive`                 | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup |

## 1. Write to a designated external server from `pnpm dev`

- PR delivery: PR-A.

- Outcome: with complete settings and a designation, `pnpm dev` runs the live app. Without them it refuses, untouched.

- Scope and approach: design L1 to L4. `tooling/dev.cjs`, `tooling/dev/{settings,environment,stack,watch}.cjs`, `intake-server/src/dev/{setup,state,target,local-writer}.ts` and the command `dev:designate`.

- Prerequisites: BI-085 delivered, and BI-043's task 8 merged.

- Acceptance: "Live app settings are named and complete", "Live app runs only code on main", "Live app keeps its own data", "Interrupted designation can be finished" and "Launcher writes to an external server only as a live app".

- TDD approach: RED with complete settings and a designated fake HTTPS server; the launcher refuses today.

- Verification: unit, launcher and functional tests, the `dev-launcher` and `target-protection` flow tests, and a security review of the diff.

- Risks and decisions: EW-1. Nothing here may be pointed at a real server.

- [x] 1.1 RED: add the settings table, code check, change during startup, designation and each interruption of it, missing gate, live then read-only, start, source change and stop tests.

- [x] 1.2 GREEN: resolve the settings, add the code check, give the live app its own state, and make the local writer code general.

- [x] 1.3 GREEN: add `dev:designate` and the startup lines.

- [x] 1.4 Check that the writer token reaches only setup, designation and the runner.

- [x] 1.5 Check every place that branches on the target kind or on writer state, including `agents:reap`, which runs setup too. `tooling/codex-login.cjs` and `tooling/dev/wipe-batches.cjs` work out the state directory themselves, so give all three one helper; otherwise a wipe with live settings would act on the read-only app.

## 2. Write the live app guide

- PR delivery: PR-B.

- Outcome: the operator can set up the server, designate it, start, stop and go back from the guide alone.

- Scope and approach: a guide beside `docs/sign-in.md`, linked from the development and release guides.

- Prerequisites: task 1.

- Acceptance: each step works as written against the owned fake.

- TDD approach: docs, so there is no RED step.

- Verification: follow it once, and `pnpm lint:markdown`.

- Risks and decisions: it must say plainly that the app's record of writes can be lost, and what to check before approving the same lots again.

- [ ] 2.1 Write the guide: InvenTree users and sign-in, settings, designation, starting, stopping, a blocked runner after a crash, starting again before editing after a force-kill ([#1542](https://github.com/MitchReyno/InvenTree-Importer/issues/1542)), and throwing an app instance away.

- [ ] 2.2 Correct the guides that say an external server can't be written to.

- [ ] 2.3 Add to the project instructions that app data stays disposable until Mitch says otherwise, so that the first real write doesn't start the rule for real batches.

## 3. Make the first real write

- PR delivery: PR-C.

- Outcome: one approved lot is in the real InvenTree and is right.

- Scope and approach: EW-4. Mitch runs or approves each step. No server name, address or token goes in the repository or the PR.

- Prerequisites: task 2, Mitch's word that the server is ready, a supported InvenTree 1.7.x with sign-in set up, and a recent backup of that server. Mitch's go-ahead for designation and again for the run.

- Acceptance: Mitch confirms the Part, stock, notes and photo in InvenTree.

- TDD approach: an operation, so there is no RED step.

- Verification: the run's own result in Changes, compared with InvenTree.

- Risks and decisions: the records are real and nothing in the app removes them.

- [ ] 3.1 Ask Mitch whether the server is ready, and whether the app's data is still disposable. If it isn't, plan the "Before regular use" list first.

- [ ] 3.2 Ask Mitch, then designate the server.

- [ ] 3.3 Prepare one lot, and ask Mitch again before the run.

- [ ] 3.4 Compare every written field with InvenTree.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete, every other PR bundle has merged, and BI-043 is archived.

- Verification: `pnpm openspec:overlap --change bi-086-write-to-external-inventree-from-dev`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 4.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 4.2 Add a delta that corrects "Target development profiles", which says external targets never start an apply worker. BI-043 changes that requirement too, so this waits for its archive.

- [ ] 4.3 Run `pnpm openspec:overlap --change bi-086-write-to-external-inventree-from-dev`, then sync the delta specs into the main specs.

- [ ] 4.4 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
