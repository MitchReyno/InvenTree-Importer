# Implementation and delivery tasks

## Plan context

- Change name: `list-category-mappings` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the delta for [capture-reference-selection](specs/capture-reference-selection/spec.md).
- Reuse decision: no package. Match's read and the shared picker are reused.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                | Outcome                                 | Prerequisites |
| ---- | ------------------- | --------------------------------------- | ------------- |
| 1    | Server and contract | A route lists a category's own mappings | None          |
| 2    | Frontend            | The four forms list them                | 1             |
| 3    | Sync and archive    | Specs synced and change archived        | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                        | Prerequisites and merge order | Base, branch and subject                                                                                                                               | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | This plan, the route and the picker. Fixes #1849 and #1954                                                                | 1, 2                    | The route has no other user, and is small            | None                          | Base `main`; branch `fix/list-category-mappings`; subject `fix(list-category-mappings): list InvenTree's category mappings in the forms that need one` | The checks named below, demo video, review, full tiers in CI                                                                |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 3                       | Closes the change once all delivered work has merged | PR-A merged                   | Base `main`; branch `docs/list-category-mappings-archive`; subject `docs(list-category-mappings): sync specs and archive`                              | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. A route for a category's mappings

- PR delivery: PR-A.

- Outcome: the page can ask which templates InvenTree maps to a category.

- Scope and approach: design D1. `contracts/src/catalogue.ts`, `contracts/src/client.ts`, `intake-server/src/capture/category-mappings.ts` and `routes.ts`.

- Prerequisites: None.

- Acceptance: the `capture-reference-selection` delta's "No mapping in InvenTree" scenario.

- TDD approach: RED cases for a parent's mapping, a category InvenTree doesn't have and a failed read.

- Verification: the touched unit, contract and PostgreSQL files, and `pnpm contracts:check`.

- Risks and decisions: None.

- [x] 1.1 RED then GREEN: list a category's own mappings, and refuse when they can't be read.

- [x] 1.2 Serve them on a route with the catalogue routes' checks, and add the client method.

## 2. The forms list them

- PR delivery: PR-A.

- Outcome: a mapping can be picked in a batch that has read none.

- Scope and approach: design D2 to D5. `MappingPicker.tsx`, `CataloguePicker.tsx`, `ParameterEditor.tsx`, `TemplateEditor.tsx`, `PartEditor.tsx`, `PartCreationFields.tsx` and the new hooks they use.

- Prerequisites: task 1.

- Acceptance: the `capture-reference-selection` delta.

- TDD approach: RED cases in each form for a mapping the batch doesn't hold. They fail because the list is empty.

- Verification: the touched component, unit and unit-dom files, `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm test:obligations`, `pnpm build`, and a keyboard check in a headless browser against the mock.

- Risks and decisions: None.

- [x] 2.1 Move the read of a picked record out of `CataloguePicker`, with no change to what it does.

- [x] 2.2 RED then GREEN: add the picker and use it in the four forms.

- [x] 2.3 RED then GREEN: save only a mapping the picker lists, and hold the save when a choice stops fitting.

- [x] 2.4 Check by keyboard in a headless browser, record the demo and time the changed tests.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: PR-A merged.

- Verification: `pnpm openspec:overlap --change list-category-mappings`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 3.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [x] 3.2 Run `pnpm openspec:overlap --change list-category-mappings`, then sync the delta specs into the main specs.

- [x] 3.3 Record final open items in `notes.md`, archive the change as Done with its delivery, and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
