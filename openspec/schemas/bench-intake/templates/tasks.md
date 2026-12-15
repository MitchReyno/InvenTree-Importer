# Implementation and delivery tasks

## Plan context

Link the proposal, design assessment, reuse/dependency recommendation and relevant specs or declared spec opt-out. Record the canonical short descriptive kebab-case change name and link applicable BI index entries. All delivering branches and commit/PR subjects include that exact name; the repository index owns current item metadata.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its corresponding completed work. Stage the `tasks.md` update in the same commit as that work; do not defer it to a later bookkeeping commit. Keep incomplete actions and parents with unfinished required subtasks unchecked. Review, publication, CI and merge actions remain pending until the actual event occurs; record them only afterward, before committing their evidence updates. The one later correction allowed is in the final sync-and-archive PR, which checks lines whose actions were done but left unticked.

## Task map and dependencies

Break the change into multiple coherent tasks with meaningful verifiable outcomes. List each task's type, actual prerequisites and acceptance references, and choose reviewable PR boundaries. Independent tasks need no artificial predecessor. A genuinely trivial change may explain why one implementation task is enough. Include necessary technical, investigation, migration, configuration, documentation or test-only work explicitly. A schema migration for a new stored shape is included. A backfill of pre-change rows is not, until real batches exist; [AGENTS.md](../../../../AGENTS.md#database-contents) states that rule.

## PR delivery map

A change delivers its work in one or several delivery PRs, followed by the PR-Z sync-and-archive PR. Define the actual bundles and explain their boundaries; a PR can bundle multiple top-level tasks. Decide based on coherent outcomes, compatibility, dependencies, rollout/migration risk, verification and reviewer context rather than a fixed task count or line quota.

Each top-level task belongs wholly to exactly one PR; never split its subtasks or checklist work across PRs. A PR may include one or several whole top-level tasks. If a task is too broad for a sensible PR, refine it into meaningful top-level tasks before assigning bundles.

| Bundle | Outcome and included work                                                                                  | Task/checklist coverage                           | Why this boundary is sensible                           | Prerequisites and merge order      | Base, branch and subject                                                                                                       | Verification and merge gates                                                                                                                                       |
| ------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | Replace with a concrete reviewable deliverable                                                             | Identify the covered task IDs and work            | Explain why this work belongs together                  | State actual prerequisites or None | Include the canonical change name in branch and subject                                                                        | Define the required evidence and conditions                                                                                                                        |
| PR-Z   | Sync the delta specs into the main specs, archive the change. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then. | The final sync-and-archive task (name its number) | It closes the change once its delivered work has merged | Every other bundle merged          | Base: the trunk the change targets; branch `docs/<change-name>-archive`; subject `docs(<change-name>): sync specs and archive` | Overlap check, strict validation, no unchecked box in the pull request head's `tasks.md`, after this pull request merges into `main`, its worktrees and local branches are removed and the change is fully archived, review, CI green |

Every change ends with the sync-and-archive bundle. Keep its row as the last entry in the map.

Map all planned work without unexplained gaps or duplicate ownership. Update the map if discoveries change a boundary. Use stable bundle keys before PR numbers exist; add the actual GitHub reference when published. Do not invent multiple bundles merely to populate this table.

## 1. First scoped outcome

- PR delivery: Identify the delivery-map entry for this task.

- Outcome: Describe what this task delivers and why it is needed.

- Scope and approach: Identify affected areas/files, existing patterns and the relevant design or reuse decision. Explain the work without prescribing line-by-line code.

- Prerequisites: Name actual dependencies, None after assessment, or the specific unresolved blocker.

- Acceptance: Link observable outcomes or requirement scenarios, including relevant adverse cases.

- TDD approach: For behavioral work, define the baseline and regression expected to fail before implementation. For a justified alternative, state why and how verification establishes the contract.

- Verification: Give concrete owning commands, expected evidence and any manual/environment limitations.

- Risks and decisions: Identify relevant uncertainty or state None.

- [ ] 1.1 Confirm the current source/contracts, prerequisites and selected approach for this task.

- [ ] 1.2 RED: add/run the scoped failing regression and verify the intended failure, or record the task's justified alternative verification approach.
  - [ ] 1.2.1 Replace with a meaningful case or substep only when it benefits from separate tracking; remove illustrative subtasks that do not apply.

- [ ] 1.3 GREEN: implement the scoped outcome and run its checks; for documentation or test-only work, complete the corresponding deliverable without inventing production changes.

- [ ] 1.4 Refactor within scope where useful, preserve behavior, and verify the affected surrounding contracts.

- [ ] 1.5 Verify acceptance, relevant failure cases and required owning checks; record actual results and limitations before marking this task complete.

## 2. Next distinct outcome

- PR delivery: Identify the delivery-map entry for this task.

- Outcome: Describe a further meaningful deliverable rather than a duplicate of Task 1.

- Scope and approach: Identify affected areas/files and the applicable design/reuse decisions.

- Prerequisites: State actual dependencies, including what earlier work must provide.

- Acceptance: Link this task's distinct outcomes and relevant scenarios.

- TDD approach: State the behavioral regression and expected RED/GREEN evidence, or justify a different strategy for this work type.

- Verification: Give concrete checks and required evidence.

- Risks and decisions: State unresolved material issues or None.

- [ ] 2.1 Confirm prerequisites and establish the relevant baseline.

