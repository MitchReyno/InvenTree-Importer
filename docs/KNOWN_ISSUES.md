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

1. Take the next free ID: one above the highest entry on the branch you will merge into. Fetch it first, since other branches add entries too.
2. Create `docs/known-issues/KI-###.md` in the format above, with a priority from the scale.
3. Mark a defect that sits at one code site with `TODO(KI-###): <what is wrong here>`, and list the ID in the PR body and, for an OpenSpec change, in its `notes.md` open items.

If git reports an add/add conflict on your entry's file when you rebase or merge, another branch took that ID first. Keep their file, move yours to the next free ID, and update your `TODO(KI-###)` comments, notes and PR body to match.

## Updating and closing an entry

Edit the entry's file in place. To close it, set its status to Fixed with the closing change, or to Won't fix with the reason, and remove its `TODO(KI-###)` comments in the same change. Closed entries keep their files, and an ID is never reused or renumbered once merged.

## Checks

`pnpm test:known-issues`, which CI runs on every change, fails when:

- a file in `docs/known-issues/` that git does not ignore is not named `KI-` followed by three or more digits and `.md`, or has extra leading zeros;
- an entry has no `#` title, or its header lacks a valid status or priority, or repeats one;
- the IDs do not run from KI-001 with no gaps, which usually means a renumbering slip;
- a `TODO(KI-…)` in a tracked file names an entry that is missing or closed.
