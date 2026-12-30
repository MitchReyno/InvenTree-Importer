# Implementation and delivery tasks

## Plan context

- Change name: `research-finds-companies-and-templates` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items). Planned fix for #1545.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the deltas for [`processing-agent-sessions`](specs/processing-agent-sessions/spec.md) and [`review-records`](specs/review-records/spec.md).
- Reuse decision: extend BI-087's lookup to more kinds.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                          | Prerequisites         |
| ---- | ---------------- | ---------------------------------------------------------------- | --------------------- |
| 1    | Contract, server | Research finds and cites InvenTree's companies                   | None                  |
| 2    | Contract, server | Research finds and cites templates and their links to a category | 1                     |
| 3    | Sync and archive | Specs synced and change archived                                 | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                    | Prerequisites and merge order | Base, branch and subject                                                                                                                                                                 | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | This plan, the shared lookup and companies. `Planned fix for #1545`                                                       | 1                       | Companies are the case the issue names first, and task 2 needs the shared lookup | None                          | Base `main`; branch `feat/research-finds-companies-and-templates-companies`; subject `feat(research-finds-companies-and-templates): let Research search InvenTree's companies`           | The named test files locally, contracts, types, lint; review; CI green                                                      |
| PR-B   | Templates and category links. `Fixes #1545`                                                                               | 2                       | Adds one kind of read that saves two observations, which needs its own review    | PR-A merged                   | Base `main`; branch `feat/research-finds-companies-and-templates-templates`; subject `feat(research-finds-companies-and-templates): let Research search InvenTree's parameter templates` | As PR-A                                                                                                                     |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 3                       | Closes the change once all delivered work has merged                             | Every other bundle merged     | Base `main`; branch `docs/research-finds-companies-and-templates-archive`; subject `docs(research-finds-companies-and-templates): sync specs and archive`                                | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Research finds InvenTree's companies

- PR delivery: PR-A.

- Outcome: Research finds a maker InvenTree has, reads it into the batch and cites it, and says when InvenTree wasn't checked.

- Scope and approach: design D1 to D3 and D5. Rename the lookup and give it a kind; `inventree.service.ts` with the category and company reads; the tool's arguments and answer; the pack, guide and tool description. Records fills a maker from Match only when one observed company has that name.

- Prerequisites: none.

- Acceptance: the delta's company scenarios, and its limits and failures for categories and companies.

- TDD approach: extend BI-087's unit, exchange and sequence tests with a company in each; they fail while the tool asks InvenTree only for categories.

- Verification: `pnpm contracts:check`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:tests`, the lookup's unit files, and `pnpm db:intake test:files` for the exchange, sequence, stage policy and grants files. Flow test: `processing-stages` through `serve.service.integration.test.ts`.

- Risks and decisions: this uses migration 0116. Check the number and the pack digests again before merging.

- [x] 1.1 Confirm the callers of the lookup, the readers of its answer and which tests pin the digests.

- [x] 1.2 RED: add the company cases above and see them fail.

- [x] 1.3 GREEN: share the lookup, add companies and change the instructions for both profiles.

- [x] 1.4 Add companies to the sequence test and run it.

- [x] 1.5 Update the tool and stage documents and run the checks above.

## 2. Research finds templates and their category links

- PR delivery: PR-B.

- Outcome: Research finds the templates a category links, and others by name, and cites them for a Part's parameters.

- Scope and approach: design D2 and D4. Two more kinds in `inventree.service.ts`; the `category` argument that lists a category's links; saving a template with its link; the lower stop for both; the pack, guide and tool description.

- Prerequisites: task 1 merged.

- Acceptance: the delta's template scenarios and "Many parameters".

- TDD approach: RED cases for listing a category's links, reading one with its template, a template with no link, a link whose template the batch holds, a held link without its template, the pair at one below and at the lower limit, an operator's read between the lookup and the save, and a category InvenTree no longer has, for which it lists every link, both under and over 100, and complete listings of 26 and 100 links.

- Verification: as task 1.

- Risks and decisions: this uses migration 0118. Check the number and the pack digests again before merging.

- [x] 2.1 Confirm what InvenTree's link and template lists answer, from the 1.7.8 recordings.

- [x] 2.2 RED: add the cases above and see them fail.

- [x] 2.3 GREEN: add both kinds, the paired save, the lower limit and the instructions.

- [x] 2.4 Add both kinds to the sequence test and run it.

- [x] 2.5 Update the documents and run the checks.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change research-finds-companies-and-templates`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 3.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 3.2 Run `pnpm openspec:overlap --change research-finds-companies-and-templates`, then sync the delta specs into the main specs.

- [ ] 3.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.
