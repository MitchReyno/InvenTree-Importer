# bi-067-cover-existing-source-files

Write the tests that existing source files and core flows lack, working down the gap list and the under-covered report that [`bi-066-test-coverage-obligations`](../bi-066-test-coverage-obligations/) creates. This is BI-067. The owner named it on 2026-12-17 as a possible follow-up: that change holds today's gaps with a ratchet and writes no missing test.

Not planned yet. Plan it once the gap list and the report exist, since they are its scope. Nothing here has been implemented.

## What the plan must settle

- **Order.** The gap list will hold several hundred entries, most in the intake server. Decide what goes first: core flows with no functional test, then data-layer files with no integration test, then unit gaps by area, or another order.
- **Size of each step.** One area or one kind of gap per pull request, so that each is reviewable and the list shrinks steadily.
- **Tests worth having.** An entry is cleared by a test that would fail if the code broke. The plan says how each batch shows that, and when a file should leave the list by another route: split up, deleted, or registered as an entry point.

## Limits it inherits

- `bi-066-test-coverage-obligations` keeps its task 9 (measuring the integration level for SQL, route and workflow files), because `add-test-coverage` task 4 has merged.
- Making those integration-level measures fail the `Coverage` job is this item's in any case: that change only reports them. First, open pull requests are surveyed: read the Coverage job's report from a CI run on each one's current head, leave out runs that did not measure the level, and check that each reported violation is a true one. The job itself stays advisory.
- Holding old code's coverage where it is, once it has been brought up. `bi-066-test-coverage-obligations` gates only the lines a pull request writes.
