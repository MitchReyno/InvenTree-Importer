# complete-design-refresh-backend

Backend for the design-refresh controls that `apply-design-refresh` ships disabled. `settings-debug-mode` (BI-016) takes over most of the Settings rows, and `simplify-vm-agent-web-and-setup` (BI-017) the web research settings; this change keeps:

- the per-record "Fill descriptions for" switches, the supplier part description source and "Tag every Part with its batch name";
- description fields for manufacturer parts, supplier parts and agent-proposed companies, categories and parameter templates;
- reading existing manufacturer part, supplier part and location type descriptions;
- deleting written batch notes;
- Inventory questions that carry the existing record's fields (for the Inventory comparison). Answer options for questions moved to `improve-agent-interaction` (BI-019).

## After the archive pull request merges

Remove the worktrees and local branches used by this change only after its sync-and-archive pull request has merged into `main`. The change is fully archived only then. Do not remove them before that merge, do not delete remote branches, and do not make this removal a checkbox. A plan written later keeps these rules after its final task.

Keep the following removal rules in every change. Do not drop them when rewriting the plan. Do not make this removal a checkbox. An unchecked box blocks the archive, and the removal happens only after the archive pull request has merged.

Do this only after the sync-and-archive pull request has merged into `main`. Do not remove these checkouts before that merge. Leave remote branches in place; the archive pull request keeps its remote branch. The change is fully archived only once these removals are done.

A local branch belongs to this change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active directories under `openspec/changes/` and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

Remove each belonging worktree with `git worktree remove` and no `--force`, then delete each belonging local branch with `git branch -d`. Use `git branch -D` only when `-d` refuses a branch that has no commit missing from its upstream, or whose upstream ref is gone and whose tip is the head of a merged pull request for this change. Leave the trunk, another change's checkout, a dirty or locked worktree, and any branch that is ahead of its upstream or that has commits not on a remote.

Run the removals from a checkout that is not being removed. After the pull request has merged, remove every belonging worktree and local branch from the main checkout. If you are in one of those checkouts, remove the others first, then from the main checkout remove that last worktree and its local branch. If a removal is refused, report it and do not force it. If a removal fails after the pull request has merged, say so on that pull request; the change is not fully archived. A belonging checkout that remains, or one left because its name is ambiguous, means the change is not fully archived until the user says to leave it.
