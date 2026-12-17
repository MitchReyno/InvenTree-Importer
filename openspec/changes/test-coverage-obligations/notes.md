# Implementation notes

The plan is written and no implementation has started. Planning was asked for on 2026-12-17; the owner's three decisions are in the proposal.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-17T15:40+11:00, planning:** The intake server's unit and policy coverage is 34.5 percent of lines, against 89 to 94 percent in the other four suites. The cause is what is measured, not what is tested: its SQL and route code is run by integration and functional tests, which no coverage run sees yet. A unit floor on that code would have put about 200 data-layer files in debt and pushed later work toward unit tests that fake the database. The design measures those files on unit and integration coverage together, and gives them no floor until the integration tier is measured (task 8).

## Decisions made during implementation

None yet.

## Review record

- **2026-12-17T15:55+11:00, adversarial pass before round 1 (draft plan, before the first commit):** read the design as someone refactoring, deleting code and adding a spec.
  - Deleting covered code from a listed file lowered its percentage and failed a no-drop rule, though nothing got worse. The entry now records uncovered lines and branches, which a deletion does not raise.
  - Splitting an untested file, or moving an untested function, made a new file that owed everything, under a list that could only lose entries. The rule is now per package: the totals do not rise above the base branch's, and entries may move within that. The trade this allows (a new untested file for a deleted one) is stated as accepted, since the list's diff shows it.
  - The changed-lines rule counted a moved function as new uncovered lines. Lines whose text the same pull request removes are left out.
  - A hand-added debt entry for an existing file was not refused by the first wording, which only refused entries for new files. The per-package totals cover it.
  - `frontend-api-access` was in neither the flow list nor the no-flow list, which the planned check would itself have failed. Added to the no-flow list with its reason.
  - Checked and left: a schema file with no function body owes no unit test (recorded as a risk); the frontend's floor counts every Vitest project, feature tests included, as its coverage run does today.

- **2026-12-17T16:35+11:00, round 1 (GPT-6.2 Sol, `d0bd99f30`):** eleven blocking findings and three minor ones. All were limits of the plan, so each is fixed in the plan and none is a known issue.
  1. The ratchet refused its own later baselines (flow debt in task 5, the data-layer floor after enforcement) and refused a split, because the count of test-owing entries rose. Now: the list's header names its kinds, a kind new to the comparison is not compared, and a new test-owing entry names the entry it came `from`.
  2. The base comparison was skipped in exactly the CI jobs that need it, which check out one commit. Now: one comparison commit is defined (the merge commit's first parent), the jobs fetch it, and an unreadable one fails on a pull request.
  3. Making the check required could strand open pull requests, and the evidence window was both a prerequisite and a step. Now: the static part and the coverage part are separate tasks, a rollup job reports on every pull request event, and it becomes required only after the window and after every open pull request has a result.
  4. A suite that died with no report failed the job before the checker could skip it. Now: the runner writes each suite's final outcome to a file and retries once, and the rollup follows the checker.
  5. The file classes missed effectful top-level code and disagreed with the coverage excludes. Now: one shared inventory, a top-level statement makes a file logic, and the `contracts` HTTP trigger is dropped because that client is generated.
  6. "Unit coverage" was not what the reports hold, and a combined figure cannot show that an integration test reaches a file. Now: the figure is the package's fast suite, stated per package, and task 8 adds a separate measured-reach rule with a unit-covered, integration-uncovered control.
  7. The SQL trigger missed repositories that go through `queryDatabase`, and the reused import walk stops at support modules. Now: `*.repository.ts` and the `src/db/` helpers are triggers, the checker has its own walk through production source, and task 3 checks for misses.
  8. Matching moved lines by text let one removed line exempt many. Now: runs of three or more lines, matched once, with indentation stripped.
  9. A flow could be dropped silently, and the planning rule demanded a new functional test where an existing flow test already covers the change. Now: flows leave only through a `retired` list, and a plan names existing or new evidence.
  10. The drafted flows misdescribed bootstrap and missed three outcomes. Now: `access-bootstrap` is reworded, and `settings-inventory`, `capture-proposed-values` and `vm-setup` are added.
  11. The move's comparison needs a path mapping, and the placement check treats all of `test-kit/src` as support. Both are now in task 1.
  - Minor: the frontend counts were stale (nine feature tests, 297 test files, 622 source files) and the counting filters are now stated; the unit suffixes are listed per package; task 4 depends on task 3; BI-066 no longer says the list only shrinks.

- **2026-12-17T16:50+11:00, impact check of the round 1 fixes:**
  - Readers of the changed rules: `tasks.md` acceptance in tasks 2, 3, 4, 5, 7 and 8 was rewritten against the new rules; the proposal's impact and assumptions, the follow-up's README and BI-066 were updated. Search used: `grep -n "task [0-9]"` and `grep -n "no-drop\|only shrink\|functional test"` over the change, the follow-up and the index; every match was read.
  - Siblings: the split into a static task and a rollup task renumbered tasks 7 and 8 and added PR-G; each reference to the old numbers was updated (proposal open decisions, design risks, the follow-up README).
  - Order: the static part now holds rules 3 to 6, which need only the two lists, so they run on drafts; the coverage part holds the floor, rule 2 and changed lines.

- **2026-12-17T16:55+11:00, adversarial pass before round 2:** tried the new rules against a later task, a split and the rollup.
  - Task 8 would have failed rule 4: giving trigger files a floor raises the `floor` sums, a kind already enrolled. It now has its own kinds, `data-floor` and `integration-reach`, and rule 4 sums per kind.
  - Splitting a file that has a unit test but is under the floor made a new file with no test and no `from` to claim. The design now says that split needs a test or a `tested-by` entry.
  - A pull request could add a made-up kind to the header to escape rules 4 and 5. An unknown kind now fails.
  - The rollup passes when the coverage jobs are skipped, so the skipped-jobs fault in #913 would pass it too. Recorded as a risk; not fixed here.
  - Checked and left: a moved function of fewer than three lines counts as new code; a pull request that edits the debt list selects every suite, so a recorded figure meets a measurement before merge.

## Open items

- The drafted core-flow list in the design is for the owner to edit before task 5.
- Whether `add-test-coverage` task 4 merges while this change is active decides whether task 8 is delivered here or moves to BI-067.
- [#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962): coverage leaves out source a test runs only in a child process, which is why functional tests are held by the flow register and not measured.
- [#913](https://github.com/MitchReyno/InvenTree-Importer/issues/913): a push and a mark-ready together can skip jobs on a mergeable pull request. The coverage rollup would pass in that case, as the design's risks record.
