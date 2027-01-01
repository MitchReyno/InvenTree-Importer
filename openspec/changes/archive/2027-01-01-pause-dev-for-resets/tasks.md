# Implementation and delivery tasks

## Plan context

- Change name: `pause-dev-for-resets`.
- Related changes: see [proposal.md](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the [development-launcher delta](specs/development-launcher/spec.md).
- Reuse decision: Node's sockets and the supervisor's own shutdown and startup.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                             | Prerequisites         |
| ---- | ---------------- | ----------------------------------- | --------------------- |
| 1    | Improvement      | The three commands pause `pnpm dev` | None                  |
| 2    | Sync and archive | Specs synced and change archived    | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                  | Task/checklist coverage | Why this boundary is sensible             | Prerequisites and merge order | Base, branch and subject                                                                                                         | Verification and merge gates                                         |
| ------ | ------------------------------------------ | ----------------------- | ----------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| PR-A   | The pause and the three commands using it  | Task 1                  | The pause has no use without the commands | None                          | Base `main`; branch `feat/pause-dev-for-resets`; subject `feat(pause-dev-for-resets): wipe development data while pnpm dev runs` | Owning checks, independent review, CI green                          |
| PR-Z   | Sync the delta spec and archive the change | Task 2                  | Closes the change                         | PR-A                          | Base `main`; subject `docs(pause-dev-for-resets): sync specs and archive`                                                        | Overlap check, strict validation, no unchecked box, review, CI green |

## 1. Pause the app for the three commands

- PR delivery: PR-A.

- Outcome: see [the requirement](specs/development-launcher/spec.md).

- Scope and approach: `tooling/dev/pause.cjs`, the loop around `main` in `tooling/dev.cjs`, and the three commands ([design.md](design.md#decisions-and-alternatives)).

- Prerequisites: None.

- Acceptance: every scenario in the delta spec.

- TDD approach: the tooling tests were written with the module. The functional test covers the real launcher.

- Verification: `pnpm test:tooling`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm docs:check`, `pnpm test:obligations` and `dev-pause.functional.serial.test.ts` alone. CI runs the full tiers.

- Risks and decisions: see [design.md](design.md#risks-and-open-decisions).

- [x] 1.1 Add the pause socket and the restart loop, with tests for each failure.

- [x] 1.2 Use it from the three commands, and keep their refusals for an app that can't be paused.

- [x] 1.3 Add the functional test and update the guides.

- [x] 1.4 Run the owning checks.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: the delta spec is merged into the main spec, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`.

- Prerequisites: task 1 is complete and PR-A has merged.

- Verification: `pnpm openspec:overlap --change pause-dev-for-resets`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup.

- [x] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [x] 2.2 Run `pnpm openspec:overlap --change pause-dev-for-resets`, then sync the delta spec.

- [x] 2.3 Record final open items and the delivery in `notes.md` and `.openspec.yaml`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur.
