# Change proposal

## Problem and intended outcome

Processing and Review read only the outputs of a job's current attempt. When a lot is queued again it has no attempt until a session claims it, and then has a new one. Its earlier outputs disappear from both, even those that still count.

- Research's identity amendment stays current and Match keeps its values, but its level and sources can't be found. A part number Research gave at Low or Medium then counts as accepted, and a new Part's plan uses it without the operator confirming it ([#1697](https://github.com/MitchReyno/InvenTree-Importer/issues/1697)).
- A value the operator accepted from Research reads as the operator's own ([#1682](https://github.com/MitchReyno/InvenTree-Importer/issues/1682)). An accepted name does so as soon as its output goes stale ([#1680](https://github.com/MitchReyno/InvenTree-Importer/issues/1680)).
- A lot whose wait ends before a session claims it isn't listed in Processing at all ([#454](https://github.com/MitchReyno/InvenTree-Importer/issues/454)).
- A lot in a group can use an earlier session's datasheet instead of the newer one, because the datasheet queries order by attempt number ([#1690](https://github.com/MitchReyno/InvenTree-Importer/issues/1690)).

What a lot's outputs are should not depend on which attempt is current.

## Change identity and linked items

- Canonical change name: `show-outputs-that-still-count`.
- Related changes: `restart-finished-lots-for-notices` ([#1635](https://github.com/MitchReyno/InvenTree-Importer/pull/1635)) queues a finished lot again for a notice, one more way to meet all four faults. It waits for this change.
- [`bi-028-push-agent-activity-live`](../../bi-028-push-agent-activity-live/) plans to refuse accepting an output whose attempt is no longer current. It must refuse one that no longer counts instead.
- [`bi-073-read-proposals-per-lot`](../../bi-073-read-proposals-per-lot/) would move this read to one lot at a time. The rule here holds there too.

## Current behavior and evidence

- `selectCurrentProposalsByJob` (`intake-server/src/processing/attempts/attempts.repository.ts`) joins a job to its current attempt alone.
- `processingSnapshot` lists attempted and unclaimed jobs, and gives an unclaimed one no outputs.
- `mergedValue` (`contracts/src/records-proposed.ts`) returns a value without a level when its output isn't in the read. `used` (`contracts/src/value-outcome.ts`) finds no reason to doubt it and accepts it.
- A temporary PostgreSQL test on the branch of #1635 started a lot fresh with a Low and with a Medium amendment. The part number went from provisional to accepted, and the planned spec gained it.

## Scope and non-goals

In scope: the outputs in the Processing read and everything worked out from it; listing a job that had a session and ended with no attempt; the credit of accepted values; a value whose level can't be found. The routes are Match queueing a lot again, Start fresh, Cancel, a regroup and a lot that outgrows its session's limits while it waits.

Out of scope, with issues: the reason shown for a lot that outgrew the limits ([#1644](https://github.com/MitchReyno/InvenTree-Importer/issues/1644)), the wording for one over the media limit ([#1639](https://github.com/MitchReyno/InvenTree-Importer/issues/1639)) and [#1672](https://github.com/MitchReyno/InvenTree-Importer/issues/1672).

## Reuse and dependency assessment

This changes one read and what is worked out from it, so external packages don't apply. It reuses the stored outputs, their currentness and the origins Records works out.

Storing the source of a value when it is accepted was considered for the credit. It needs a migration, and would fix neither the listing nor #1697.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: which outputs and jobs Processing shows.
- `review-records`: what an accepted value is credited to, and how a value without a level is used.

## Impact and dependencies

Intake server, contracts and frontend. No migration. The contract already allows a job with no attempt.

## Open decisions and assumptions

None.
