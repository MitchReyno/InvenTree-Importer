# vm-checkout-ownership

Stop one checkout's `pnpm dev` (on a managed VM) or `pnpm vm:setup` from replacing the agent VM's runner image while another checkout's relays are using it. This is BI-039. It came out of [`faster-vm-agent-turns`](../archive/2026-12-10-faster-vm-agent-turns/) (BI-038) plan review round 33 and was deferred there on 2026-12-09.

Not planned yet, and nothing here is implemented.

## The limit

By default every checkout on a machine targets the same VM and runner tag; `INTAKE_VM_NAME` and `INTAKE_VM_RUNNER_IMAGE` can override them per checkout, and checkouts that share both can replace each other's image. Since BI-038, launchers and the runner must come from the same version: a bundle launcher on an image without bundles fails the guest before it greets. On a managed VM, `pnpm dev` refreshes the image before starting its own relays (on an unmanaged one it only warns, and `pnpm vm:setup` does the refresh), but nothing stops another checkout, such as a pre-BI-038 worktree, from refreshing the same VM while the first checkout's relays run. If the refreshed image lacks the bundles the first checkout's launchers start, that checkout's next guest then fails. The existing supervisor lock (`tooling/dev/supervisor-lock.cjs`) covers sessions in one checkout, not across checkouts. Until this lands, the deployment README's rule applies: stop the other checkout's relays before refreshing.

## Draft direction (not reviewed)

- Record in the VM which checkout's relays currently own it, with enough identity to tell a live owner from a stale record.
- Make `pnpm vm:setup` and the managed refresh in `pnpm dev` refuse to change the runner while another checkout owns the VM, naming that checkout and how to stop it.
- Add a two-checkout regression: the second refresh is refused while the first checkout's relay owns the VM, and allowed once it stops.
- Keep mixed-version support and any runtime fallback out of scope.

## After the archive pull request merges

Remove the worktrees and local branches used by this change only after its sync-and-archive pull request has merged into `main`. The change is fully archived only then. Do not remove them before that merge, do not delete remote branches, and do not make this removal a checkbox. A plan written later keeps these rules after its final task.

Keep the following removal rules in every change. Do not drop them when rewriting the plan. Do not make this removal a checkbox. An unchecked box blocks the archive, and the removal happens only after the archive pull request has merged.

Do this only after the sync-and-archive pull request has merged into `main`. Do not remove these checkouts before that merge. Leave remote branches in place; the archive pull request keeps its remote branch. The change is fully archived only once these removals are done.

A local branch belongs to this change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active directories under `openspec/changes/` and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

A worktree is safe to remove when it is unlocked and `git status --porcelain` is empty. A local branch is safe to remove when every commit reachable from its tip and absent from an up-to-date `origin/<base>` is in the commit list of a merged pull request for that branch, and `<base>` is that pull request's base branch. A tip already contained in `origin/<base>` has nothing ahead of its base. Fetch that base before judging. This covers a squash, a rebase, and a merge commit, because that commit list is the set that landed and it stays fixed after the merge.

Remove a safe worktree with `git worktree remove` and no `--force`, then delete its safe local branch with `git branch -d`. Use `git branch -D` only after that proof, and only when `-d` refuses because a squash did not put those commits on the base. Leave remote branches, the repository's integration branch, and another change's checkout.

Leave a checkout that has uncommitted or untracked files, commits outside that merged pull request, no merged pull request, a locked worktree, or a base that cannot be fetched. Report its path, its branch, and which of those it is. Remove it only after the user says to. The change is not fully archived while such a checkout remains, until the user says to leave it. If `gh` or the base cannot be checked, remove nothing.

Run the removals from a checkout that is not being removed. After the pull request has merged, remove every safe belonging worktree and local branch from the main checkout. If you are in one of those checkouts and it is safe, remove the others first, then from the main checkout remove that last worktree and its local branch. A belonging checkout that remains, or one left because its name is ambiguous, means the change is not fully archived until the user says to leave it.
