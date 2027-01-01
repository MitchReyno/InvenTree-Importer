# Implementation and delivery tasks

## Plan context

- Change name: `remove-unused-package-scripts`.
- Related changes: see [proposal.md](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the [development-launcher delta](specs/development-launcher/spec.md).
- Reuse decision: not applicable.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                | Prerequisites         |
| ---- | ---------------- | -------------------------------------- | --------------------- |
| 1    | Maintenance      | The six scripts and their code removed | None                  |
| 2    | Sync and archive | Specs synced and change archived       | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                  | Task/checklist coverage | Why this boundary is sensible         | Prerequisites and merge order | Base, branch and subject                                                                                                                                    | Verification and merge gates                                         |
| ------ | ------------------------------------------ | ----------------------- | ------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| PR-A   | The six removals                           | Task 1                  | One small removal, reviewed by search | The `pnpm dev:clean` PR       | Stacked on `feat/dev-clean`; branch `feat/remove-unused-package-scripts`; subject `refactor(remove-unused-package-scripts): remove six unused pnpm scripts` | Owning checks, independent review, CI green                          |
| PR-Z   | Sync the delta spec and archive the change | Task 2                  | Closes the change                     | PR-A                          | Base `main`; subject `docs(remove-unused-package-scripts): sync specs and archive`                                                                          | Overlap check, strict validation, no unchecked box, review, CI green |

## 1. Remove the six scripts

- PR delivery: PR-A.

- Outcome: the six scripts are gone, with the code, tests and guidance that exist only for them.

- Scope and approach: see [proposal.md](proposal.md#scope-and-non-goals).

- Prerequisites: None.

- Acceptance: no active file names a removed script, flag, variable or file, apart from the main spec until PR-Z, completed plan records, this change and the `media:gc` database login. A normal start still releases a slot the guest confirms.

- TDD approach: a removal, so existing tests are the cover. The late-confirmation case moves to a normal start.

- Verification: `pnpm test`, `pnpm test:tooling`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm docs:check`, `pnpm test:obligations` and `stale-slots.functional.test.ts` alone. CI runs the full tiers.

- Risks and decisions: see [design.md](design.md#decisions-and-alternatives).

- [x] 1.1 Search for each script, flag, variable and file again on the base commit.

- [x] 1.2 Remove `agents:reap`, its launcher mode and the worker's recover-only mode. Move the late-confirmation cover to a normal start.

- [x] 1.3 Remove `test:dev`, `preview:attachments`, `media:decode` and `media:gc`, and correct the open plans that name `test:intake:pg`.

- [x] 1.4 Update the guides, and search for every removed name.

- [x] 1.5 Run the owning checks.

## 2. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: the delta spec is merged into the main spec, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`.

- Prerequisites: task 1 is complete and PR-A has merged.

- Verification: `pnpm openspec:overlap --change remove-unused-package-scripts`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup.

- [ ] 2.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 2.2 Run `pnpm openspec:overlap --change remove-unused-package-scripts`, then sync the delta spec.

- [ ] 2.3 Record final open items and the delivery in `notes.md` and `.openspec.yaml`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur.
