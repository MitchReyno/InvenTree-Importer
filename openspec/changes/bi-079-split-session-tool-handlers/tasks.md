# Implementation and delivery tasks

## Plan context

- Change name: `bi-079-split-session-tool-handlers` (appears in every delivering branch and commit/PR subject).
- Related changes: `bi-053-module-public-surfaces` (owns the import cycle), `bi-077-move-agent-profiles-to-stage-inputs` and `bi-011-remove-unused-legacy-code` PR-G (land first), `bi-071-decide-fields-from-confidence`, `bi-072-notify-sessions-of-overrides`, `revalidate-stale-lots-in-session` and `bi-034-catch-version-skew-early` (ordering in the design).
- Artifacts: [proposal](proposal.md), [design](design.md); `skip_specs: true` (behaviour-preserving refactor).
- Reuse decision: move existing code by responsibility; no new dependency.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                                   | Prerequisites                                                                                        |
| ---- | ---------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1    | Refactor         | Session envelope, evidence delivery and image stage tools in their own modules           | BI-077 merged                                                                                        |
| 2    | Refactor         | Questions and previews in their own module                                               | Task 1; BI-011 PR-G (`/6` removal), BI-071 PR-B and `revalidate-stale-lots-in-session` PR-C merged        |
| 3    | Refactor         | Reliance checks in `processing/proposals/reliance.service.ts`; publication module; slim registry | Task 2; BI-072 PR-E and `revalidate-stale-lots-in-session` PR-D merged                       |
| 4    | Sync and archive | Change archived                                                                           | Every other PR merged                                                                                |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                | Prerequisites and merge order | Base, branch and subject                                                                                                                                       | Verification and merge gates                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | Session envelope, evidence delivery, image stage tools                                                                    | Task 1                  | Code none of the in-flight features plan to change; can land early          | BI-077 merged                 | Base `main`; branch `refactor/bi-079-split-session-tool-handlers-delivery`; subject `refactor(bi-079-split-session-tool-handlers): move evidence delivery and image tools out of the handlers` | Fast suite, typecheck, readability lint, format check, `pnpm test:obligations`; the task's integration and functional files locally; review; green CI    |
| PR-B   | Questions and previews                                                                                                    | Task 2                  | One tool's workflow, after the features that change `ask` have landed       | PR-A merged; task 2's prerequisites | Base `main`; branch `refactor/bi-079-split-session-tool-handlers-questions`; subject `refactor(bi-079-split-session-tool-handlers): move questions into their own module`              | As PR-A                                                                                                                                                      |
| PR-C   | Reliance service in Processing, publication module, registry, docs                                                        | Task 3                  | The boundary move, reviewed with its PG tests and the ownership map change   | PR-B merged; task 3's prerequisites | Base `main`; branch `refactor/bi-079-split-session-tool-handlers-reliance`; subject `refactor(bi-079-split-session-tool-handlers): decide proposal reliance in Processing`             | As PR-A, plus the ownership policy test, the reliance PG test and `pnpm docs:check`                                                                         |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 4                  | Closes the change once all delivered work has merged                        | Every other bundle merged     | Base `main`; branch `docs/bi-079-split-session-tool-handlers-archive`; subject `docs(bi-079-split-session-tool-handlers): sync specs and archive`                | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                 |

## 1. Session envelope, evidence delivery and image stage tools

- PR delivery: PR-A.

- Outcome: `session-envelope.service.ts`, `evidence-delivery.service.ts` and `image-stage-tools.service.ts` hold the code the design's module table gives them; `sessionTools` calls them; `session-worker-main.ts` imports `evidenceImageMode` from its new module.

- Scope and approach: verbatim moves (design, "Move code verbatim"). BI-077's photo delivery and release changes are in place before the move.

- Prerequisites: BI-077 merged.

- Acceptance: every test in the design's envelope, evidence delivery and image tool rows passes unchanged.

- TDD approach: characterization. Unit tests for the moved pure parts (image mode, budget arithmetic, the three plans), written first against today's functions and passing before and after the move; show one discriminates by changing one budget boundary, restoring from a backup.

