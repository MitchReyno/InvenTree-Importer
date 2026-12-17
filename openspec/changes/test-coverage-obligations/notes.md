# Implementation notes

The plan is written and no implementation has started. Planning was asked for on 2026-12-17; the owner's three decisions are in the proposal.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-17T15:40+11:00, planning:** The intake server's unit and policy coverage is 34.5 percent of lines, against 89 to 94 percent in the other four suites. The cause is what is measured, not what is tested: its SQL and route code is run by integration and functional tests, which no coverage run sees yet. A unit floor on that code would have put about 200 data-layer files in debt and pushed later work toward unit tests that fake the database. The design measures those files on unit and integration coverage together, and gives them no floor until the integration tier is measured (task 7).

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

## Open items

- The drafted core-flow list in the design is for the owner to edit before task 5.
- Whether `add-test-coverage` task 4 merges while this change is active decides whether task 7 is delivered here or moves to BI-067.
- [#962](https://github.com/MitchReyno/InvenTree-Importer/issues/962): coverage leaves out source a test runs only in a child process, which is why functional tests are held by the flow register and not measured.
