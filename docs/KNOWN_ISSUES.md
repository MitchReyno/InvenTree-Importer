# Known issues

The known-issues register lists defects and unhandled cases that a change found and deliberately left for follow-up, so none is lost when a review loop is scoped. A finding fixed before its change merges is recorded in that change, not here. Neither is a limit of a plan or unmerged PR: prefer fixing it in the plan, and if it is deferred, the PR that builds the behaviour adds its entry (see [Adding an entry](#adding-an-entry)). Design and maintenance cost belongs in the [technical debt register](tech-debt.md), and planned features in the [planned functionality index](PLANNED_FUNCTIONALITY.md); entries cross-link where they overlap.

Each entry is its own file in [known-issues/](known-issues/), named by its ID, such as `known-issues/KI-025.md`. Two branches that take the same ID both add the same path, so git reports an add/add conflict and the second cannot merge unnoticed. No list of entries is committed, since one would make every pair of branches adding entries conflict.

## Reading the register

Run `pnpm known-issues` to print every entry, grouped by priority and then by ID, with its status. Add `--open` to leave out Fixed and Won't fix entries, or `--priority <Critical|High|Medium|Low>` to show one priority.

## Entry format

The ID lives only in the filename. The file starts with the entry's title as a `#` heading and a blank line, followed by its header: one field list, which must hold exactly one Status and one Priority line. Put those two first and the other fields after them, without blank lines in between, since the check reads the header only up to the first blank line.

```markdown
# A retried agent write can be applied twice

- **Status:** Open
- **Priority:** Medium
- **Area:** the code and, where one applies, the [spec capability](../../openspec/specs/) whose behavior the issue falls short of.
- **Reached by:** the sequence of events that reaches it.
- **Impact:** what goes wrong, and how likely it is in normal use.
- **Direction:** the likely fix, when known.
- **Found in:** the change or PR that found it.
```

| Field    | Values                                                                                                                                                                                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status   | Open: not yet planned. Planned: an OpenSpec change or PR is linked. Fixed: the closing change is merged. Won't fix: the reason is given.                                                                                                                                     |
| Priority | Critical: reachable in normal use and risks wrong or lost data. High: reachable in normal use, with recoverable or visible effects. Medium: needs a rare combination of events, or affects development and CI only. Low: reachable only in fixtures or by deliberate misuse. |

A status may be followed by details in brackets or after a dash, such as `Planned (openspec/changes/example)` or `Fixed — closed by #123`. Links in an entry are relative to `docs/known-issues/`.

## Adding an entry

Add an entry when the defect exists in the branch you will merge into, or arrives with your PR. A limit of planned behaviour waits for the PR that builds it; until then it is recorded where [AGENTS.md](../AGENTS.md#known-issues) says, and behaviour still unbuilt at archive links its owning follow-up instead.

1. Claim the next ID from the branch the entry is for: `pnpm known-issues:claim claim --subject "<what the entry is about>"`. It prints the ID, such as `KI-036`.
2. Create `docs/known-issues/KI-###.md` in the format above, with a priority from the scale.
3. Mark a defect that sits at one code site with `TODO(KI-###): <what is wrong here>`, and list the ID in the PR body and, for an OpenSpec change, in its `notes.md` open items.

If git reports an add/add conflict on your entry's file when you rebase or merge, another branch took that ID first, from another machine or without a claim. Keep their file, claim a new ID for yours, release the old claim with `pnpm known-issues:claim release <KI-###>`, and update your `TODO(KI-###)` comments, notes and PR body to match. A rebase leaves HEAD detached while it stops on the conflict, and `claim` needs a branch, so move your entry aside, finish the rebase, then claim.

## Claiming IDs

Claims are kept in `~/.agents/known-issue-claims.json`, one file for every checkout and agent on this machine, so two sessions never take the same ID. Set `KNOWN_ISSUE_CLAIMS_FILE` to use another file. A claim records the repository, the ID, its subject, and the branch, worktree, git directory, base ref, agent and time it was made for.

`claim` fetches the base (`origin/interactive-app`, else `origin/main`; `--base <ref>` to choose, `--no-fetch` to skip), and under a lock beside the file takes one above the highest of: the highest ID this file has issued for the repository, the base's entries, this checkout's entries and the repository's claims. Pass `--agent <name>` to record who claimed it.

IDs only go up. The file keeps the highest ID it has issued for each repository, so releasing or pruning a claim never frees its ID for `claim`, and a checkout with an older base cannot issue an ID that has already merged. An abandoned ID is left as a gap unless someone takes it over with `reclaim`.

`list` shows each claim in one of these states:

| State  | Meaning                           | When                                                                                                         |
| ------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Live   | A branch may still add the entry. | Its branch exists locally or as a remote-tracking ref, git cannot tell, or its worktree has the entry file. |
| Merged | The entry is in the base.         | The base has an entry file with the ID.                                                                      |
| Stale  | Nothing still uses the ID.        | Its branch is gone and its worktree has no entry file with the ID.                                           |

- `reclaim <KI-###> --subject "<subject>"` takes over a stale claim's ID for the current branch. It asks the remote itself whether the claim's branch is gone, rather than trusting remote-tracking refs, and refuses a live or merged claim and an ID with no claim.
- `release <KI-###>` drops a claim you no longer need; from another branch or worktree it needs `--force`. The ID stays used.
- `prune` drops merged and stale claims from the file, to keep it short. The IDs stay used.

Claims only cover this machine: work on other machines can still take the same ID, which the add/add conflict above catches.

The lock beside the file holds the pid of the process that holds it. A waiting command gives up after 10 seconds while that process runs. A lock whose process has exited is never taken over automatically: commands stop and say so, and `pnpm known-issues:claim unlock` removes it after checking that its process has exited. A process that started more than two seconds after the lock was written has only reused the pid, so its lock counts as left by a process that has exited. If `unlock` still refuses a lock that no running claim holds, delete the lock file by hand once no claim command is running.

## Updating and closing an entry

Edit the entry's file in place. To close it, set its status to Fixed with the closing change, or to Won't fix with the reason, and remove its `TODO(KI-###)` comments in the same change. Closed entries keep their files, and an ID is never reused or renumbered once merged.

## Checks

`pnpm test:known-issues`, which CI runs on every change with the claim tool's tests, fails when:

- a file in `docs/known-issues/` that git does not ignore is not named `KI-` followed by three or more digits and `.md`, or has extra leading zeros;
- an entry has no `#` title, or its header lacks a valid status or priority, or repeats one;
- a `TODO(KI-…)` in a tracked file names an entry that is missing or closed.

IDs may have gaps: a claimed ID can merge after a higher one claimed for another branch, and an abandoned claim's ID is not reused.
