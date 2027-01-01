# Implementation and delivery tasks

## Plan context

- Change name: `search-inventree-companies-and-templates` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items). Fixes #1531.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the deltas under [specs/](specs/) for `capture-reference-selection` and `inventory-target-protection`.
- Reuse decision: no package. The category pickers' search, routes and read are extended to companies and templates.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                | Prerequisites                              |
| ---- | ---------------- | ------------------------------------------------------ | ------------------------------------------ |
| 1    | Contract, server | The catalogue routes serve manufacturers and templates | None                                       |
| 2    | Frontend         | Every company and template picker searches InvenTree   | 1; the picker highlight fix (#1514) merged |
| 3    | Sync and archive | Specs synced and change archived                       | PR-A merged                                |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                              | Prerequisites and merge order | Base, branch and subject                                                                                                                                                                  | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | This plan, the two models and the nine pickers. `Fixes #1531`                                                             | 1, 2                    | The server half does nothing by itself, and both are small | None                          | Base `main`; branch `feat/search-inventree-companies-and-templates-pickers`; subject `feat(search-inventree-companies-and-templates): search InvenTree from company and template pickers` | The checks named below, demo video, review, full tiers in CI                                                                |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 3                       | Closes the change once all delivered work has merged       | PR-A merged                   | Base `main`; branch `docs/search-inventree-companies-and-templates-archive`; subject `docs(search-inventree-companies-and-templates): sync specs and archive`                             | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. The catalogue serves manufacturers and templates

- PR delivery: PR-A.

- Outcome: the existing search and candidate routes answer for both models.

- Scope and approach: design D1. `contracts/src/catalogue.ts` and its generated files; `inventory/transport.ts`; `capture/catalogue.ts` and `routes.ts`; the InvenTree fakes' company and template lists.

- Prerequisites: None.

- Acceptance: the `inventory-target-protection` delta, and "Company without the role" and "Template that Parts can't use" on the server.

- TDD approach: RED cases for both list paths and their refusals, a page of each kind, and every malformed or unfit row, in a list and by ID. They fail because neither is a catalogue model.

- Verification: `pnpm test`, `pnpm contracts:check`, `pnpm typecheck`, and `pnpm db:intake test:files` for `capture-catalogue.integration.test.ts` and the picker fake's own test. Flow tests: `capture-references` and `target-protection` through `capture-catalogue.integration.test.ts`.

- Risks and decisions: None.

- [ ] 1.1 Confirm every reader of `CatalogueModel` and `CatalogueRecord`.

- [ ] 1.2 RED: add the cases above and see them fail.

- [ ] 1.3 GREEN: add the two models, their list reads and the fakes' lists.

## 2. Every company and template picker searches InvenTree

- PR delivery: PR-A.

- Outcome: the operator finds a manufacturer, supplier or template by name or ID from any picker, in a new batch too.

- Scope and approach: design D2 to D4. A hook for reading a choice into the batch, taken out of `CategoryPicker`; `RecordPicker`; its options in `records/`. Used in `CompanyEditor`, `CompanyPartEditor`, `ProposedCompanyEditor`, `SourcingEditor`, `TemplateEditor`, `NewParameter` and three pickers in `PartCreationFields`. Update their hints.

- Prerequisites: task 1, and the picker highlight fix merged, since both change the shared picker.

- Acceptance: the `capture-reference-selection` delta.

- TDD approach: RED cases for each picker finding a record in an empty batch, a failed search, a failed read, a record that no longer fits, a later choice overtaking a read, and a save held during one. They fail because the pickers list only what the batch has read.

- Verification: the touched component and unit files, `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm test:obligations`, `pnpm build`, and a keyboard check in a headless browser against the mock.

- Risks and decisions: a chosen template still needs a mapping, which is #1849.

- [ ] 2.1 RED: add the cases above and see them fail.

- [ ] 2.2 GREEN: take the read out of `CategoryPicker` with its tests unchanged.

- [ ] 2.3 GREEN: add `RecordPicker` and use it in all nine places.

- [ ] 2.4 Update the documents that describe the pickers, check by keyboard in a headless browser, record the demo and run the checks above.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: PR-A merged.

- Verification: `pnpm openspec:overlap --change search-inventree-companies-and-templates`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 3.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 3.2 Run `pnpm openspec:overlap --change search-inventree-companies-and-templates`, then sync the delta specs into the main specs, and add the two reads to the "Target semantic read allowlist".

- [ ] 3.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
