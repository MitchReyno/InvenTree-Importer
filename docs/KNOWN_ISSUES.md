# Known issues

**Purpose** — Track defects and technical debt in merged code from discovery through closure.

**Include** — How to check for duplicates, state an issue's origin, set its type, priority and effort, link related work and keep code markers in sync.

**Exclude** — Keep proposed behaviour and limits of unbuilt changes in the [OpenSpec plan](openspec.md).

Known issues are defects, unhandled cases and technical debt that a change found and deliberately left for follow-up, so none is lost when a review loop is scoped.
Each one is a GitHub issue labelled `known-issue`. A finding fixed before its change merges is recorded in that change, not here.
Neither is a limit of a plan or unmerged PR: prefer fixing it in the plan, and if it is deferred, the PR that builds the behaviour opens its issue (see [Filing an issue](#filing-an-issue)).
Technical debt of any size is tracked here as Tech Debt issues, from one awkward helper to a cost that crosses modules. [Technical debt](tech-debt.md) says what counts, how to rank it and how to keep an issue current.
Planned features belong in the [OpenSpec changes](openspec.md).

The `known-issue` label is the fence. Anything without it is not part of this list, and CI does not treat its number as a known issue.

## Reading the list

Open issues with the `known-issue` label are the ones still outstanding. Filter by the Priority field to see one priority.
A planned fix stays open: say which OpenSpec change or pull request owns it in the issue body. Its status is In progress while a change that will fix it is underway, and Backlog until then.
Fixed and won't-fix issues are closed, so the number still resolves and is never reused.

```sh
gh issue list --label known-issue --state open --limit 200
gh issue list --label known-issue --state open --search 'type:"Tech Debt"' --limit 200
gh issue list --label known-issue --label intake-server --state open --limit 200
```

## Fields

The title is the problem in one line. The body is one heading per section, the same sections the issue form asks for. Do not write those sections as a bullet list.
The Priority field is required. CI rejects a known issue whose Priority is missing or not one of the four values, and one that still carries a `priority:` label.

| Field       | Values                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Type        | Required. Bug, Performance, Missing Functionality, Testing or Tech Debt. The form sets Bug; change it for a performance problem, missing functionality, a fault or gap in the tests, or code that works but makes later changes harder. Task and Feature are not known issues.                                                                                                                                         |
| Priority    | Required, on the Priority field. Critical: reachable in normal use and risks wrong or lost data. High: reachable in normal use, with recoverable or visible effects. Medium: needs a rare combination of events, or affects development and CI only. Low: reachable only in fixtures or by deliberate misuse. For Tech Debt, use [its own ranking](tech-debt.md#ranking-debt) instead. Do not add a `priority:` label. |
| Effort      | XS, S, M, L or XL. Set it at filing when the size is clear from what is already known ([Estimating effort](#estimating-effort)). Leave it unset when sizing would need investigation.                                                                                                                                                                                                                                  |
| Start date  | Optional. Set it only when work is scheduled to begin. Most issues leave it empty.                                                                                                                                                                                                                                                                                                                                     |
| Target date | Optional. Set it only when there is a date the issue is expected to be finished. Most issues leave it empty.                                                                                                                                                                                                                                                                                                           |
| Area        | The code and, where one applies, the spec capability whose behaviour the issue falls short of.                                                                                                                                                                                                                                                                                                                         |
| Reached by  | The sequence of events that reaches it. For Tech Debt, the work that runs into it.                                                                                                                                                                                                                                                                                                                                     |
| Impact      | What goes wrong, and how likely it is in normal use. For Tech Debt, what it costs that work.                                                                                                                                                                                                                                                                                                                           |
| Direction   | The likely fix, when known. Omit the heading when it is not.                                                                                                                                                                                                                                                                                                                                                           |
| Found in    | The change or pull request that found it, or how it was found outside one, such as in normal use of a given commit.                                                                                                                                                                                                                                                                                                    |
| Origin      | Required. `Introduced` or `Pre-existing`, relative to the whole change that found it, then how you know, and the pull request that introduced it when easily found. See [Stating the origin](#stating-the-origin).                                                                                                                                                                                                     |

## Stating the origin

Every issue says whether the change that found it also caused it. Work it out before filing. The change is the whole piece of work, including every pull request that delivers it:

- **Introduced:** the change causes the problem, or makes an older one worse, more likely or newly reachable. A gap in behaviour the change adds is introduced too. For an older problem, say what was already there and what the change altered.
- **Pre-existing:** the change neither causes the problem nor makes it worse. Examples are a problem that was there before the change started, what is left of one the change only partly fixes, and one that unrelated work merged into `main` in the meantime.

Start the Origin section with one of those two words, then give the evidence in a sentence. Name the part of the change that causes the problem, or show that it happens without the change: in the code before the change started, or in unrelated work merged since.
Also name the change that introduced the problem, ideally by pull request number, when that is easy to determine:

- For an introduced issue, it is the pull request that causes it: normally your own, or an earlier one of the same change.
- For a pre-existing one, a quick `git blame` or `git log -S` on the code usually gives it, because squash merges put the number in the commit title. Check that the commit caused the problem and did not only move or reformat the code.
- Leave it out when a quick look does not settle it. Do not investigate further or guess.

If you cannot show that the change did not cause the problem, write `Introduced` and say what is uncertain. Correct the section if later evidence settles it.

A review after merge judges the origin against the merged change it reviews, so a defect that change caused is `Introduced`. An issue found outside any change, such as in normal use, is `Pre-existing`.

An issue's Found in and Origin describe how it was first found, so leave them alone when a later change runs into the same issue. If that change makes it worse, add a comment to the issue naming the pull request and what it altered, update Priority when needed, and list the issue as introduced in that pull request.

Use the same two words wherever a change reports an issue, always relative to that change, and keep the two groups apart:

- the PR description, which lists introduced and pre-existing issues separately, and says why each introduced one was left;
- the open items and review rounds in an OpenSpec change's `notes.md`;
- review findings, and the final report to whoever asked for the work.

Do not call an issue simply "found" or "new", because neither says which it is. Issues filed before this rule may have no Origin. Add it when you update one and the answer is known.

## Module labels

Tag every known issue, whatever its type, with a GitHub label for each module most relevant to it, so the list can be filtered by the code someone is about to change.
These are ordinary labels, not an issue field or a section of the body. Each is named after the module's directory: `backend`, `contracts`, `e2e`, `frontend`, `intake-server`, `media-decoder`, `test-kit` or `tooling`. Use `tooling` for CI workflows and root scripts, and the `documentation` label for guides and plans.

Choose the modules where the problem sits or the fix belongs, usually one or two. Do not label every module that is merely affected. For a parent issue, use the modules its sub-issues cover.
Add no module label when none fits.

## Estimating effort

The person or agent who files an issue has just read the code around it, so that is the cheapest moment to size the fix. Set the Effort field then, from the issue's own Area and Direction and what the review already showed.

| Effort | Roughly                                                                         |
| ------ | ------------------------------------------------------------------------------- |
| XS     | Under an hour: a line of documentation, one test, a one-site fix                |
| S      | A few hours: one file or one helper, with its tests                             |
| M      | A day or two: several files, or a fixture or harness that other tests depend on |
| L      | Several days: crosses modules, or needs a plan of its own                       |
| XL     | A week or more                                                                  |

Give the estimate only when it takes almost no extra work. Do not read more code, run anything or investigate in order to size an issue. Leave Effort unset when:

- the fix is not known, so the issue has no Direction;
- the cause still has to be found, as with an intermittent failure;
- the scope is open-ended, or the work depends on something outside the repository that is not known yet. A fix that only waits, such as a version bump after an upstream release, can still be sized.

An unset Effort means "not sized yet". A guess is worse than a blank, because the field is read to plan work.

## Filing an issue

File one when the problem exists in the branch you will merge into, or arrives with your PR. A limit of planned behaviour waits for the PR that builds it; until then it is recorded where [AGENTS.md](../AGENTS.md#known-issues) says, and behaviour still unbuilt at archive links its owning follow-up instead.

1. Search before filing. Look through open and closed issues, not only the open `known-issue` list, using the distinctive words of the problem.
   A closed issue still counts: comment on it, or reopen it when the problem is still present, instead of creating another number.
   File a new issue only when none of the matches is this problem.

   ```sh
   gh issue list --state all --search "reap deadline" --limit 20
   gh issue list --label known-issue --state open --limit 200
   ```

2. Open a [known-issue](https://github.com/MitchReyno/InvenTree-Importer/issues/new?template=known-issue.yml) from the form, or create it with the type and labels included. Repeat `--label` for each relevant [module](#module-labels):

   ```sh
   gh issue create --type Bug --label known-issue --label intake-server --title "..." --body-file issue.md
   ```

   The form sets the type to Bug and applies `known-issue`; add the module labels yourself. Change the type to Performance, Missing Functionality, Testing or Tech Debt when that fits better. A body file uses a heading for each section:

   ```markdown
   ### Priority

   Medium

   ### Area

   The code, and the spec capability where one applies.

   ### Reached by

   The sequence of events that reaches it. For Tech Debt, the work that runs into it.

   ### Impact

   What goes wrong, and how likely it is in normal use. For Tech Debt, what it costs that work.

   ### Found in

   The change or pull request that found it, or how it was found outside one.

   ### Origin

   Pre-existing, introduced by #123. The same check was missing before this change started.
   ```

   Add a `### Direction` heading only when the likely fix is known. The form writes the same headings from its fields.

3. Set the Priority field to the same value as the Priority heading. Do not add a `priority:` label. Estimate the effort and set the Effort field when the size is clear from what you already know ([Estimating effort](#estimating-effort)); otherwise leave it unset.
   Leave Start date and Target date empty unless a real date applies.

   ```sh
   number=123
   issue_id=$(gh issue view "$number" --json id --jq .id)
   priority=Medium
   ids=$(gh api graphql -f query='
     query($owner: String!, $repo: String!) {
       repository(owner: $owner, name: $repo) {
         issueFields(first: 20) {
           nodes {
             ... on IssueFieldSingleSelect { name id options { name id } }
           }
         }
       }
     }' -f owner=MitchReyno -f repo=InvenTree-Importer)
   field_id=$(printf '%s' "$ids" | jq -r --arg name Priority '.data.repository.issueFields.nodes[] | select(.name == $name) | .id')
   option_id=$(printf '%s' "$ids" | jq -r --arg name Priority --arg option "$priority" '.data.repository.issueFields.nodes[] | select(.name == $name) | .options[] | select(.name == $option) | .id')
   gh api graphql -f query='
     mutation($issue: ID!, $field: ID!, $option: ID!) {
       setIssueFieldValue(input: {
         issueId: $issue
         issueFields: [{ fieldId: $field, singleSelectOptionId: $option }]
       }) { clientMutationId }
     }' -f issue="$issue_id" -f field="$field_id" -f option="$option_id"
   ```

   Effort uses the same call with the Effort field and one of its options (XS, S, M, L or XL). A date field takes `dateValue` (`YYYY-MM-DD`) instead of `singleSelectOptionId`.

4. Link the issues that belong together. A relationship is for an overlap: neither issue is part of the other, and neither has to be finished first.
   A blocked-by link is for a real dependency. A sub-issue is for a part of a larger issue, such as one site of a problem that has several, and not for a cross-reference.
   `--parent` and `--blocked-by` on `gh issue create` set those at filing. For issues that already exist, `issueId` on `addSubIssue` is the parent:

   ```sh
   parent=$(gh issue view 100 --json id --jq .id)
   child=$(gh issue view 123 --json id --jq .id)
   gh api graphql -f query='
     mutation($parent: ID!, $child: ID!) {
       addSubIssue(input: { issueId: $parent, subIssueId: $child }) { clientMutationId }
     }' -f parent="$parent" -f child="$child"
   ```

   `addRelatesTo` takes `issueId` and `relatedIssueId`. `addBlockedBy` takes `issueId` for the blocked issue and `blockingIssueId` for the one that blocks it.

   For Tech Debt, do this whenever another debt issue is related; see [Connecting debt](tech-debt.md#connecting-debt).

5. Mark a problem that sits at one code site with `TODO(#n): <what is wrong here>`, using the new issue's number, and list `#n` under its [origin](#stating-the-origin) in the PR body and, for an OpenSpec change, in its `notes.md` open items.

GitHub's issue number is the id. There is no local claim file and no per-checkout counter. Two people can still describe the same problem; the search in step 1 is what keeps the list to one issue each.

## Starting a fix

When a change starts and its outcome is fixing the issue, set the issue's status to In progress. Do this at the start of the change, for each issue that change will fix.
Filing the issue, or leaving it for follow-up, keeps the status at Backlog. If the change stops without a fix, set the status back to Backlog.

```sh
number=123
issue_id=$(gh issue view "$number" --json id --jq .id)
statuses=$(gh api graphql -f query='
  query($owner: String!, $repo: String!) {
    repository(owner: $owner, name: $repo) {
      planningStatuses(first: 20) {
        nodes { id name }
      }
    }
  }' -f owner=MitchReyno -f repo=InvenTree-Importer)
status_id=$(printf '%s' "$statuses" | jq -r '.data.repository.planningStatuses.nodes[] | select(.name == "In progress") | .id')
gh api graphql -f query='
  mutation($issue: ID!, $status: ID!) {
    setIssueStatus(input: { issueId: $issue, statusId: $status }) { clientMutationId }
  }' -f issue="$issue_id" -f status="$status_id"
```

Backlog uses the same call with the name Backlog.

## Changes that fix issues

A change whose main goal is to resolve issues should leave fewer problems than it started with, so its review bar is somewhat higher than for feature work.

- **Try not to introduce new issues.** Fix what the fix itself causes before merging. Prefer a different or smaller fix over one that swaps one defect for another.
- **This is a goal, not a hard rule.** Some fixes cannot avoid leaving something behind. File it as `Introduced`, and say in the PR why it could not reasonably be avoided and why merging is still better than leaving the original issue.
- **Block on more.** An introduced issue of Medium priority or above blocks the merge unless the PR gives that reason. A Low one may be left, with the same reason. Feature work keeps the bar agreed for that change.
- **Treat an uncertain origin as introduced.** It blocks in the same way until evidence shows the fix did not cause it. If a reasonable check cannot settle that, the PR may give what was checked and why merging is still better, in place of why it could not be avoided.
- **Review the fix, not only the diff.** Check that it removes the cause rather than one symptom, that sibling sites follow the same rule, and that a regression test fails without it.

Pre-existing issues found along the way do not block the fix. File them separately, unless they share the cause being fixed and belong in the same change.

## Closing an issue

A fix removes every `TODO(#n)` for that issue and says `Fixes #n` in the pull request. Merging into `main` closes the issue.
Close a won't-fix with a comment that gives the reason (`gh issue close <n> --reason "not planned"`) and remove its TODOs in the same change.
CI fails while a `TODO(#n)` names an issue that is closed, missing, or not labelled `known-issue`.

Only the pull request that delivers the fix uses a closing keyword: `fix`, `close` or `resolve` in any form or case (`fixes`, `closed`, `Resolves`), with or without a colon, before `#n`, `owner/repo#n` or an issue URL.
GitHub closes the issue on merge when the keyword is in the PR body (outside code blocks) or in a commit message that lands on `main`, even in a sentence about future work.
This repository's squash merges use the PR title as the commit title, so the title counts too. A plan, docs or partial PR writes `Planned fix for #n` or `Related: #n` instead.
When docs alone fix the issue, write `Related: #n` and close it by hand after the merge (`gh issue close <n>`), because CI rejects a closing keyword on a docs-only PR.
`Planned fix: #n` is itself a closing keyword. CI enforces this on pull requests; see [Checks](#checks).

The check looks at the issues as they are now, not at a copy stored in the commit. A branch that still has a `TODO(#n)` after that issue was closed fails until the TODO is removed.

## Checks

`pnpm test:known-issues` runs the check against a stand-in issue list, with no network. CI runs that and then the check against the live issues, on every change. It fails when:

- a known issue has no `known-issue` label, its Priority field is not Critical, High, Medium, or Low, or it still has a `priority:` label;
- a `TODO(#n)` names an issue that is missing from that list, or is not open;
- a `TODO(KI-…)` still uses the old file id.

On a pull request, CI also lists the issues it would close (GitHub's closing references, which cover body keywords and manual links, plus closing keywords it finds in the PR's current title and its commit messages) and fails when:

- the pull request changes only docs, plans or comments, by the same rules that select CI's test jobs in `.github/scripts/ci_paths.py`. A skill's `SKILL.md` counts as code, since it selects the skill mirror check;
- a `TODO(#n)` for an issue it closes is still in the tree.

It runs in its own workflow, `closing-references.yml` (the **Closing references** check), on every push to the PR and again when its title or body is edited; an edit reruns nothing else.
A manual link added from the PR sidebar triggers no workflow, so it is checked only on the next push or edit; rerun the **Closing references** check after adding one.

`main` is the default branch, so `Fixes #n` on the merge commit closes the issue. The workflow's `issues: read` permission is what lets CI read the list, and `closing-references.yml`'s `pull-requests: read` lets it read the closing references.
