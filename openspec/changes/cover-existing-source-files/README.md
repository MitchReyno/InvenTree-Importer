# cover-existing-source-files

Write the tests that existing source files and core flows lack, working down the debt list that [`test-coverage-obligations`](../test-coverage-obligations/) creates. This is BI-067. The owner named it on 2026-12-17 as a possible follow-up: that change holds today's gaps with a ratchet and writes no missing test.

Not planned yet. Plan it once the debt list exists, since the list is its scope. Nothing here has been implemented.

## What the plan must settle

- **Order.** The debt list will hold several hundred entries, most in the intake server. Decide what goes first: core flows with no functional test, then data-layer files with no integration test, then unit gaps by area, or another order.
- **Size of each step.** One area or one kind of debt per pull request, so that each is reviewable and the list shrinks steadily.
- **Tests worth having.** An entry is cleared by a test that would fail if the code broke. The plan says how each batch shows that, and when a file should leave the list by another route: split up, deleted, or registered as an entry point.

## Limits it inherits

- If `add-test-coverage` task 4 has not merged when `test-coverage-obligations` is ready to archive, that change's task 8 (a floor for SQL, route and workflow files, and measured proof that integration tests reach them) moves here.
- If the coverage rollup never proves steady enough to require, that change's step 7.7 (making it a required check) moves here with the known issues that explain why.
