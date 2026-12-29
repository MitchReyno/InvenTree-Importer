# Implementation and delivery tasks

## Plan context

- Change name: `bi-086-write-to-external-inventree-from-dev` (appears in every delivering branch and commit/PR subject).
- Related changes: [`bi-085-write-to-inventree-1-7`](../2026-12-29-bi-085-write-to-inventree-1-7/proposal.md) and [`bi-043-import-parity-with-cli`](../2026-12-29-bi-043-import-parity-with-cli/proposal.md).
- Artifacts: [proposal](proposal.md), [design](design.md) and the [`development-launcher`](specs/development-launcher/spec.md) and [`inventory-target-protection`](specs/inventory-target-protection/spec.md) deltas.
- Reuse decision: extend the launcher, designation and the runner's setup. No new package.
- Decisions EW-1 to EW-4 are settled in the proposal.
- Every task uses test data only. No task touched a real server.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                         | Prerequisites                              |
| ---- | ---------------- | ------------------------------------------------------------------------------- | ------------------------------------------ |
| 1    | Behaviour        | `pnpm dev` designates and writes to an external server, with every safeguard on | BI-085 delivered; BI-043's task 8 merged   |
| 2    | Docs             | The operator can set up and use the live app from the guide                     | 1                                          |
| 3    | Operation        | One lot written to the local test InvenTree and checked there                   | 2                                          |
| 4    | Sync and archive | Specs synced and change archived                                                | Every other PR merged, and BI-043 archived |

## PR delivery map

| Bundle | Outcome and included work                                | Task/checklist coverage | Why this boundary is sensible                             | Prerequisites and merge order                  | Base, branch and subject                                                                                                                                                            | Verification and merge gates                                                                                    |
| ------ | -------------------------------------------------------- | ----------------------- | --------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| PR-A   | Settings, code check, designation command and the runner | Task 1                  | Turns writes on, so every safeguard is in the same review | BI-085 and BI-043's PR-H                       | Base `main`; branch `feat/bi-086-write-to-external-inventree-from-dev-live-app`; subject `feat(bi-086-write-to-external-inventree-from-dev): write to a designated external server` | Unit, launcher and functional tests, security review, review, CI green                                          |
| PR-B   | The guide                                                | Task 2                  | Describes what was built                                  | PR-A                                           | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-guide`; subject `docs(bi-086-write-to-external-inventree-from-dev): add the live app guide`                   | Followed once on the fake, review, CI green                                                                     |
| PR-C   | Not needed: task 3 used the test InvenTree               | –                       | –                                                         | –                                              | –                                                                                                                                                                                   | –                                                                                                               |
| PR-Z   | Sync delta specs into main specs and archive the change  | Tasks 3 and 4           | Closes the change once all delivered work has merged      | Every other bundle merged, and BI-043 archived | Base `main`; branch `docs/bi-086-write-to-external-inventree-from-dev-archive`; subject `docs(bi-086-write-to-external-inventree-from-dev): sync specs and archive`                 | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup |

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

- [x] 2.1 Write the guide: InvenTree users and sign-in, settings, designation, starting, stopping, a blocked runner after a crash, starting again before editing after a force-kill ([#1542](https://github.com/MitchReyno/InvenTree-Importer/issues/1542)), and throwing an app instance away.

- [x] 2.2 Correct the guides that say an external server can't be written to.

- [x] 2.3 Add to the project instructions that app data stays disposable until Mitch says otherwise, so that the first real write doesn't start the rule for real batches.

## 3. Make a first write

- PR delivery: PR-Z. PR-C isn't needed, since nothing was recorded from a real server.

- Outcome: one approved lot is in the local test InvenTree and is right. No real server was designated or written to.

- Scope and approach: Mitch replaced EW-4's real write on 2026-12-29. The test InvenTree is as good a check for now, and the change closes with the live app not yet used on a real server.

- Prerequisites: task 2.

- Acceptance: the Part, stock, place and photo read back from the test InvenTree match what was approved.

- TDD approach: an operation, so there is no RED step.

- Verification: the run's own result in Changes, compared with InvenTree.

- Risks and decisions: the local stack isn't a live app, so this doesn't exercise designation, the live settings or the code check against a server that accepts writes. `notes.md` says what a first real write must still settle.

- [x] 3.1 Ask Mitch whether a real server is needed. Mitch chose the test InvenTree.

- [x] 3.2 Prepare, approve and send one lot there with Mitch's go-ahead.

- [x] 3.3 Compare the Part, manufacturer part, stock, place and files with InvenTree.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete, every other PR bundle has merged, and BI-043 is archived.

- Verification: `pnpm openspec:overlap --change bi-086-write-to-external-inventree-from-dev`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 4.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [x] 4.2 Add a delta that corrects "Target development profiles", which says external targets never start an apply worker. BI-043 changes that requirement too, so this waits for its archive.

- [x] 4.3 Run `pnpm openspec:overlap --change bi-086-write-to-external-inventree-from-dev`, then sync the delta specs into the main specs.

- [x] 4.4 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
