# Bench Intake OpenSpec planning

The project uses the custom [`bench-intake` schema](../openspec/schemas/bench-intake/README.md) with standard OpenSpec lifecycle skills. Planning is repository-owned: the [functionality index](PLANNED_FUNCTIONALITY.md) owns current item metadata and links directly to OpenSpec changes for detail. No external ticket-service integration is required.

## Capture and change identity

BI item identifiers such as `BI-001` identify index entries. Each OpenSpec change has a separate canonical short descriptive kebab-case name, such as `add-bulk-lot-editing`. Choose a name that conveys the outcome, check active and archived changes for collisions, and keep it stable once referenced.

Use the exact change name in its directory, every delivering Git branch and every commit/PR subject. Branches may add a meaningful bundle suffix, for example `feat/add-bulk-lot-editing-validation`; subjects use `feat(add-bulk-lot-editing): validate bulk edits`. Put additional BI references in the body when useful. All PRs delivering one change retain its canonical name.

The `planned-functionality` project-level skill maintains the index, allocates BI IDs from repository history and creates or reuses change scaffolds when capture is requested. A brief capture does not require completing all planning artifacts or authorize implementation. Several related index items may link to one cohesive change; unregistered work can state None with a reason.

## Schema workflow

The schema produces proposal, behavior specs, design assessment and detailed tasks. It includes source-grounded discovery, proposal-stage reuse/dependency research, testable scenarios, meaningful alternatives, task checklists and flexible task-level TDD. Proposals compare relevant packages/frameworks, existing-stack reuse and custom implementation using primary evidence and adoption trade-offs; design carries that assessment forward.

Design is an explicit assessment for every schema-driven change and can be brief when existing architecture suffices. Pure documentation, tooling or behavior-preserving refactors can declare `skip_specs: true` in change metadata; no behavioral requirements are invented. Existing changes retain their declared schema rather than being migrated by a new project default.

Planning-only requests stop with a reviewable plan. Existing plan-and-implement authorization can continue through apply without requesting the same permission again. Batch material unresolved questions and record routine assumptions. Follow the schema's [shared practices](../openspec/schemas/bench-intake/README.md#shared-working-practices), governing engineering instructions and existing project-level Git/PR skills.

## Tasks, commits and delivery

Nontrivial changes have multiple substantive tasks, each with outcome, scope, approach, prerequisites, acceptance references, verification and checkbox actions. Nested subtasks may express meaningful substeps. Behavioral tasks default to baseline, RED, GREEN and refactor/verification steps; justified alternatives retain appropriate checks for documentation and behavior-preserving work.

Before committing completed work, check off the corresponding completed actions in `tasks.md` and stage that update with the work. Keep unrelated or incomplete actions unchecked. Do not claim a review, published PR, passing CI or merge before the event actually occurs; record those events only after they are evidenced. Completion tracking and commit ordering do not relax verification or exact-head review requirements.

The task plan also supplies an explicit PR delivery map with scope, included tasks/checklist work, rationale, real dependencies, branch names and gates. Each top-level task belongs wholly to exactly one PR; never split its subtasks or checklist work across PRs. A PR may include one or several whole top-level tasks. If a task is too broad for a sensible PR, refine it into meaningful top-level tasks before assigning bundles. PR grouping is a reasoned delivery decision; do not infer a fixed one-task/one-PR mapping. Implementation completion, independent review, publication, merge, current item Done and archival remain separate facts. The index's Done status requires accepted and merged implementation, and its OpenSpec links are updated when the archive moves the change.

### Final step: sync and archive

Every change ends with a sync-and-archive task, delivered as the last PR once every other task is complete and its PRs have merged. The PR is named `docs(change-name): sync specs and archive`. It is planned work, not an optional extra; obey any hold the user places on it. The `openspec-archive-change` skill still asks its own sync and archive questions. After that pull request has merged into `main`, remove each safe worktree and local branch used by the change, and report any checkout that is not safe. The change is fully archived only once every belonging checkout is removed or the user has said to leave it.

Before syncing or archiving, make sure every box in `tasks.md` outside the final task is checked:

- If an unchecked line describes an action that has already been done, check it in the sync-and-archive PR itself. This corrects the record; the work still belongs to its original PR.
- Never check work that has not been done. Finish it first, or stop and ask the user how to handle it.

Work through the final task in this order. The generated sync and archive skills do not check `tasks.md` themselves, so this order is the gate:

