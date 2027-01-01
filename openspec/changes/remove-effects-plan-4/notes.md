# Implementation notes

PR-A removes effects plan `/4` from production, contracts, the frontend and the database, and moves its tests to `/5`. PR-B (the mock's 1.5.0 behaviour) and PR-Z remain.

## Changes to the plan

- **2027-01-01T16:52+00:00, plan:** The delivery branch is the cloud session's own, so its name doesn't hold the change's. Commit and PR subjects do.

## Unexpected challenges

- **2027-01-01T16:52+00:00, task 1:** OpenSpec refuses a MODIFIED requirement that drops or renames a scenario, so some scenarios keep a name that speaks of more than one version and say what holds now.

- **2027-01-01T16:52+00:00, task 1:** A migration file name with a digit after its number (`0133_drop_effects_plan_4.sql`) is skipped without a message, because the runner only takes letters and underscores. The migration's own test caught it.

- **2027-01-01T16:52+00:00, task 1:** The `/5` mock refuses what the `/4` one let through: a parameter of a template nobody seeded, and an image without its type's signature. Tests that moved seed both.

## Decisions made during implementation

- **2027-01-01T16:52+00:00, task 1:** A case that proved a refusal by sending under the other version now sends under the other profile kind's capability. Replacing the name alone would have made the two sides equal and the case empty.

- **2027-01-01T16:52+00:00, task 1:** The checks in `state-rules.ts` and `catalogue-records.ts` that asked whether a plan had a `catalogue` went, because every plan has one. Each was a `/4` branch under another name.

## Pre-review impact check

Searched: `/4`, `bench-effects/4`, `owned-fake-effects/4`, `inventree-effects/1`, `isRealServer`, `CAPABILITY_GATES`, `fourth`, and reads with `?.`, `??` or a truth test on each field D2 makes required.

- Production holds no match outside migrations. Tests name the removed values only to prove they are refused.
- **Order:** the migration deletes owned `/4` rows before it narrows the check, and a designated one fails the check, so nothing is half applied.
- **Readers of `capability`:** the contracts, the runner's configuration, the transport and the database each refuse the removed values.
- **Siblings:** `shared-vm-agent/4` and the other `/4` versions are unrelated.

## Review round 1 (independent reviewer, at `66f43183`)

No defect in production code, migration `0133` or `/5`'s bytes. All findings were introduced by PR-A and are fixed in it, except where marked.

- A test named for the earlier version had become the default case, so it was removed. Three loops and one table ran the same fixture twice, and now run it once.
- The delta, the design and the PR said every read-back needs a capability. Reads of an order and of an uploaded file never did, and still don't. The text now says so.
- Three guides still promised `designation_exists` for a target on an earlier version, one still said a hold is refused, and comments still spoke of several versions.
- Pre-existing: no test covered the capability check on a Part file's upload. One does now.
- The migration's test also covers a prepare command that names the deployment.

Impact check before round 2: only tests, comments and prose changed. Searched every `[x, x]` pair and every `/4`, `plan version` and `designation_exists` mention again.

## Open items

- The mock's `inventree-1.5.0` behaviour stays until PR-B.
- [#1357](https://github.com/MitchReyno/InvenTree-Importer/issues/1357), Pre-existing: three of the mock's Match lists leave out what runs created.
