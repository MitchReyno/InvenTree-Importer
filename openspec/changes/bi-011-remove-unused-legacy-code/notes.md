# Implementation notes

BI-011 is planned as sixteen tasks across PR-A to PR-O and PR-Z. PR-A ([#1144](https://github.com/MitchReyno/InvenTree-Importer/pull/1144)) is delivered and merging; the rest is not started. This file is written at planning because the plan departs from the brief in places.

## Changes to the plan

- **2026-12-22T01:57+11:00, plan:** The guest-protocol rule (PR-A) admits earlier versions only, not "another version" as the brief said: a newer greeting means the server is the stale side. The brief's section now records it as delivered.
- **2026-12-22T01:57+11:00, plan:** The brief's capture candidates name "Part assignments"; the field omitted is the Part `location`, and the snapshot omits more fields than the brief lists (forming fields, `stock`, `evidence_observations`, `catalogue_drafts`, `creation_notices`, `group_locations`). Task 9 covers them all.
- **2026-12-22T01:57+11:00, plan:** Found beyond the brief and added: the `manual-subject-review/3` wrap fork in `review/model.ts` (task 8); `synthetic-research/1`, `/2` and `restricted-research-stub/1` in the profile CHECK (task 2); the agent settings rollback columns (`legacySelection`, task 4); four more contract fields marked absent from older servers (task 15); the header's Inventory row, the Locations ask box and the `processing-match` "Approval checks the latest search" scenario among the `/6` requirements.
- **2026-12-22T01:57+11:00, plan:** BI-042 PR-E ([#1145](https://github.com/MitchReyno/InvenTree-Importer/pull/1145)) no longer moves retained targets to `/4` or rewrites the cutover policy, and it deletes `dev/effects-migration.ts` itself. The effects work is therefore two PRs: the cutover and activation machinery (PR-K, the follow-up its notes estimate) and the versions (PR-L). #1145 also edits this change's README and `.openspec.yaml` conditions; whichever lands second rebases.

## Unexpected challenges

- **2026-12-22T01:57+11:00, plan:** The OpenSpec validator refuses a MODIFIED block that drops a scenario. Retired scenarios keep their headings and state the behaviour after the removal, as BI-069 did.
- **2026-12-22T01:57+11:00, plan:** Most effects and many `/6` requirements sit in other active changes' deltas (BI-042, BI-043, BI-077, BI-071, BI-040, BI-029, BI-034, `revalidate-stale-lots-in-session`). The design's "Deferred spec deltas" lists them for PR-Z rather than editing those changes.

## Decisions made during implementation

- **2026-12-22T01:57+11:00, plan:** BI-011 owns the lane check (`bench-lane/1`, `noteOutdatedLane`) as an outdated-VM-image guard, but only its version constant goes (PR-C). The outdated report stays because the main spec and BI-040's delta require it. Rejected: deleting the report, which needs a spec change BI-040 must sync first.
- **2026-12-22T01:57+11:00, plan:** The plain provider route goes in BI-011 PR-F, following BI-077's design D7. BI-078 expects BI-077 to delete it (design Q1).
- **2026-12-22T01:57+11:00, plan:** `media-inputs/2` needs no replacement signal: Processing already refuses any `part_attachment` destination, so the version test is redundant (design D4).

## Open items

- Design Q1 to Q6 for Mitch.
- BI-078's conditions cite PR labels this plan assigns differently (design Q6).