1. Reconcile `tasks.md` as above.
2. Run the overlap check below.
3. Sync the delta specs and confirm none is left pending. A `skip_specs` change has none. If the sync is blocked or declined, stop: do not archive.
4. Record the final open items in `notes.md`, archive the change and update its index links.
5. Commit and push that archive. The pull request head has no unchecked box. Do not remove worktrees or local branches in this pull request.
6. After the pull request has merged into `main`, remove each safe worktree and local branch used by the change. Follow the removal rules below. Report any checkout that is not safe, and leave it until the user says to remove it or to leave it. The change is fully archived only once every belonging checkout is removed or the user has said to leave it.

The removal is not a checkbox. An unchecked box would block the archive, and the removal happens only after the archive pull request has merged. A checkout that is not safe stays until the user says to remove it or to leave it, and so does one left because its name is ambiguous. A plan written before this rule still removes only the safe checkouts after the merge, and reports the others to the user.

A local branch belongs to the change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active directories under `openspec/changes/` and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

A worktree is safe to remove when it is unlocked and `git status --porcelain` is empty. A local branch is safe to remove when every commit reachable from its tip and absent from an up-to-date `origin/<base>` is in the commit list of a merged pull request for that branch, and `<base>` is that pull request's base branch. A tip already contained in `origin/<base>` has nothing ahead of its base. Fetch that base before judging. This covers a squash, a rebase, and a merge commit, because that commit list is the set that landed and it stays fixed after the merge.

Remove a safe worktree with `git worktree remove` and no `--force`, then delete its safe local branch with `git branch -d`. Use `git branch -D` only after that proof, and only when `-d` refuses because a squash did not put those commits on the base. Leave remote branches, the repository's integration branch, and another change's checkout.

Leave a checkout that has uncommitted or untracked files, commits outside that merged pull request, no merged pull request, a locked worktree, or a base that cannot be fetched. Report its path, its branch, and which of those it is. Remove it only after the user says to. The change is not fully archived while such a checkout remains, until the user says to leave it. If `gh` or the base cannot be checked, remove nothing.

Run the removals from a checkout that is not being removed. After the pull request has merged, remove every safe belonging worktree and local branch from the main checkout. If you are in one of those checkouts and it is safe, remove the others first, then from the main checkout remove that last worktree and its local branch. A belonging checkout that remains, or one left because its name is ambiguous, means the change is not fully archived until the user says to leave it.

## Agent and CLI entry points

Use project-level `openspec-explore`, `openspec-propose`, `openspec-apply-change`, `openspec-update-change`, `openspec-sync-specs` and `openspec-archive-change` skills. Codex uses skill invocation such as `$openspec-propose`; native Claude commands include `/opsx:propose`, `/opsx:apply` and `/opsx:archive`. The CLI is installed separately from the repository; the integration was qualified with OpenSpec 1.16.0.

```bash
openspec schema validate bench-intake --json
openspec new change change-name --description "Brief intent"
openspec status --change change-name --json
openspec instructions proposal --change change-name --json
```

Before syncing or archiving a change, run `pnpm openspec:overlap --change change-name`. It parses specs and deltas with the installed CLI's own parser (found from `openspec` on `PATH`, or `OPENSPEC_CLI_DIR`), mirrors the CLI's pre-validation (duplicate names, contradictory sections, unpaired renames), and simulates each delta in the CLI's apply order. Operations whose result is already in the main specs are reported as applied, comparing blocks exactly apart from line endings. It fails when an added requirement's name exists with different text, when a modified or renamed requirement is missing, when a rename's destination already exists, or when another active change has a pending operation on the same requirement. It warns when another active change has pending operations in the same capability, because the sync order then decides which change wins. Add `--new-capabilities-only` for a change that must not touch existing capabilities, such as `baseline-specs`.

Use the correct repository root and preserve CLI-resolved output paths and artifact scope. Structural validation does not establish artifact quality, approval, provider behavior or inventory-write authority.

## Maintenance and qualification

Custom instructions/templates live under `openspec/schemas/bench-intake/`; keep them separate from standard integration regeneration. After updating the CLI, inspect the output of `openspec update`, reapply the existing invocation/authorization adaptations to standard skills and native commands, and mirror skill copies exactly. The root generator target marker remains excluded from authored-resource comparisons; same-name files inside skills remain compared.

After changes, run applicable schema/instruction/progress checks in disposable projects, Markdown/link/reference checks and `pnpm workflow-sync` for skill edits. Record unexpected outcomes and limits in the change's `notes.md`, and routine verification in the PR description. Attach evidence to the PR, never to the change directory ([evidence goes on the PR](../CODE_GUIDELINES.md#evidence-goes-on-the-pr)). Follow independent exact-head review and selected CI before any authorized merge into `main`.
