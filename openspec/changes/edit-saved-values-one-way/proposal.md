# Change proposal

## Problem and intended outcome

Agents and other tabs change a batch while an operator edits it. Each form works out for itself what is unsaved, what changed since and whose value it holds. They do it in 17 different ways, in 40 places. Each fix mends one form, and the next defect is the same one somewhere else.

After this change:

- One store on the page holds every edit: the saved value it started from and what the operator chose.
- One rule says whether it is unsaved, and whether the saved value changed since.
- The server makes the same comparison in the transaction that saves, and refuses a save over a value that changed.
- A form only draws the value, the choice and the question.

## Change identity and linked items

- Canonical change name: `edit-saved-values-one-way`.
- Tech Debt: [#1937](https://github.com/MitchReyno/InvenTree-Importer/issues/1937), with the issues below related to it.
- Trial: `settings-name-what-they-replace`, for the batch settings, in [#1942](https://github.com/MitchReyno/InvenTree-Importer/pull/1942) and then [#1912](https://github.com/MitchReyno/InvenTree-Importer/pull/1912). This plan starts from its shared rule, and doesn't change it.
- Replaces the plan in [#1693](https://github.com/MitchReyno/InvenTree-Importer/pull/1693), `forms-keep-their-revision`, closed unmerged. [The design](design.md#why-the-last-plan-stopped-and-this-one-may-not) says what is different.
- Planned fix for these, all `Pre-existing` but #1968, which #1953 introduced:

| Issue                                                                 | What is wrong                                                        | Fixed by         |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------- |
| [#1426](https://github.com/MitchReyno/InvenTree-Importer/issues/1426) | A field goes on showing a value another tab put back                 | PR-A, PR-B       |
| [#1900](https://github.com/MitchReyno/InvenTree-Importer/issues/1900) | The page asks to discard an edit that is already saved               | PR-A, PR-B       |
| [#1908](https://github.com/MitchReyno/InvenTree-Importer/issues/1908) | A choice goes blank when the new record it names is retired          | PR-B             |
| [#1931](https://github.com/MitchReyno/InvenTree-Importer/issues/1931) | Some picks are never counted as unsaved                              | PR-C, PR-E, PR-F |
| [#1905](https://github.com/MitchReyno/InvenTree-Importer/issues/1905) | Unsaved work in a lot is lost when another tab retires the lot       | PR-E             |
| [#1946](https://github.com/MitchReyno/InvenTree-Importer/issues/1946) | A choice whose save landed, but whose answer was lost, stays unsaved | PR-B             |
| [#1968](https://github.com/MitchReyno/InvenTree-Importer/issues/1968) | A mapping read just before another edit in the form is dropped       | PR-B             |
| [#1698](https://github.com/MitchReyno/InvenTree-Importer/issues/1698) | Saving one thing on Processing drops what is typed elsewhere there   | PR-H             |

\#1676 and #1694 belong to the trial. #1531 and #1863 are fixed. #1427 and #1476 were fixed by #1907, and the rules of all four carry over.

## Current behavior and evidence

What five fixes taught:

| Fix          | What went wrong                                                        | What it means here                                            |
| ------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| #1863        | A record still being read was saved over a newer value, without asking | The edit starts at the pick, and carries its base from then   |
| #1531        | A refused save looked accepted, found while its pickers were fixed     | A save has three results: saved, refused and not known        |
| #1427, #1476 | A form lost unsaved work, or stayed empty, when its subject went       | Whether a form stays depends only on whether it holds an edit |
| #1900        | A form reported "unsaved", and nothing took it back                    | "Unsaved" is worked out, never reported                       |
| #1905        | The parent closed the form, though the form knew it had unsaved work   | The edit must live above the form                             |
| #1676, #1694 | The page's own idea of "newest" decided what was written               | The page says what it replaces, and the server decides        |

What the code does today, by search at `d2ba31bf0`. [The design](design.md#every-holder-today) has the full list.

- 17 mechanisms hold 40 edits to saved values. Two kinds of pick, in five places, are never counted as unsaved.
- Props and callbacks that pass "unsaved" up the page appear on 173 lines.
- The server compares a value for most Records fields, stock details and regions. For a lot's quantity, location and Part, a Part's whole choice, a group's name, a file's note and a region's readings it compares only the revision of the whole batch or its files.
- An unsaved edit stops the page from taking newer values: the batch on Processing, Review and Capture's settings, and the files wherever they are shown. That protects the edit, and hides what changed.

Not verified: #1905, #1908 and #1931 were found by reading the code. Each is reproduced with a failing test before its fix.

## Scope and non-goals

In scope: every form on a batch page that replaces a saved value, the page's list of unsaved work, and the server's comparison for each value.

Not in scope:

- Sending a command once after a lost reply when it isn't an edit: #1695, #1855 and #1561.
- The settings pages. Agents has one form with its own rule. The InvenTree token can't be read back, so there is nothing to compare. Batch defaults isn't on a batch page, and its server has no key to try a save again with, so #1404 gets a fix of its own.
- Bulk edit and Restructure. They compare a preview, which is the right check for many lots at once. They only join the list of unsaved work.
- Files selected to group or move, and lots ticked to add to InvenTree. They choose what a command acts on, and aren't a value.
- Keeping unsaved edits through a browser reload, as now.
- Changing what any value means, or how a form looks beyond the one notice.

## Reuse and dependency assessment

Checked 2027-01-02.

| Option and relevant version                                                    | Goal fit and strengths                                                                                    | Limitations, risks and total adoption cost                                                                                       | Primary evidence and date checked                                                              | Unknowns / proof of fit                                          |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| One store over the trial's rule (recommended)                                  | One answer for every form. An edit outlives its form. The page and the server run the same comparison     | Every form moves, in nine PRs. Old and new ways exist together meanwhile                                                         | `contracts/src/replaced-value.ts` on the trial's branch, `frontend/src/records/field-draft.ts` | Whether it makes forms smaller. The first stop point measures it |
| Server comparison only, and leave the forms                                    | Nothing can be saved over an unseen value. Three PRs. Unrelated changes still refuse a save on some forms | Fixes none of the issues above. Lost edits, blank choices and wrong "unsaved" remain, and the next form is an eighteenth way     | The server's checks, listed in the design                                                      | None                                                             |
| One hook in each form, and no store                                            | Smaller first step. Close to `useFieldDraft` now                                                          | The edit still goes when its form does, so #1698 and #1905 each need more. "Unsaved" still has to be passed up                   | `useKeptForm`, which needed 15 review rounds to keep forms open                                | None                                                             |
| React Hook Form's `values` with `keepDirtyValues` (in use here for some forms) | Keeps typed fields when new values arrive                                                                 | It doesn't say that the value under a typed field changed, and its state goes with the form                                      | [useForm](https://react-hook-form.com/docs/useform), since 7.41.0                              | None                                                             |
| TanStack DB                                                                    | A change carries the original item, and a manual transaction can hold a draft                             | A new data layer under every read. Its guide describes no check that the original changed since, so the rule would still be ours | [Mutations](https://tanstack.com/db/latest/docs/guides/mutations)                              | Not tried. Its release status wasn't checked                     |

Recommended: the store. The server-only option is the real alternative, and it is also what remains if this stops early, because PR-D and the server half of PR-F and PR-G stand alone.

## Capabilities

### New capabilities

- `saved-value-edits`: what an edit of a saved value promises on any page of a batch.

### Modified capabilities

- `review-records`: a record edit is refused when the value it replaces changed, and not when only the batch did. The button is **Use the saved one**.

Each later PR checks the specs of the page it moves, and changes a requirement there when one says otherwise. `capture-batch-settings` and `processing-workspace` are the likely ones.

## Impact and dependencies

Frontend, contracts and intake-server. No stored shape changes and no migration. Each PR that changes an edit's request raises the client level.

The trial's first PR, #1942, must merge first, since it adds `mayReplace` and the server's check. The page's half of the rule, `valueStanding`, is in #1912. PR-A takes it from there as it is, unless #1912 has merged by then. The moves of bi-081 (#1787, #1794 and #1797) have merged, and this builds on them.

## Open decisions and assumptions

Mitch decided on 2027-01-02. **PR-A to PR-C, which is Records, are approved.** Nothing from PR-D on is. After PR-C the work stops, and the measurements for the [first stop point](design.md#when-to-stop) go to Mitch, who decides what follows.

The choices, each as decided:

1. **When another tab changed the same value:** one notice on every form, "Saved as X since you began. **Keep mine** or **Use the saved one**". Some forms now say "Save again to replace", without showing the newer value.
2. **When another tab changed something else in the batch:** the save goes through by itself. It is so now in Review's lots, on the Map and on Examine. Records, files and instructions refuse today, and stop refusing as they move. The batch settings ask, and would stop if their form moves in PR-I.
3. **While something is unsaved:** the rest of the page shows the newest batch. Now Processing and Review's lots stay on the older one. Records and the Map already follow. This starts in PR-E, so it waits for the next decision.
4. **A form with several values, where one changed elsewhere:** nothing is saved until the operator answers for that one.
5. **Leaving a lot or a record with something unsaved:** the page asks, as now. The edit isn't kept for later, because one nobody can see is easy to forget.
