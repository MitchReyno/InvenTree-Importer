# Known issues

Known issues are defects and unhandled cases that a change found and deliberately left for follow-up, so none is lost when a review loop is scoped. Each one is a GitHub issue labelled `known-issue`. A finding fixed before its change merges is recorded in that change, not here. Neither is a limit of a plan or unmerged PR: prefer fixing it in the plan, and if it is deferred, the PR that builds the behaviour opens its issue (see [Filing an issue](#filing-an-issue)). Design and maintenance cost belongs in the [technical debt register](tech-debt.md), and planned features in the [planned functionality index](PLANNED_FUNCTIONALITY.md); issues cross-link where they overlap.

The `known-issue` label is the fence. Anything without it is not part of this list, and CI does not treat its number as a known issue.

## Reading the list

Open issues with the `known-issue` label are the ones still outstanding. Filter by a priority label to see one priority. A planned fix stays open: say which OpenSpec change or pull request owns it in the issue body. Fixed and won't-fix issues are closed, so the number still resolves and is never reused.

```sh
gh issue list --label known-issue --state open --limit 200
gh issue list --label known-issue --label "priority: High" --state open
```

## Fields

The title is the defect in one line. The body holds the same fields the issue form asks for. Exactly one priority label is required; CI rejects a known issue with none or with more than one.

| Field | Values |
| --- | --- |
| Priority | Critical: reachable in normal use and risks wrong or lost data. High: reachable in normal use, with recoverable or visible effects. Medium: needs a rare combination of events, or affects development and CI only. Low: reachable only in fixtures or by deliberate misuse. |
| Area | The code and, where one applies, the spec capability whose behaviour the issue falls short of. |
| Reached by | The sequence of events that reaches it. |
| Impact | What goes wrong, and how likely it is in normal use. |
| Direction | The likely fix, when known. |
| Found in | The change or pull request that found it. |

The priority labels are `priority: Critical`, `priority: High`, `priority: Medium` and `priority: Low`.

## Filing an issue

File one when the defect exists in the branch you will merge into, or arrives with your PR. A limit of planned behaviour waits for the PR that builds it; until then it is recorded where [AGENTS.md](../AGENTS.md#known-issues) says, and behaviour still unbuilt at archive links its owning follow-up instead.

1. Search the open `known-issue` list so you do not file a second copy of one that already exists.
2. Open a [known-issue](https://github.com/MitchReyno/InvenTree-Importer/issues/new?template=known-issue.yml) from the form, or create it with the labels included:

   ```sh
   gh issue create --label known-issue --label "priority: Medium" --title "..." --body-file issue.md
   ```

   The form records the priority in the body and applies `known-issue`. Add the matching `priority:` label as well. The form cannot set that label from the dropdown, and CI requires it.
3. Mark a defect that sits at one code site with `TODO(#n): <what is wrong here>`, using the new issue's number, and list `#n` in the PR body and, for an OpenSpec change, in its `notes.md` open items.

GitHub's issue number is the id. There is no local claim file and no per-checkout counter. Two people can still describe the same defect; the search in step 1 is what keeps the list to one issue each.

## Closing an issue

A fix removes every `TODO(#n)` for that issue and says `Fixes #n` in the pull request. Merging into `main` closes the issue. Close a won't-fix with a comment that gives the reason (`gh issue close <n> --reason "not planned"`) and remove its TODOs in the same change. CI fails while a `TODO(#n)` names an issue that is closed, missing, or not labelled `known-issue`.

The check looks at the issues as they are now, not at a copy stored in the commit. A branch that still has a `TODO(#n)` after that issue was closed fails until the TODO is removed.

## Checks

`pnpm test:known-issues` runs the check against a stand-in issue list, with no network. CI runs that and then the check against the live issues, on every change. It fails when:

- a known issue has no `known-issue` label, or not exactly one of the four priority labels;
- a `TODO(#n)` names an issue that is missing from that list, or is not open;
- a `TODO(KI-…)` still uses the old file id.

`main` is the default branch, so `Fixes #n` on the merge commit closes the issue. The workflow's `issues: read` permission is what lets CI read the list.
