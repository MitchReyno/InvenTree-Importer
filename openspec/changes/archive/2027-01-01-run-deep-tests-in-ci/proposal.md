# Run deep tests in CI

## Why

`deep.yml` and `ci.yml` both ran on a pull request that changed the test kit, for the same commit. Only the seeded harnesses do more at the `deep` profile, so most of Deep repeated CI:

- Intake policy, the end-to-end journeys and the contracts comparison were exact repeats.
- The frontend, intake unit, contracts unit and test kit runs repeated every file to deepen 33 of them.
- On one commit, Deep used about 90 runner minutes. 21 of the 129 pull requests merged from 2026-12-25 to 2027-01-01 touched its paths.

Deep was also not a required check, so a pull request could merge with it failing.

## What changes

- `ci.yml` runs everything, nightly and manual runs included. `deep.yml` is deleted.
- Two flags, `deep` and `deep-contracts`, say what a run deepens. They move a test to the `deep` profile in its usual job, or out of that job into one of its own.
- The existing required checks cover the new jobs, so a deep failure blocks a merge with no change to the ruleset.

## Scope

CI workflows, the scripts that select and report on jobs, and their docs. No application code, no test's cases and no seed counts change.

Out of scope: adding the seeded tier files that Deep never listed ([#788](https://github.com/MitchReyno/InvenTree-Importer/issues/788), [#1489](https://github.com/MitchReyno/InvenTree-Importer/issues/1489)), and reporting a failed nightly run (`speed-up-intake-test-tiers` task 8).

## Reuse

The flags use the selector, called workflows and rollups CI already has. No package is needed.
