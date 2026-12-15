# automatic-qualification-cleanup

Confirm automatically that a failed or timed-out VM qualification row left no containers behind, so qualification can run unattended (for example in CI or overnight). This is BI-037. It was designed during [`faster-vm-agent-turns`](../archive/2026-12-10-faster-vm-agent-turns/) plan review and deferred on 2026-12-09: while qualification is run by hand on a personal VM, the operator checks the VM after any failed row instead.

Not planned yet. Plan it when unattended qualification is wanted. Nothing here has been implemented.

## Draft design (not reviewed again)

- **Row label.** When `INTAKE_QUALIFICATION_ROW` is set, each launcher (`relay.mjs` for the plain route, `tool-turn.sh`, `personal-claude.sh`, `personal-codex.sh`) adds `--label org.invimport.qualification-row=<value>` to every container it starts. `live-tools.sh` adds the same label to its visual-fixture containers.
- **Cleanup check.** A row is clean once its launchers have exited and a successful guest `docker ps -a --filter label=org.invimport.qualification-row=<value>` returns nothing. It doesn't rely on `guest_launch` lines, so a line lost when a relay is killed can't hide a container. The next row starts only after that; otherwise qualification on that VM stops.
- **Regression.** Drop the launchers' stderr and check that cleanup still finds the containers by label.

## Open findings the plan must resolve

From `faster-vm-agent-turns` plan review rounds 17–21 (GPT-6.2 Sol); see that change's [`notes.md`](../archive/2026-12-10-faster-vm-agent-turns/notes.md).

1. **Long-lived provider services.** `pnpm vm:setup` reprovisions the provider services with `--restart=unless-stopped`, and `hostToolEnv` strips the row variable. Labelled, they can never pass an empty-label check; unlabelled, cleanup can't see them. Distinguish persistent services from disposable row containers: check the services' identities, mounts and image after reprovisioning, require the empty-label query only for disposable containers, and say how to recover from a reprovision that fails partway through.
2. **The label across the guest hop.** The relay's tool branch crosses `limactl shell` and `sudo sh -c` with explicit positional arguments, so an environment variable doesn't reach `tool-turn.sh`. Pass the row ID as an optional quoted launcher argument, test the hop with a fake Lima boundary that clears the environment, and assert the same label on all three containers.
3. **Same class as rounds 17, 19 and 20.** Each cleanup fix added plumbing that opened a new gap. Before adding more, decide whether the production launchers should carry test-only labelling at all, or whether a qualification harness should own its containers some other way.

## After the archive pull request merges

Remove the worktrees and local branches used by this change only after its sync-and-archive pull request has merged into `main`. The change is fully archived only then. Do not remove them before that merge, do not delete remote branches, and do not make this removal a checkbox. A plan written later keeps these rules after its final task.

Keep the following removal rules in every change. Do not drop them when rewriting the plan. Do not make this removal a checkbox. An unchecked box blocks the archive, and the removal happens only after the archive pull request has merged.

Do this only after the sync-and-archive pull request has merged into `main`. Do not remove these checkouts before that merge. Leave remote branches in place; the archive pull request keeps its remote branch. The change is fully archived only once these removals are done.

A local branch belongs to this change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active directories under `openspec/changes/` and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

Remove each belonging worktree with `git worktree remove` and no `--force`, then delete each belonging local branch with `git branch -d`. Use `git branch -D` only when `-d` refuses a branch that has no commit missing from its upstream, or whose upstream ref is gone and whose tip is the head of a merged pull request for this change. Leave the trunk, another change's checkout, a dirty or locked worktree, and any branch that is ahead of its upstream or that has commits not on a remote.

Run the removals from a checkout that is not being removed. After the pull request has merged, remove every belonging worktree and local branch from the main checkout. If you are in one of those checkouts, remove the others first, then from the main checkout remove that last worktree and its local branch. If a removal is refused, report it and do not force it. If a removal fails after the pull request has merged, say so on that pull request; the change is not fully archived. A belonging checkout that remains, or one left because its name is ambiguous, means the change is not fully archived until the user says to leave it.
