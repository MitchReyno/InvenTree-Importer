# Implementation and delivery tasks

## Plan context

- Change name: `bi-087-search-inventree-categories` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items). Planned fix for #1407.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the deltas under [specs/](specs/) for `capture-reference-selection`, `capture-records`, `inventory-target-protection`, `processing-agent-sessions` and `review-records`.
- Reuse decision: no package. The location and supplier search is extended to categories, and the web process serves Research's lookups with it.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                       | Outcome                                                                     | Prerequisites         |
| ---- | -------------------------- | --------------------------------------------------------------------------- | --------------------- |
| 1    | Contract, server, frontend | Every category picker searches InvenTree                                    | None                  |
| 2    | Contract, server, frontend | Research searches InvenTree's categories, and Review shows an unchecked one | 1                     |
| 3    | Manual check               | A Research run on the real VM agents searches before it proposes            | 2; Mitch's go-ahead   |
| 4    | Sync and archive           | Specs synced and change archived                                            | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                             | Prerequisites and merge order | Base, branch and subject                                                                                                                                               | Verification and merge gates                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Category search, the observation's path and the picker in its six places. `Planned fix for #1407`                         | 1                       | Unblocks the operator by itself, and task 2 needs its search and path     | This plan merged              | Base `main`; branch `feat/bi-087-search-inventree-categories-picker`; subject `feat(bi-087-search-inventree-categories): search InvenTree from every category picker`  | `pnpm test`, frontend checks, the named files locally, demo video, review, full tiers in CI                                           |
| PR-B   | Research's lookup, its instructions, the mark and where it shows. `Fixes #1407`                                           | 2                       | The lookup, its text and its mark are one behaviour; none is useful alone | PR-A merged                   | Base `main`; branch `feat/bi-087-search-inventree-categories-research`; subject `feat(bi-087-search-inventree-categories): let Research search InvenTree's categories` | `pnpm test`, frontend checks, the named files locally, the sequence test at `TEST_PROFILE=deep`, demo video, review, full tiers in CI |
| PR-C   | The live check, and any wording it calls for                                                                              | 3                       | Needs a real VM run, so it must not hold the fix                          | PR-B merged                   | Base `main`; branch `docs/bi-087-search-inventree-categories-vm-check`; subject `docs(bi-087-search-inventree-categories): record the live Research check`             | Evidence on the PR, review, CI green                                                                                                  |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 4                       | Closes the change once all delivered work has merged                      | Every other bundle merged     | Base `main`; branch `docs/bi-087-search-inventree-categories-archive`; subject `docs(bi-087-search-inventree-categories): sync specs and archive`                      | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge           |

## 1. Every category picker searches InvenTree

- PR delivery: PR-A.

- Outcome: the operator finds a category by name, path or ID from any picker, in a new batch too.

- Scope and approach: design D1 to D3. `contracts/src/catalogue.ts` and `capture.ts`; `inventory/transport.ts`; `capture/catalogue.ts`, `read.ts`, `routes.ts`, `observations.repository.ts` and a migration for the path and `structural`; the category list in the InvenTree fakes; a `CategoryPicker` used in the six places design D2 names. Remove `ReadCategory` and the frontend's two TODOs for #1407.

- Prerequisites: this plan merged.

- Acceptance: the deltas for `capture-reference-selection`, `capture-records` and `inventory-target-protection`.

- TDD approach: RED cases for the list path and its refusals; a category page decoded with its path and `structural`, and each malformed row refused; the routes answering `category`; an observation keeping its path and kind, and a change of either leaving a preparation alone; the picker finding a category in an empty batch, telling two with one name apart, keeping the earlier choice when a read fails or is overtaken, and refusing a parent-only category for a Part, found by search or already in the batch. They fail because `category` is not a catalogue model and the pickers list only what the batch holds.

- Verification: `pnpm test`, `pnpm contracts:check`, `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:readability`, `pnpm build`, and `pnpm db:intake test:files` for the catalogue and preparation files. Flow tests: `capture-references` and `target-protection` through `capture-catalogue.integration.test.ts`.

- Risks and decisions: other open PRs add migrations, so take the next number at merge.

- [x] 1.1 Confirm the current picker call sites, and every reader of `CatalogueModel`, `CatalogueRecord` and the observation's row.

- [x] 1.2 RED: add the cases above and see them fail.

- [x] 1.3 GREEN: add the category model, the list read, the path and the fakes' tree-wide list.

- [x] 1.4 GREEN: add `CategoryPicker`, use it in all six places, and remove `ReadCategory`.

- [x] 1.5 Update the documents that describe the pickers and the observation, record the demo, and run the checks above.

## 2. Research searches InvenTree's categories

- PR delivery: PR-B.

- Outcome: Research finds and cites existing categories in a new batch, carries on when InvenTree is unreachable, and Review says when a new category wasn't checked.

- Scope and approach: design D4 to D7. `read_vocabulary`'s arguments and result; the lookup's repository, worker side and web loop under `agents/`, with grants and table ownership; the covering rule; the mark on `processing_proposal`, the Processing read, Records' projection and both pages; the pack and guide migration with its digests and the host text parity. Remove the last TODO for #1407.

- Prerequisites: task 1 merged.

- Acceptance: the deltas for `processing-agent-sessions` and `review-records`.

- TDD approach: RED cases for a new batch whose Research session finds, reads and cites an existing category; one with InvenTree unreachable, one with no web process, and one answered late; the lookup limit and the operator's room; no lock held during a wait; the covering rule's table; each mark reaching the three places D6 names, a held parent-only category absent from Research's brief and vocabulary and looked up again by ID, and an older row showing none; the pack text and digests. They fail because `read_vocabulary` reads only the batch and nothing records a check. Then the seeded sequence test in the design.

- Verification: as task 1, with the exchange, grants, stage tool, stage policy and Processing read files, and the sequence test at `TEST_PROFILE=deep`. Flow test: `processing-stages` gains the exchange test in `tooling/test-obligations/register.json`.

- Risks and decisions: BI-072 also edits the packs, so work the digests out again after merging `main`.

- [x] 2.1 Confirm the callers of `readVocabulary` and `addProposal`, what a pack change requires, and which tests pin the digests.

- [x] 2.2 RED: add the cases above and see them fail.

- [x] 2.3 GREEN: add the contract, the table and grants, the worker's side and the web loop.

- [x] 2.4 GREEN: record the mark and show it in Review and Processing.

- [x] 2.5 GREEN: change Research's pack, guide and tool description for both profiles.

- [x] 2.6 Add the sequence test and run it at `TEST_PROFILE=deep`.

- [x] 2.7 Update the tool, stage and architecture documents, record the demo, and run the checks above.

## 3. Check the instructions on the real agents

- PR delivery: PR-C.

- Outcome: evidence that a real Research session searches InvenTree before it proposes a category, and cites the one it finds.

- Scope and approach: one small test batch on the VM agents, with a read-only InvenTree target that holds a fitting category. Fix the wording if the session proposes a duplicate.

- Prerequisites: task 2 merged, and Mitch's go-ahead for the run.

- Acceptance: the session's history shows a category search before its `research/1`, which cites an existing category.

- Verification: manual, because instructions can't be proved with a scripted agent. Attach the evidence to the PR.

- Risks and decisions: one run shows it can work, not that every run will.

- [x] 3.1 Run the batch once Mitch has approved it, and record what Research searched, cited and proposed.

- [x] 3.2 Fix any wording the run calls for, or record that none is needed.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-087-search-inventree-categories`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 4.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [x] 4.2 Run `pnpm openspec:overlap --change bi-087-search-inventree-categories`, then sync the delta specs into the main specs, and add `list_categories` to the read allowlist requirement.

- [x] 4.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
