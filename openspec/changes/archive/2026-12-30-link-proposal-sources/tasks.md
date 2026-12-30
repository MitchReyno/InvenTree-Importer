# Implementation and delivery tasks

## Plan context

- Change name: `link-proposal-sources`.
- Related changes: see [proposal.md](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md) and [design.md](design.md). `skip_specs: true`.
- Reuse decision: one table filled at publish by the existing TypeScript citation code. No new package.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                | Prerequisites         |
| ---- | ---------------- | -------------------------------------- | --------------------- |
| 1    | Maintenance      | Every published proposal has its links | None                  |
| 2    | Maintenance      | Every staleness query reads the links  | 1                     |
| 3    | Sync and archive | Change archived                        | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                              | Task/checklist coverage | Why this boundary is sensible                                                                          | Prerequisites and merge order | Base, branch and subject                                                                             | Verification and merge gates                                           |
| ------ | ---------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| PR-A   | The table, its migration and grants, `proposalLinks` and `addProposal` | Task 1                  | Nothing reads the table yet, so the definition is reviewed alone and compared with the SQL it replaces | None                          | Base `main`; subject `refactor(link-proposal-sources): record what each proposal rests on`           | Owning checks, independent review, CI green, development batches wiped |
| PR-B   | The queries moved onto the table                                       | Task 2                  | The risky half, and revertible alone                                                                   | PR-A                          | Base `main`; subject `refactor(link-proposal-sources): read proposal links in every staleness query` | Owning checks, independent review, CI green                            |
| PR-Z   | Archive the change                                                     | Task 3                  | Closes the change                                                                                      | PR-A and PR-B                 | Base `main`; subject `docs(link-proposal-sources): archive`                                          | Overlap check, strict validation, no unchecked box, CI green           |

Branch names follow the repository convention, or the branch a hosted session is assigned.

## 1. Record each proposal's links at publish

- PR delivery: PR-A.

- Outcome: publishing a proposal writes one row for each source it relies on, cites or marks.

- Scope and approach: a migration, `processing/schema.ts`, `processing/grants.ts`, `proposalLinks` in `processing/provenance.ts`, and `addProposal` in `processing/writes.service.ts` with its caller in `agents/tools/handlers.service.ts`.

- Prerequisites: None.

- Acceptance: the kinds and ids linked for a proposal of each schema are those today's SQL finds in its value; a repeated citation publishes and gives one link; a role that can't publish can't write links; `pnpm dev:wipe-batches` clears the links; the migration refuses while a proposal exists.

- TDD approach: RED with the unit test of `proposalLinks` and the agreement test, which fail because neither the function nor the table exists.

- Verification: `pnpm test`, `pnpm test:obligations`, and the new and affected PostgreSQL files one at a time. CI runs the full tiers.

- Risks and decisions: fixtures that insert proposals with SQL ([design.md](design.md#risks-and-open-decisions)).

- [x] 1.1 Confirm the source kinds, the places each schema names one, and every insert of a proposal against current `main`.

- [x] 1.2 RED: add the unit tests of `proposalLinks`, the check that fixtures fill every place in the contract, and the agreement test.

- [x] 1.3 GREEN: add the migration, schema, grants, `proposalLinks` and the combined insert. Have `handlers.service.ts` use the same marking source.

- [x] 1.4 Move `research-datasheet.ts` to the shared insert, and stop the `0111` migration test at the new migration.

- [x] 1.5 Update `intake-server/src/processing/ARCHITECTURE.md` where it describes what a proposal keeps, and the ownership map.

- [x] 1.6 Run the owning checks and the migration on an empty and on a refused database.

## 2. Read the links in every staleness query

- PR delivery: PR-B.

- Outcome: no query takes a proposal's sources out of JSON.

- Scope and approach: `processing/proposal-links.repository.ts` with the two walks, and the queries in [proposal.md](proposal.md#current-behavior-and-evidence).

- Prerequisites: PR-A merged.

- Acceptance: every existing integration test of these queries passes unchanged; a search finds no `relies_on->'sources'` or `$.**.sources` in `intake-server/src` outside test files, which keep checking the sealed value on their own.

- TDD approach: the behavior must not change, so characterization tests come first. Each missing case in [design.md](design.md#verification-strategy) is added and passes on the old SQL before its query moves.

- Verification: as task 1, with the PostgreSQL file of each moved query, and the `processing-rework` flow test.

- Risks and decisions: unit fakes that match queries by their SQL text ([design.md](design.md#verification-strategy)).

- [x] 2.1 List the queries again on current `main`, with the relations and stale rule of each.

- [x] 2.2 Add the missing characterization cases and run them on the old SQL.

- [x] 2.3 Add the two walks and move the six queries that walk.

- [x] 2.4 Move the queries that match one source kind.

- [x] 2.5 Remove the replaced SQL and the agreement test, and confirm the search finds nothing.

- [x] 2.6 Compare the plans of `failingSql` and `selectProposalsBuiltOn` before and after on a batch of 33 lots.

- [x] 2.7 Run the owning checks.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. There are no delta specs.

- Prerequisites: every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change link-proposal-sources`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup.

- [x] 3.1 Reconcile `tasks.md` so every box outside this task is checked.

- [x] 3.2 Run `pnpm openspec:overlap --change link-proposal-sources`.

- [x] 3.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`. The change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur.
