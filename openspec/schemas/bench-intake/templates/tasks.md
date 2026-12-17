# Implementation and delivery tasks

<!-- Authoring rules: `openspec/schemas/bench-intake/guides/planning.md#task-slicing-tdd-and-pr-delivery-map`. Replace illustrative descriptions with this change's actual plan. Keep the final sync-and-archive task and its post-merge cleanup pointer; never add a checkbox for removing worktrees or local branches. -->

## Plan context

- Change name: `<change-name>` (appears in every delivering branch and commit/PR subject).
- Linked items: Link applicable BI entries in `docs/PLANNED_FUNCTIONALITY.md`, or state `None` with a reason.
- Artifacts: Link `proposal.md`, `design.md` and applicable delta specs or `skip_specs: true`.
- Reuse decision: State the chosen package/reuse direction briefly.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                   | Outcome                          | Prerequisites              |
| ---- | ---------------------- | -------------------------------- | -------------------------- |
| 1    | Replace with work type | Concrete verifiable outcome      | None or actual predecessor |
| 2    | Sync and archive       | Specs synced and change archived | Every other PR merged      |

## PR delivery map

<!-- Assign each whole top-level task to exactly one PR; never split subtasks across PRs. Keep PR-Z as the final row. -->

| Bundle | Outcome and included work                                                                                                 | Task/checklist coverage     | Why this boundary is sensible                        | Prerequisites and merge order | Base, branch and subject                                                                                | Verification and merge gates                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Concrete reviewable deliverable                                                                                           | Covered task IDs            | Rationale for this boundary                          | Actual prerequisites or None  | Base `main`; branch `<type>/<change-name>-<suffix>`; subject `<type>(<change-name>): <summary>`         | Required checks, review and merge gates                                                                                     |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | Final sync-and-archive task | Closes the change once all delivered work has merged | Every other bundle merged     | Base `main`; branch `docs/<change-name>-archive`; subject `docs(<change-name>): sync specs and archive` | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. First scoped outcome

- PR delivery: PR-A.

- Outcome: Describe what this task delivers and why it is needed.

- Scope and approach: Affected files/areas, existing patterns and relevant design/reuse decisions.

- Prerequisites: Actual dependencies or `None`.

- Acceptance: Observable outcomes or requirement scenarios, including adverse cases.

- TDD approach: Baseline and expected failing regression (RED), or justified alternative verification strategy.

- Verification: Concrete owning commands, expected evidence and any manual or environment limits. Name the flow test when the task builds or changes a core flow, and the register entry when it makes a new one.

- Risks and decisions: Relevant uncertainty or `None`.

- [ ] 1.1 Confirm current source, contracts, prerequisites and selected approach.

- [ ] 1.2 RED: add and run the scoped failing regression, or perform the documented alternative verification step.
  - [ ] 1.2.1 Optional meaningful substep; remove if not needed.

- [ ] 1.3 GREEN: implement the scoped outcome and run its checks.

- [ ] 1.4 Refactor within scope where useful and verify affected surrounding contracts.

- [ ] 1.5 Verify acceptance, relevant failure cases and required owning checks before marking this task complete.

## 2. Sync specs and archive

<!-- Keep this task as the last task in every change, renumbered to match the plan. -->

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change <change-name>`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 2.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 2.2 Run `pnpm openspec:overlap --change <change-name>`, then sync the delta specs into the main specs (`skip_specs: true` changes have none).

- [ ] 2.3 Record final open items in `notes.md`, archive the change and update any functionality index links to the archived path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-index-updates` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
