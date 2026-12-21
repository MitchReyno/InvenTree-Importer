# Sync, archive and post-merge checkout cleanup

**Purpose** — Finish an implemented change and reconcile its requirements with the main specs.

**Include** — Sync checks, archive delivery, merge verification and safe handling of branches and worktrees after merge.

**Exclude** — Use the [implementation guide](apply.md) while delivery tasks are still open.

Read and follow this guide when executing a change's final sync-and-archive task (`PR-Z`), when running `openspec-archive-change`, and after the sync-and-archive pull request has merged into `main`.

Reconcile [current guidance](../../../../DOCUMENTATION.md) with the delivered boundaries. Repair active references and leave implementation history in the change.

## Final step: sync and archive

Every change ends with a sync-and-archive task, delivered as its own final pull request (`PR-Z`) once every other task is complete and its pull requests have merged.
The branch is `docs/<change-name>-archive` and the subject is `docs(<change-name>): sync specs and archive`. It is planned work, not an optional extra; obey any hold the user places on it.
The `openspec-archive-change` skill still asks its own sync and archive questions.

Work through the final task in this exact order. The generated sync and archive skills do not check `tasks.md` themselves, so this order is the gate:

1. Reconcile `tasks.md` as described below.
2. Run the overlap check: `pnpm openspec:overlap --change <change-name>`. Resolve every error, and confirm the intended sync order with the user for any warning.
3. Sync the delta specs into the main specs and confirm none is left pending. A `skip_specs: true` change has none. Do not archive a change with pending delta specs without syncing them; if the sync is blocked or declined, stop and do not archive.
4. Confirm `notes.md` records final open items. Preserve `.openspec.yaml`, including all comments and any immutable ID and receipt, with the archived change and repair active links.
   - Move any unfinished decision, blocker and prerequisites to one active follow-up. Leave the number on the archived owner. The successor can be unnumbered or receive a separate allocation. Set its `priorChange` to the name being archived, including on later transfers.
   - Leave the previous `priorChange` and evidence with the archive. Only Done or Cancelled decisions may remain there. Archiving alone cannot establish delivery.
5. Check the final task's own boxes as its steps complete, then commit and push the archive pull request. The pull request head must have no unchecked box in `tasks.md`. Do not remove worktrees or local branches in this pull request.
6. After the pull request has merged into `main`, remove each safe worktree and local branch used by the change, following the post-merge cleanup rules below. Report any checkout that is not safe and leave it until the user says to remove it or to leave it.

## Reconciling `tasks.md`

Before syncing or archiving, make sure every box in `tasks.md` outside the final sync-and-archive task is checked:

- If an unchecked line describes an action that has already been done in an earlier bundle, check it in the sync-and-archive PR itself rather than in a separate commit or PR. This corrects the record; the work still belongs to its original bundle.
- Never check work that has not been done to clear the list. Finish it first, or stop and ask the user how to handle it.

Do not add a checkbox for removing worktrees or local branches. An unchecked box blocks the archive, and checkout removal happens only after the archive pull request has merged.

## Post-merge checkout cleanup

Do this only after the sync-and-archive pull request has merged into `main`. Do not remove worktrees or local branches before that merge, and do not delete remote branches; the archive pull request keeps its remote branch.

The change is fully archived only once every belonging checkout has been removed or the user has said to leave it. A plan written before this rule still removes only the safe checkouts after the merge and reports the others to the user.

### Which checkouts belong to the change

- A local branch belongs to the change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change.
  For example, `feat/bi-049-match-outcome-levels-validation` belongs to `bi-049-match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`.
- A worktree checked out on a branch belongs to that branch's change; its directory name does not count.
- A detached worktree belongs by its own directory name, using the same rule.
- If two change names of the same length both match, the checkout belongs to neither; leave it and report it.
- Count `previousName` as another name for the same owner when checking pre-migration branches. Apply the longest match and ambiguity rules to both names.
- Compare against all other change names: the active directories under `openspec/changes/` and the archived directory names under `openspec/changes/archive/` with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

### Safety proof before removal

- A worktree is safe to remove when it is unlocked and `git status --porcelain` is empty.
- A local branch is safe to remove when every commit reachable from its tip and absent from an up-to-date `origin/<base>` is in the commit list of a merged pull request for that branch, where `<base>` is that pull request's base branch.
  A tip already contained in `origin/<base>` has nothing ahead of its base.
- Fetch that base before judging. This covers a squash, a rebase and a merge commit, because the pull request's commit list is the set that landed and stays fixed after the merge.

### Removal commands and unsafe checkouts

- Remove a safe worktree with `git worktree remove` (never `--force`), then delete its safe local branch with `git branch -d`.
- Use `git branch -D` only after the safety proof above, and only when `-d` refuses because a squash did not put those commits on the base.
- Leave remote branches, the repository's integration branch (`main`), and another change's checkout.
- Leave any checkout that has uncommitted or untracked files, commits outside its merged pull request, no merged pull request, a locked worktree, or a base that cannot be fetched. Report its path, its branch and which condition applies, and remove it only after the user says to.
- If `gh` or the base cannot be checked, remove nothing.
- Run the removals from a checkout that is not being removed: after the pull request has merged, remove every safe belonging worktree and local branch from the main checkout.
  If you are in one of those checkouts and it is safe, remove the others first, then from the main checkout remove that last worktree and its local branch.
- A belonging checkout that remains, or one left because its name is ambiguous, means the change is not fully archived until the user says to leave it.
