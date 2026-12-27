# Implementation and delivery tasks

## Plan context

- Change name: `bi-079-split-session-tool-handlers` (appears in every delivering branch and commit/PR subject).
- Related changes: `bi-053-module-public-surfaces` (owns the import cycle), `bi-011-remove-unused-legacy-code` PR-G (before PR-B), `bi-031-explicit-agent-turn-state` (its task 9 shares the `evidenceImageMode` import), `bi-071-decide-fields-from-confidence`, `bi-072-notify-sessions-of-overrides`, `revalidate-stale-lots-in-session` and `bi-034-catch-version-skew-early` (ordering in the design).
- Artifacts: [proposal](proposal.md), [design](design.md); `skip_specs: true` (behaviour-preserving refactor).
- Reuse decision: move existing helpers into layered modules beside the registry; no new dependency. The Processing move was dropped (design).

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                                                 | Prerequisites                                                                       |
| ---- | ---------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 1    | Refactor         | Context, evidence scope, envelope, messages, image delivery and image stage tools moved | None                                                                                |
| 2    | Refactor         | Questions and previews moved                                                            | Task 1; BI-011 PR-G, BI-071 PR-B and `revalidate-stale-lots-in-session` PR-C merged |
| 3    | Refactor         | Publication checks moved; the registry keeps only orchestration                         | Task 2; BI-072 PR-E and `revalidate-stale-lots-in-session` PR-D merged              |
| 4    | Sync and archive | Change archived                                                                         | Every other PR merged                                                               |

## PR delivery map

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                   | Prerequisites and merge order       | Base, branch and subject                                                                                                                                                                            | Verification and merge gates                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Layers 0 to 4 for images (design, target modules)                                                                         | Task 1                  | Every lower layer moves before its consumers; no pending change edits this code | None                                | Base `main`; branch `refactor/bi-079-split-session-tool-handlers-layers`; subject `refactor(bi-079-split-session-tool-handlers): move the shared tool helpers and image tools into layered modules` | Fast suite, typecheck, readability lint, format check, `pnpm test:obligations`; the task's integration and functional files locally; review; green CI |
| PR-B   | Questions and previews                                                                                                    | Task 2                  | One tool's workflow, after the features that change `ask`                       | PR-A merged; task 2's prerequisites | Base `main`; branch `refactor/bi-079-split-session-tool-handlers-questions`; subject `refactor(bi-079-split-session-tool-handlers): move questions into their own module`                           | As PR-A                                                                                                                                               |
| PR-C   | Publication checks, docs                                                                                                  | Task 3                  | The largest group, after the features that change publication                   | PR-B merged; task 3's prerequisites | Base `main`; branch `refactor/bi-079-split-session-tool-handlers-publication`; subject `refactor(bi-079-split-session-tool-handlers): move proposal checks into a publication module`               | As PR-A, plus `pnpm docs:check`                                                                                                                       |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 4                  | Closes the change once all delivered work has merged                            | Every other bundle merged           | Base `main`; branch `docs/bi-079-split-session-tool-handlers-archive`; subject `docs(bi-079-split-session-tool-handlers): sync specs and archive`                                                   | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                           |

## 1. Shared layers and image tools

- PR delivery: PR-A.

- Outcome: layers 0 to 3 and `image-stage-tools.service.ts` exist as the design describes. `sessionTools`, `tools/server.ts`, `session-worker-main.ts` and the external importers import from them, with no re-export left in `handlers.service.ts`.

- Scope and approach:
  - Make verbatim moves, lowest layer first. No moved module imports `handlers.service.ts` or a sibling in its layer.
  - The `/7` comparisons in this code (six at `765e9c8a`) move unchanged; the derivation lists them for BI-011 PR-G.
  - Register `testedBy` only for obligations the new files owe.

- Prerequisites: none.

- Acceptance: the suites the derivation lists pass unchanged, including those the design names for the invariants; `pnpm test:obligations` passes.

- TDD approach: characterization. Write unit tests for the moved pure logic against today's functions first; they pass before and after the move. Show one discriminates by changing one budget boundary, then restore it from a backup.

- Verification: `pnpm test:intake:unit`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`, and the derived files through `pnpm db:intake test:files`.

- Risks and decisions: BI-031's task 9 touches the `evidenceImageMode` import, which PR-A has moved, so task 9 rebases.

- [x] 1.1 Derive, with the tools in the design's "Derived, not planned", every declaration this PR moves with its callers, callees and placement, the import graph after a trial move, the external importers, the obligations, the `/7` comparisons and the suites that reach the moved code. Record them in `notes.md`, compare them with the design's invariants, and record any departure. Stop and return to design on any stop condition there.

- [x] 1.2 Write the unit tests for the pure logic on today's code.

- [x] 1.3 Move the layers in order, update every importer, and run the tests.

- [ ] 1.4 Check the move with `git diff --color-moved`; run every check in the verification list and put the results on the PR.

## 2. Questions and previews

- PR delivery: PR-B.

- Outcome: `question-tools.service.ts` holds `ask`'s helpers and previews, and `close_question`'s if they live in this file by then.

- Scope and approach: verbatim move after the prerequisite features land.

- Prerequisites: task 1; BI-011 PR-G, BI-071 PR-B and `revalidate-stale-lots-in-session` PR-C merged.

- Acceptance: the derived suites pass unchanged, including `src/agents/tools/handlers.service.figure-previews.integration.test.ts`.

- TDD approach: characterization unit tests for the pure question logic, written first.

- Verification: as task 1.

- Risks and decisions: Mitch decided to keep this order; if a prerequisite is delayed, ask before reordering.

- [ ] 2.1 Confirm the prerequisites have merged. Derive, with the tools in the design's "Derived, not planned", every declaration this PR moves with its callers, callees and placement, the import graph after a trial move, the external importers, the obligations, the `/7` comparisons and the suites that reach the moved code. Record them in `notes.md`, compare them with the design's invariants, and record any departure. Stop and return to design on any stop condition there.

- [ ] 2.2 Write the unit tests, move the code and run the derived suites.

- [ ] 2.3 Run every check in the verification list and put the results on the PR.

## 3. Publication checks

- PR delivery: PR-C.

- Outcome: `publication.service.ts` holds every proposal check and write helper. Each check keeps throwing `ToolRefusal` with its issue list. `handlers.service.ts` keeps `sessionTools` and its orchestration only.

- Scope and approach: verbatim moves. Update `agents/tools/README.md` and `agents/stages.md` where they name moved functions. The change clears [#1191](https://github.com/MitchReyno/InvenTree-Importer/issues/1191).

- Prerequisites: task 2; BI-072 PR-E and `revalidate-stale-lots-in-session` PR-D merged.

- Acceptance: the derived suites pass unchanged, including the issue-list assertions the design names. The new unit tests assert each refusal's full issue list.

- TDD approach: characterization unit tests for the pure checks, written first against today's functions.

- Verification: as task 1, plus `pnpm docs:check`.

- Risks and decisions: none beyond the design's.

- [ ] 3.1 Confirm the prerequisites have merged. Derive, with the tools in the design's "Derived, not planned", every declaration this PR moves with its callers, callees and placement, the import graph after a trial move, the external importers, the obligations, the `/7` comparisons and the suites that reach the moved code. Record them in `notes.md`, compare them with the design's invariants, and record any departure. Stop and return to design on any stop condition there.

- [ ] 3.2 Write the unit tests; move the publication helpers.

- [ ] 3.3 Update the docs named in the scope; run every check in the verification list and put the results on the PR.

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
