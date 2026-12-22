# Implementation and delivery tasks

## Plan context

- Change name: `bi-080-split-session-turn-and-worker-start` (appears in every delivering branch and commit/PR subject).
- Related changes: `bi-031-explicit-agent-turn-state` (owns the rest of the turn), `bi-077-move-agent-profiles-to-stage-inputs` (its bridge PR before task 1, its cutover PR before task 2), `bi-079-split-session-tool-handlers` (shares the `evidenceImageMode` import), `bi-054-read-config-at-the-edges` (separate).
- Artifacts: [proposal](proposal.md), [design](design.md); `skip_specs: true` (behaviour-preserving refactor).
- Reuse decision: extract the claim and the first configuration block only; the wider split was dropped (design).

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                              | Prerequisites               |
| ---- | ---------------- | ---------------------------------------------------- | --------------------------- |
| 1    | Refactor         | The claim and its bounded wait are a named step      | BI-077's bridge PR merged   |
| 2    | Refactor         | `readSessionWorkerConfig(env)` parses the first block | BI-077's cutover PR merged  |
| 3    | Sync and archive | Change archived                                      | Every other PR merged       |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| ------ | ------------------------- | ----------------------- | ----------------------------- | ----------------------------- | ------------------------ | ---------------------------- |
| PR-A | The claim step | Task 1 | One self-contained stage with its own tests | BI-077's bridge PR merged | Base `main`; branch `refactor/bi-080-split-session-turn-and-worker-start-claim`; subject `refactor(bi-080-split-session-turn-and-worker-start): claim a session turn in its own step` | Fast suite, typecheck, readability lint, format check, `pnpm test:obligations`; the claim's integration files locally; review; green CI |
| PR-B | Worker configuration | Task 2 | Independent file and tests; either order with PR-A | BI-077's cutover PR merged | Base `main`; branch `refactor/bi-080-split-session-turn-and-worker-start-config`; subject `refactor(bi-080-split-session-turn-and-worker-start): read the session worker's configuration in one place` | As PR-A, plus `tests/agents/session-worker.functional.test.ts` locally and `pnpm docs:check` |
| PR-Z | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Task 3 | Closes the change once all delivered work has merged | Every other bundle merged | Base `main`; branch `docs/bi-080-split-session-turn-and-worker-start-archive`; subject `docs(bi-080-split-session-turn-and-worker-start): sync specs and archive` | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. The claim step

- PR delivery: PR-A.

- Outcome: `turn/turn-claim.ts` holds `claimSessionTurn` and `awaitSessionTurn`. `runSessionTurn` calls the wait where the claim ran and keeps its outcome mapping.

- Scope and approach: verbatim moves with the inputs the design's A lists as parameters; register `turn-claim.ts` in `testedBy` (design E).

- Prerequisites: BI-077's bridge PR merged.

- Acceptance: the claim tests in the design pass unchanged; `turn-claim.test.ts` covers the wait's three outcomes; every throw in B still reaches the caller.

- TDD approach: characterization. Write `turn-claim.test.ts` first against the extracted wait with a fake claim; show it discriminates by changing the limit comparison, then restore it from a backup.

- Verification:
  - `pnpm test:intake:unit`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format:check` and `pnpm test:obligations`.
  - `pnpm db:intake test:files` on the design's claim and wait files.

- Risks and decisions: re-trace A to D first; record any change in `notes.md`.

- [ ] 1.1 Confirm BI-077's bridge PR has merged; re-trace the claim's inputs, throws and position.

- [ ] 1.2 Write `turn-claim.test.ts`; move the claim and wait; add the `testedBy` entry.

- [ ] 1.3 Run every check in the verification list and put the results on the PR.

## 2. Worker configuration

- PR delivery: PR-B.

- Outcome: `worker-config.ts` holds `readSessionWorkerConfig(env)` and `vmBridgeConfiguration`; `main` calls it after `rawOutputEvents.enable()` and before the first pool.

- Scope and approach: verbatim move of lines 184–200; later reads stay (design D). Update `docs/tech-debt.md`'s entry.

- Prerequisites: BI-077's cutover PR merged.

- Acceptance: `tests/agents/session-worker.functional.test.ts` passes unchanged; `worker-config.test.ts` covers each refusal beside a valid control.

- TDD approach: write `worker-config.test.ts` against the extracted function first, with hand-written expected values.

- Verification: as task 1, plus `tests/agents/session-worker.functional.test.ts` and `pnpm docs:check`.

- Risks and decisions: none beyond the design's.

- [ ] 2.1 Confirm BI-077's cutover PR has merged; re-trace lines 182–204.

- [ ] 2.2 Write `worker-config.test.ts`; move the block.

- [ ] 2.3 Run every check in the verification list and put the results on the PR.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every `tasks.md` box is checked and the change is moved to `openspec/changes/archive/`. It declares `skip_specs: true`, so there are no delta specs to sync. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-080-split-session-turn-and-worker-start`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 3.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 3.2 Run `pnpm openspec:overlap --change bi-080-split-session-turn-and-worker-start` (`skip_specs: true`: no delta specs to sync).

- [ ] 3.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
