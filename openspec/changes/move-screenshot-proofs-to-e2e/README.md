# move-screenshot-proofs-to-e2e

Once Mitch decides to make the `End-to-end` check required, first make it a required check, then move the two local visual proofs into Playwright and retire their scripts, with a mapped list of their assertions:

- `frontend/scripts/check-screenshots.cjs`: a pixel diff of every fixture page, in both themes at desktop and phone width, against a gitignored local baseline. The move commits the baselines.
- `frontend/scripts/check-masthead-mask.cjs`: samples six masthead frames per scenario, waiting 350 ms before each, in light and dark at 1440, 1100 and 390 px, with no stored baseline. A pixel counts when an RGB channel differs by more than 8. Its assertions:
  - the page rendered the requested theme;
  - at 1440 and 1100 px, no electronics-current pixel falls inside a masthead text box in any frame;
  - with reduced motion (1440 px only), the first and last frames do not differ, and some part is drawn.

  The move keeps each of these assertions.

## After the change is archived

When this change is archived, remove the worktrees and local branches used by it after that commit is pushed. Do not remove them before the archive, and do not delete remote branches. A plan written later keeps these rules in its final task.

Keep the following removal rules in every change. Do not drop them when rewriting the plan.

Do this only after the change directory is under `openspec/changes/archive/` and the commit that put it there has been pushed. Do not remove these checkouts before the archive. Leave remote branches in place; the archive pull request keeps its remote branch.

A local branch belongs to this change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active directories under `openspec/changes/` and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

Remove each belonging worktree with `git worktree remove` and no `--force`, then delete each belonging local branch with `git branch -d`. Use `git branch -D` only when `-d` refuses a branch that has no commit missing from its upstream, or whose upstream ref is gone and whose tip is the head of a merged pull request for this change. Leave the trunk, another change's checkout, a dirty or locked worktree, and any branch that is ahead of its upstream or that has commits not on a remote.

Run the removals from a checkout that is not being removed. Remove every belonging worktree and local branch except the checkout that will push this box. Check the box, commit and push, then from the main checkout remove that last worktree and its local branch. If a removal is refused, report it and do not force it. If the last removal fails after this box was pushed, say so on the archive pull request; the step is not finished. A belonging checkout that remains, or one left because its name is ambiguous, keeps this box unchecked until the user says to leave it.
