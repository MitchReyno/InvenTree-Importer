# Implementation and delivery tasks

## Plan context

- Change name: `keep-hidden-same-item-marks`.
- Artifacts: [proposal](proposal.md), [design](design.md) and the delta spec under `specs/`.
- Reuse decision: the page's comparison of a region's lot and group, shared through contracts.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`.

## Task map and dependencies

| Task | Type             | Outcome                                | Prerequisites |
| ---- | ---------------- | -------------------------------------- | ------------- |
| 1    | Behaviour        | No mark changes or ends unseen (#1711) | None          |
| 2    | Behaviour        | The Map's alert ends (#1712)           | None          |
| 3    | Sync and archive | Specs synced and change archived       | PR-A merged   |

## PR delivery map

| Bundle | Outcome and included work               | Task/checklist coverage | Why this boundary is sensible                | Prerequisites and merge order | Base, branch and subject                                                                                                                       | Verification and merge gates                         |
| ------ | --------------------------------------- | ----------------------- | -------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| PR-A   | #1711 and #1712                         | Tasks 1 and 2           | Both change the Map's move and mark commands | None                          | Base `main`; branch `fix/keep-hidden-same-item-marks`; subject `fix(keep-hidden-same-item-marks): keep the marks of regions on deleted photos` | Checks in tasks 1 and 2, exact-head review, CI green |
| PR-Z   | Sync delta specs and archive the change | Task 3                  | Closes the change once the work has merged   | PR-A merged                   | Base `main`; branch `docs/keep-hidden-same-item-marks-archive`; subject `docs(keep-hidden-same-item-marks): sync specs and archive`            | Overlap check, strict validation, CI green           |

## 1. Keep marks the operator can't see

- PR delivery: PR-A.

- Outcome: hidden regions stay with their group's head, and a move or mark made on an outdated group is refused.

- Scope and approach: `contracts/src/capture.ts`, `intake-server/src/capture/` and the region commands in `frontend/src`, as DR-1 to DR-6 and DR-8 say.

- Prerequisites: None.

- Acceptance: the scenarios of "A same-item mark outlasts its photo" and "A changed region is not moved or marked".

- TDD approach: the issue's sequences first, which fail on `main`.

- Verification: unit, contract and page tests, the PostgreSQL files that move or mark, and both seeded tests.

- Risks and decisions: see the design.

- [x] 1.1 Reproduce the one-operator and two-client sequences in failing tests.

- [x] 1.2 Keep hidden regions with the head in every operator command, and show the head.

- [x] 1.3 Require what was shown, refuse when it changed, and raise the client level.

- [x] 1.4 Send it from the page, and say and read again after the refusal.

- [x] 1.5 Add the seeded two-client test, and bring the page's up to the new rules.

- [x] 1.6 Update the Capture guide and remove the TODO for #1711.

- [x] 1.7 Say which mark a move ends, at every control that moves a region.

- [x] 1.8 Take what a command sends as shown, what it says and the names it uses from one hook, and refuse any other reader.

## 2. End the Map's alert once the change shows

- PR delivery: PR-A.

- Outcome: the alert goes when the batch shows what the command asked for.

- Scope and approach: `frontend/src/components/review/ReviewMapStage.tsx`, as DR-7 says.

- Prerequisites: None.

- Acceptance: the "A Map alert ends once its change shows" scenarios.

- TDD approach: a move and a mark whose answers are lost, which fail on `main`.

- Verification: `ReviewMapStage` tests.

- Risks and decisions: None.

- [x] 2.1 Clear the alert for a move, a mark and a removed mark.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: delta specs are merged into the main specs and the change is archived.

- Prerequisites: PR-A has merged.

- Verification: `pnpm openspec:overlap --change keep-hidden-same-item-marks`, strict validation and no unchecked box.

- [x] 3.1 Reconcile `tasks.md` so every box outside this task is checked.

- [x] 3.2 Run the overlap check, then sync the delta specs into the main specs.

- [x] 3.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`.
