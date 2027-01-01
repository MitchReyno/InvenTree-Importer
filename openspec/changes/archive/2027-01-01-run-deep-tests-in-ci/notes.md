# Notes

- **2027-01-01T15:00+11:00, PR-A, contracts comparison.** The plan agreed with Mitch gave the comparison its own job and removed it from Packages and tooling. #1737 then made it read the profile, with a sample of about 90 seconds otherwise. The sample stays in Packages and tooling, and is left out when the whole comparison runs.
- **2027-01-01T15:00+11:00, PR-A, `deep-contracts` paths.** Mitch agreed to all of `contracts/**`. The flag uses the narrower list from #1737 instead, because other contract changes still get the sample on every pull request.
- **2027-01-01T15:00+11:00, PR-A, open items.** 13 seeded tier files have never been in the Deep list (#788, #1489, both pre-existing). They keep their `ci` counts.
- **2027-01-01T15:40+11:00, PR-A, pre-review pass.** Searched `deep.yml`, `TEST_PROFILE`, `deep-files`, `github.event_name` and `expected` shard readers. Two faults found and fixed: the unit job's coverage settings had moved to the wrong step, and a manual run would have hidden a failed `Test / Backend` by skipping it. `tier_reports.py` reads only push runs, so a deep run's smaller shards never reach it.
- **2027-01-01T16:20+11:00, PR-A, review round 1 (`694b93e2b`).** Two blocking findings: the required Integration, Functional and Packages and tooling checks could pass while a test that moved to a deep job failed. Each now requires its deep jobs, and the separate Deep rollup is gone. One non-blocking finding: the intake unit step may have little room under its 20 minutes with coverage on. This pull request's own run measures it.
- **2027-01-01T16:50+11:00, PR-A, review round 2 (`8e51be766`).** No blocking finding. One non-blocking: a deep run's timings could be used to refresh the speed reference, so the guide now rules them out.
- **2027-01-01T17:45+11:00, PR-A, first full run (`aae45f968`).** Every new job passed. No test file or seeded run appeared in two jobs, among 1,947 files and 55 seeded runs with reports. Integration (2/4) failed before its tests, on a 502 from Docker Hub. The intake unit step took 15m49s of its 20 minutes, so a deep run now allows 30.
- **2027-01-01T18:40+11:00, first manual run on `main` ([53090178410](https://github.com/MitchReyno/InvenTree-Importer/actions/runs/53090178410)).** Two failures. Introduced by PR-A: the ChatGPT sign-in sequence reached the frontend's 2 minutes a case, where the Node packages have 5. `deep.yml` had the same limit, but its failures blocked nothing, and now they fail a pull request's CI. It had taken 69 and 111 seconds in the two runs before. The component step also took 17m52s of 20 minutes. PR-B raises both. Pre-existing: a figure preview case that fails at random (#1749, #1750).
- **2027-01-01T18:45+11:00, delivery.** PR-A merged as #1739 and PR-B as #1762. In #1739's final run (`0cf9e1bfe`), none of 2,034 test files and 55 seeded runs appeared in two jobs. The second manual run on `main` ([53104216245](https://github.com/MitchReyno/InvenTree-Importer/actions/runs/53104216245), `afc4a0648`) passed.

## Open items

- **Introduced:** #1771, a deep run can fail a required check on a random sequence the pull request didn't cause.
- **Pre-existing:** #1770, a random sequence that leaves the scripted lead's lot without an identity. Found by #1762's deep run.
- **Pre-existing:** #788 and #1489, the 13 seeded tier files that keep their `ci` counts.
