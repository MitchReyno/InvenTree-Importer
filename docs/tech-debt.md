# Technical debt

**Purpose** — Register technical debt and keep its issues accurate until the debt is cleared.

**Include** — What counts as debt, how to write, rank and connect Tech Debt issues, and how plans and pull requests keep them up to date.

**Exclude** — Follow [known issues](KNOWN_ISSUES.md) for the shared fields, labels, commands and closing keywords. Keep the design of a fix in its [OpenSpec change](openspec.md).

Every piece of technical debt is a GitHub issue of type **Tech Debt** with the `known-issue` label. There is no list in the repository, so the issues are the only record of what is owed and how far it has got.

```sh
gh issue list --label known-issue --state open --search 'type:"Tech Debt"' --limit 200
gh issue list --label known-issue --label frontend --state open --search 'type:"Tech Debt"' --limit 200
```

## What counts as debt

Debt is merged code, tests or tooling that works but makes later changes slower, riskier or harder to check. Choose the type by what someone would notice:

| What you found                                                                            | Record it as                                                    |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| It behaves correctly, but each change to it costs more than it should                     | Tech Debt                                                       |
| Someone can reach wrong behaviour, lost data or a misleading message                      | Bug, even when debt is the cause. Relate it to the debt         |
| A test is missing, flaky or proves too little                                             | Testing                                                         |
| It is too slow                                                                            | Performance                                                     |
| New behaviour someone wants                                                               | An [OpenSpec change](openspec.md), not an issue                 |
| A rule contributors must follow, or a limit accepted on purpose                           | The guide that owns the code, not an issue                      |
| Code that an active change already removes                                                | Nothing new. The change owns it                                 |

## Registering debt

Register debt when you find it and don't fix it in the same change, whatever its size.

1. **Check that it is real today.** Read the current code. Count the places, name the files and look for an active change that already covers it.
2. **Search open and closed issues** for the same code or cause. Update the existing issue if there is one.
3. **File it** as [known issues](KNOWN_ISSUES.md#filing-an-issue) describes, with `--type "Tech Debt"` and its [module labels](KNOWN_ISSUES.md#module-labels). Name the cost in the title, not the fix.
4. **Fill in the sections for debt:**
   - **Area:** the files or functions, by path. Avoid line numbers, which go stale.
   - **Reached by:** the kind of change that runs into it.
   - **Impact:** what it costs that change, with evidence such as the number of copies or a past failure.
   - **Direction:** the likely fix, and the OpenSpec change that plans it, if any.
   - **Found in:** the change that found it.
5. **[Connect it](#connecting-debt)** to related debt.

## Ranking debt

The Priority field ranks debt, so there is no separate order to maintain.

| Priority | For debt                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------- |
| Critical | Not used. Debt that risks wrong or lost data in normal use has a Bug                               |
| High     | It repeatedly causes defects that reach users, or blocks planned work                             |
| Medium   | Frequent changes run into it, or it has let a defect through                                      |
| Low      | It is occasional or cosmetic, or few changes touch the code                                       |

Set Effort when the size is clear. A parent's Effort covers what is left across its sub-issues.

## Connecting debt

Debt is easier to rank and clear when related pieces are visible together. Connect what your search finds:

- **Part of a larger piece:** make it a sub-issue. File large debt as a parent that states the overall cost and direction, with a sub-issue for each part that can be cleared on its own.
- **Several issues with one cause:** when no parent exists, file one for the shared cause and add them as sub-issues.
- **Overlapping, but neither contains the other:** relate them. Do this for a Bug or Testing issue the debt causes, too.
- **One has to be cleared first:** use a blocked-by link.

Leave an issue unconnected when nothing is related. Do not invent a parent for a single issue. [Filing an issue](KNOWN_ISSUES.md#filing-an-issue) gives the commands for each link.

## Tracking debt until it is cleared

- **Planning:** the proposal links the issue, and the issue's Direction links the change. The change owns the design and tasks. The issue keeps the cost and what is left.
- **Starting:** set the status to In progress, as for [any known issue](KNOWN_ISSUES.md#starting-a-fix).
- **Part delivered:** the pull request says `Related: #n`. After it merges, edit the issue so its title, Area and Impact describe only what is left. File a remaining part as a sub-issue when it can be cleared on its own.
- **Cleared:** the pull request that clears the last of it says `Fixes #n`. Close a parent when its last sub-issue closes and nothing else in it is left.
- **No longer relevant:** when the code has gone or the cost has, close the issue as not planned with a comment that says what changed.

Before planning or starting work on an issue, check its text against the current code and correct it first. Debt issues go stale as the code around them moves.
