# Implementation notes

PR-A ([#1854](https://github.com/MitchReyno/InvenTree-Importer/pull/1854)) removed effects plan `/4` from production, contracts, the frontend and the database, and moved its tests to `/5`. PR-B ([#1860](https://github.com/MitchReyno/InvenTree-Importer/pull/1860)) left the mock with one InvenTree behaviour. PR-Z syncs the specs and archives the change.

## Changes to the plan

- **2027-01-01T16:52+00:00, plan:** The delivery branch is the cloud session's own, so its name doesn't hold the change's. Commit and PR subjects do.

- **2027-01-01T18:17+00:00, task 2:** The 1.5.0 test file stays. Most of its cases cover identity, barcodes, uploads and downloads, which `/5` runs through the same code and its own file never tested. Pointing the file at the behaviour that stays keeps them together, beside the module they test. Cases another file already has were removed.

- **2027-01-01T18:17+00:00, task 2:** The mock's replies now come from the 1.7.8 recordings (D8), because replaying those found replies that still followed 1.5.0.

## Unexpected challenges

- **2027-01-01T16:52+00:00, task 1:** OpenSpec refuses a MODIFIED requirement that drops or renames a scenario, so some scenarios keep a name that speaks of more than one version and say what holds now.

- **2027-01-01T16:52+00:00, task 1:** A migration file name with a digit after its number (`0133_drop_effects_plan_4.sql`) is skipped without a message, because the runner only takes letters and underscores. The migration's own test caught it.

- **2027-01-01T16:52+00:00, task 1:** The `/5` mock refuses what the `/4` one let through: a parameter of a template nobody seeded, and an image without its type's signature. Tests that moved seed both.

- **2027-01-01T18:17+00:00, task 2:** The `/5` mock answered identity reads as 1.5.0 did, with a writer who is staff. The recorded 1.7.8 writer isn't. Pre-existing, and fixed here.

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

## Review round 2 (independent reviewer, at `d22c96c5`)

Clean. Three wording nits in test support are fixed in PR-B.

## Pre-review impact check, PR-B

Searched: `fifth`, `fourth`, `/4`, `inventree-1.5.0'`, `1.5.0-fifth`, `effectsFakeRequest`, `recordedIn178`, every caller of `inventoryFake(`, and every export of the files changed.

- Only tests, fixtures and the mock's entry (`src/dev/fake-inventory.ts`) change. Nothing that ships does.
- **Readers of the removed store joins:** `inventory-match-lists.ts` read created records beside seeds only for the modes that could make them. `owned-fake` can't any more.
- **Siblings:** each helper that changes a record (`deletePart`, `deleteOwnRecord`, `changeOwnRecord`) had a path for the older behaviour, and each lost it.
- **Order:** a stock create held by `hold_response` is now always held after its turn. Before, one sent with `?tags=true` was held inside it.

## PR-B review round 1 (independent reviewer, at `676290f9`)

No defect in the mock, and every case removed has cover. All findings were introduced by PR-B and are fixed in it, except where marked.

- The upload cases left two image fields out of every comparison. Only the read needs that, and it now states what the mock answers. Pre-existing: the mock never detects an image, so that answer differs from the recorded one.
- The PR named the wrong test for one removed case and left one removed assertion out. A test's name still promised that assertion.
- The README counted two replay files where there are four, and comments cited handlers and faults that are gone.
- A held create with `?tags=true` had no test. It has one now.
- Pre-existing, documented in the README: the mock lets a writer who isn't staff create a parameter template.

Impact check before round 2: only tests, comments and prose changed. Searched every function and fault name the change deleted, and every comment that says what the mock is built on.

## PR-B review round 2 (same reviewer, at `90694a4e`)

Clean. Two wording nits are fixed in PR-Z.

## Sync order with `bi-005-purchase-order-support`

Both changes modify five of the same requirements. This one archives first. PR-Z rebases those five in bi-005's deltas on the merged text, keeping what bi-005 adds, so its own sync doesn't bring `/4` back.

## Open items

None of this change's own. [#1220](https://github.com/MitchReyno/InvenTree-Importer/issues/1220), Pre-existing: the mock still keeps what a run makes and what a test seeds in separate tables.
