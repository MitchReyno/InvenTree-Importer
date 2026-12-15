# prepared-vm-guests

Keep one prepared VM guest per tool route, so a turn takes a guest that is already started, connected and idle instead of waiting for its containers and Node to start. Every turn still gets containers of its own. This is BI-036. It was option 2 of [`faster-vm-agent-turns`](../archive/2026-12-10-faster-vm-agent-turns/), and was moved out on 2026-12-08 so prebuilt guest code could ship first.

Not planned yet. Plan it in full when it is picked up, starting from the timings `faster-vm-agent-turns` measured on the real VM: the bundles in [PR-1 (#549)](https://github.com/MitchReyno/InvenTree-Importer/pull/549) and the import split in [PR-2 (#555)](https://github.com/MitchReyno/InvenTree-Importer/pull/555), each in its description's Evidence section. After both, a guest greets 0.4–1.2 s after `go` on plain routes and 0.8–2.1 s on tool routes, and a turn waits 2.8–5.8 s from acquiring a connection to admission. A prepared guest targets the first interval; how much of the second it saves has to be measured.

## Starting point

- [draft-design.md](draft-design.md): the design as it stood after five plan review rounds, with its state table, failure table, verification rows and draft tasks. Mitch chose its owner (option A): the coordinator owns the prepared guest as an idle connection. The idle guest holds its pairing session for up to 10 minutes, but no credential or turn policy.
- [draft-spec.md](draft-spec.md): the draft delta for `shared-vm-execution` ("Relays carry concurrent turns", "Relays start guests only on demand").
- [`faster-vm-agent-turns/notes.md`](../archive/2026-12-10-faster-vm-agent-turns/notes.md): the findings and fixes of plan review rounds 1–5.

## Open findings the plan must resolve

From plan review round 5 (GPT-6.2 Sol). None has been reviewed again since.

1. **Probes at relay capacity 1.** The prepared guest holds the only lane, and a recovery probe skips it, so the probe can't get a guest. Give recovery probes priority, or reserve a lane for them.
2. **Refresh races on the generation check.**
   - A claim can land between `vm:setup` replacing the image or profile and writing the new stamp.
   - A refresh can also land after the claim-time check, before the command is dispatched.
   - Eligibility isn't capped at the pairing certificate's expiry.
3. **Dead containers while idle.** `tool-turn.sh` checks the worker socket once and doesn't watch the worker or egress. If either dies while the supervisor waits, the next turn is dispatched to a broken set.
4. **Removal not confirmed.** The draining wait bounds the relay's removal attempt, not confirmed removal, and a coordinator restart forgets it. This is the same class every review round found. Use positive removal confirmation, such as the existing removal-receipt path, before reusing the reserve, or prepare nothing while cleanup is uncertain.

Also still to settle:

- **Sync order.** `catch-version-skew-early` modifies "Relays start guests only on demand" too, so the two changes' sync order must be agreed.
- **Validator compile.** Whether to compile validators while idle or to generate Ajv standalone code.
- **Credential version at start.** If `save-agent-settings-together` lands first, each turn mounts the credential version named in its lane start line, `go <version_id>`, which isn't known until the turn starts. A prepared guest must mount that version after `go`, or stay bound to the version in use when it started and be discarded when that changes.

## After the archive pull request merges

Remove the worktrees and local branches used by this change only after its sync-and-archive pull request has merged into `main`. The change is fully archived only then. Do not remove them before that merge, do not delete remote branches, and do not make this removal a checkbox. A plan written later keeps these rules after its final task.

Keep the following removal rules in every change. Do not drop them when rewriting the plan. Do not make this removal a checkbox. An unchecked box blocks the archive, and the removal happens only after the archive pull request has merged.

Do this only after the sync-and-archive pull request has merged into `main`. Do not remove these checkouts before that merge. Leave remote branches in place; the archive pull request keeps its remote branch. The change is fully archived only once these removals are done.

A local branch belongs to this change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active directories under `openspec/changes/` and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

A worktree is safe to remove when it is unlocked and `git status --porcelain` is empty. A local branch is safe to remove when every commit reachable from its tip and absent from an up-to-date `origin/<base>` is in the commit list of a merged pull request for that branch, and `<base>` is that pull request's base branch. A tip already contained in `origin/<base>` has nothing ahead of its base. Fetch that base before judging. This covers a squash, a rebase, and a merge commit, because that commit list is the set that landed and it stays fixed after the merge.

Remove a safe worktree with `git worktree remove` and no `--force`, then delete its safe local branch with `git branch -d`. Use `git branch -D` only after that proof, and only when `-d` refuses because a squash did not put those commits on the base. Leave remote branches, the repository's integration branch, and another change's checkout.

Leave a checkout that has uncommitted or untracked files, commits outside that merged pull request, no merged pull request, a locked worktree, or a base that cannot be fetched. Report its path, its branch, and which of those it is. Remove it only after the user says to. The change is not fully archived while such a checkout remains, until the user says to leave it. If `gh` or the base cannot be checked, remove nothing.

Run the removals from a checkout that is not being removed. After the pull request has merged, remove every safe belonging worktree and local branch from the main checkout. If you are in one of those checkouts and it is safe, remove the others first, then from the main checkout remove that last worktree and its local branch. A belonging checkout that remains, or one left because its name is ambiguous, means the change is not fully archived until the user says to leave it.