- [ ] 2.2 RED: write/run the meaningful failing regression, or perform the documented alternative strategy.

- [ ] 2.3 GREEN: deliver the scoped behavior or nonbehavioral result and verify it.

- [ ] 2.4 Refactor where useful and run affected contract/regression checks.

- [ ] 2.5 Attach acceptance evidence to the PR description; record documentation effects and remaining limitations.

## 3. Sync specs and archive

Keep this task in every change, numbered as its last task. Renumber it when the plan has more or fewer tasks.

- PR delivery: PR-Z, the change's final PR.

- Outcome: The change's delta specs are merged into the main specs, every `tasks.md` box is checked, the change is moved to `openspec/changes/archive/`. The change is fully archived only after this pull request has merged into `main` and the worktrees and local branches used by the change have been removed.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change <change-name>`, strict validation of the change and the main specs, no unchecked box left in the pull request head's `tasks.md`. After this pull request has merged into `main`, the change's worktrees and local branches are removed, and only then is the change fully archived.

- [ ] 3.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.

- [ ] 3.2 Run `pnpm openspec:overlap --change <change-name>`, then sync the delta specs into the main specs. A change that declares `skip_specs: true` has nothing to sync.

- [ ] 3.3 Record the final open items in `notes.md`, archive the change and update any functionality index links to the archived path.

Keep the following removal rules in every change. Do not drop them when rewriting the plan. Do not make this removal a checkbox. An unchecked box blocks the archive, and the removal happens only after the archive pull request has merged.

Do this only after the sync-and-archive pull request has merged into `main`. Do not remove these checkouts before that merge. Leave remote branches in place; the archive pull request keeps its remote branch. The change is fully archived only once these removals are done.

A local branch belongs to this change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active directories under `openspec/changes/` and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

A worktree is safe to remove when it is unlocked and `git status --porcelain` is empty. A local branch is safe to remove when every commit reachable from its tip and absent from an up-to-date `origin/<base>` is in the commit list of a merged pull request for that branch, and `<base>` is that pull request's base branch. A tip already contained in `origin/<base>` has nothing ahead of its base. Fetch that base before judging. This covers a squash, a rebase, and a merge commit, because that commit list is the set that landed and it stays fixed after the merge.

Remove a safe worktree with `git worktree remove` and no `--force`, then delete its safe local branch with `git branch -d`. Use `git branch -D` only after that proof, and only when `-d` refuses because a squash did not put those commits on the base. Leave remote branches, the repository's integration branch, and another change's checkout.

Leave a checkout that has uncommitted or untracked files, commits outside that merged pull request, no merged pull request, a locked worktree, or a base that cannot be fetched. Report its path, its branch, and which of those it is. Remove it only after the user says to. The change is not fully archived while such a checkout remains, until the user says to leave it. If `gh` or the base cannot be checked, remove nothing.

Run the removals from a checkout that is not being removed. After the pull request has merged, remove every safe belonging worktree and local branch from the main checkout. If you are in one of those checkouts and it is safe, remove the others first, then from the main checkout remove that last worktree and its local branch. A belonging checkout that remains, or one left because its name is ambiguous, means the change is not fully archived until the user says to leave it.

<!-- Replace all illustrative descriptions with this change's actual plan. Repeat, split or remove task sections according to real outcomes; do not manufacture a second implementation task for a trivial change. Every retained task has a substantive checkbox list and enough context to execute. Keep the final task's removal rules. Do not add a checkbox for removing worktrees or local branches. Use nested checkbox numbers for meaningful substeps, not one checkbox per function or test. Documentation needs reference/consistency checks; refactors may use existing/characterization coverage. Test-first exceptions need a reason and equivalent verification, not another permission ceremony. -->

## Delivery evidence and lifecycle follow-up

For each PR bundle, record the actual reviewed commit, check results and published/merged state after they exist. These are delivery gates, not a substitute for the implementation tasks or permission to check future events early. Any corresponding evidence commit follows the same completion-before-commit rule and canonical change-name convention.

Before publication, update affected documentation and the change's `notes.md`, attach evidence to the PR description rather than committing it (collapsed when there are three or more items), obtain independent read-only review of the exact candidate, fix/re-review findings until clear, and use the project's normal PR workflow. Merge only after the applicable authorization and selected green CI; preserve any hold. If follow-up repository work is needed after merge, describe its delivery boundary rather than silently writing to trunk.

Update linked BI entries to their actual current status as evidence changes. Done requires accepted and merged implementation; completed checkboxes alone are insufficient. If there are no indexed items, say so. Check direct OpenSpec links and current metadata whenever the index is updated.

Once every other task is complete and its PRs have merged, the final sync-and-archive task closes the change in its own PR. It is planned work, not an optional extra; obey any hold the user places on it.

Before syncing or archiving, make sure every box in `tasks.md` outside the final task is checked:

- An unchecked line whose action has already been done is checked in the sync-and-archive PR itself, not in a separate commit or PR. This corrects the record; the work still belongs to its original bundle.
- An unchecked line whose work has not been done is never checked to clear the list. Finish the work first, or stop and ask the user how to handle it.

The final task's own boxes are checked as its steps complete, in the same PR. The pull request head has no unchecked box. Removing worktrees and local branches is not one of those boxes. After the pull request has merged into `main`, remove them as the removal rules above describe. The change is fully archived only then. Update index links when the archive moves the change.