- Verification: `pnpm test:intake:unit`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`; `pnpm db:intake test:files` on `src/agents/tools/handlers.service.evidence-bounds.integration.test.ts`, `src/agents/tools/session-photo-views.integration.test.ts`, `src/agents/tools/image-tools.service.functional.test.ts` and `tests/agents/image-tools.dispatcher.functional.test.ts`.

- Risks and decisions: none beyond the design's.

- [ ] 1.1 Confirm BI-077 has merged and re-measure the function groups against the design's table.

- [ ] 1.2 Write the unit tests for the pure parts on today's code.

- [ ] 1.3 Move the three groups, update imports, run the tests above.

- [ ] 1.4 Check the move with `git diff --color-moved`; run every check in the verification list and put the results on the PR.

## 2. Questions and previews

- PR delivery: PR-B.

- Outcome: `question-tools.service.ts` holds `ask`'s workflow: building, room and replacement checks, sealing and retention, figures and previews.

- Scope and approach: verbatim move after BI-071 PR-B (ask dedupe) and `revalidate-stale-lots-in-session` PR-C (`close_question`) have landed; `close_question` moves with the questions if it lives in this file by then.

- Prerequisites: task 1; BI-011 PR-G (`/6` removal), BI-071 PR-B and `revalidate-stale-lots-in-session` PR-C merged.

- Acceptance: the questions row's tests pass unchanged.

- TDD approach: characterization unit tests for `askOf` and `withConflictShown`, written first.

- Verification: as task 1, with `src/agents/tools/handlers.service.asks.integration.test.ts` and `tests/agents/question-figures.integration.test.ts`.

- Risks and decisions: Mitch decided to keep this order (proposal, open decisions); if a prerequisite is delayed, ask before reordering.

- [ ] 2.1 Confirm the prerequisites have merged and list what `ask` now spans.

- [ ] 2.2 Write the unit tests, move the code and run the questions row's tests.

- [ ] 2.3 Run every check in the verification list and put the results on the PR.

## 3. Reliance in Processing, publication module and registry

- PR delivery: PR-C.

- Outcome: `processing/proposals/reliance.service.ts` returns `RelianceRefusal | null` for the checks the design names; `publication.service.ts` holds the publication tools and maps a refusal to `refuse()` at today's point; `handlers.service.ts` is the registry only.

- Scope and approach: as the design's decisions. Move `selectReplacedNote` and `selectRemovedSources` into a Processing repository with their `table-ownership.json` entries. Update `agents/tools/README.md`, `processing/ARCHITECTURE.md`, `agents/stages.md` and `docs/tech-debt.md`.

- Prerequisites: task 2; BI-072 PR-E and `revalidate-stale-lots-in-session` PR-D merged.

- Acceptance: the publication row's tests pass unchanged; the reliance PG test covers each refusal reason and a passing control; the registry unit test lists today's tool names.

- TDD approach: characterization. Write the reliance PG test against the current publication path first (through `propose`), then point it at the service once moved; both must pass. Show one case discriminates by dropping one check, restoring from a backup.

- Verification: as task 1, plus `tests/db/table-ownership.policy.test.ts`, the publication row's integration files and `pnpm docs:check`.

- Risks and decisions: classify each borderline check by the design's rule and record any departure in `notes.md`.

- [ ] 3.1 Classify every publication check by the design's rule and list the moves.

- [ ] 3.2 Write the reliance PG test and the pure unit tests against today's path.

- [ ] 3.3 Move the reliance checks and their repository reads; map refusals in publication.

- [ ] 3.4 Move the publication tools; reduce `sessionTools` to the registry and add its unit test.

- [ ] 3.5 Update the docs named in the scope; run every check in the verification list and put the results on the PR.

## 4. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. It declares `skip_specs: true`, so there are no delta specs to sync. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-079-split-session-tool-handlers`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 4.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 4.2 Run `pnpm openspec:overlap --change bi-079-split-session-tool-handlers` (`skip_specs: true`: no delta specs to sync).

- [ ] 4.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
