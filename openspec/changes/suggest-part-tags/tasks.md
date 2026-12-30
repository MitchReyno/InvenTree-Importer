# Implementation and delivery tasks

## Plan context

- Change name: `suggest-part-tags` (appears in every delivering branch and commit/PR subject).
- Related changes: see [the proposal](proposal.md#change-identity-and-linked-items). Fixes #1042.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the deltas for [`processing-agent-sessions`](specs/processing-agent-sessions/spec.md), [`capture-inference-preferences`](specs/capture-inference-preferences/spec.md) and [`review-records`](specs/review-records/spec.md).
- Reuse decision: extend the catalogue lookup, Research's output and Records' proposed values.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                    | Prerequisites         |
| ---- | ---------------- | ---------------------------------------------------------- | --------------------- |
| 1    | Contract, server | With Auto on, Research can search and suggest tags         | None                  |
| 2    | Contract, UI     | Records shows the suggestions and the operator can add one | 1                     |
| 3    | Sync and archive | Specs synced and change archived                           | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                 | Prerequisites and merge order | Base, branch and subject                                                                                           | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | This plan, the suggestions and their review. `Fixes #1042`                                                                | 1, 2                    | Neither half is any use alone, and the UI is small beside the server's checks | None                          | Base `main`; branch `feat/suggest-part-tags`; subject `feat(suggest-part-tags): suggest Part tags when Auto is on` | The named test files locally, contracts, types, lint; review; CI green                                                      |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 3                       | Closes the change once all delivered work has merged                          | Every other bundle merged     | Base `main`; branch `docs/suggest-part-tags-archive`; subject `docs(suggest-part-tags): sync specs and archive`    | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. Research suggests tags

- PR delivery: PR-A.

- Outcome: with Auto on, a Research session sees InvenTree's tags and publishes suggestions with their sources. With Auto off it sees and can publish nothing about tags.

- Scope and approach: design D1 to D4 and D6. The contract; the lookup's new kind and migration; `read_tags`; the offered tools, schema and opening; the refusals and checks; the citations; the fake's tag list; the synthetic session.

- Prerequisites: none.

- Acceptance: the `processing-agent-sessions` delta's scenarios.

- TDD approach: unit tests for the contract, offer, refusals, checks and citations, then the exchange and sequence tests, each failing first.

- Verification: `pnpm contracts:check`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:tests`, the touched unit files, and `pnpm db:intake test:files` for the exchange, sequence, tool list, grants and fake files. Flow test: `processing-stages` through `serve.service.integration.test.ts`.

- Risks and decisions: the migration number and read level are chosen again before merging, since #1645 also adds both.

- [x] 1.1 Confirm the readers of `research/1`, of the lookup's kinds and of a proposal's stored check.

- [x] 1.2 RED: add the tests above and see them fail.

- [x] 1.3 GREEN: the contract, migration, lookup, tool, offer, refusals, checks and citations.

- [x] 1.4 Add tags and changes of Auto to the sequence test and run it.

- [x] 1.5 Update the stage, tool and fixture documents and run the checks above.

## 2. Records offers the suggestions

- PR delivery: PR-A.

- Outcome: the operator sees each suggested tag with its evidence and whether it is new, and adds one or all.

- Scope and approach: design D5. The Part's candidates and tag origin in contracts, in place of the unused tags reader (#1447); the proposed value's row and **Add all**; Research's output in Processing; the read level.

- Prerequisites: task 1.

- Acceptance: the `review-records` and `capture-inference-preferences` deltas' scenarios.

- TDD approach: contract tests for each scenario, then the component tests, each failing first.

- Verification: the touched contract and frontend test files, frontend typecheck, lint and build, and before and after screenshots from the mock. Flow test: `capture-proposed-values`.

- Risks and decisions: none.

- [x] 2.1 RED: add the tests above and see them fail.

- [x] 2.2 GREEN: the candidates, origin, read level and UI.

- [x] 2.3 Say in the Auto checkbox's help text that finished Parts need Start fresh, update the owning documents, and run the checks above.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change suggest-part-tags`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 3.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 3.2 Run `pnpm openspec:overlap --change suggest-part-tags`, then sync the delta specs into the main specs.

- [ ] 3.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
