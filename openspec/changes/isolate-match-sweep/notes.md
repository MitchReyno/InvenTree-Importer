# Implementation notes

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Review rounds

### Plan adversarial pass (2026-12-14, before the first plan review)

Tried:
- The skip filter against a NULL binding.
- A backlog of due requests after a pass whose settlements all failed.
- Notifications arriving mid-pass, before LISTEN and after a lost listener.
- Skip expiry with no wake.
- Fifty-one skipped lots against `LIMIT 50`.
- Pool idle timeout on the work connection.
- More than one API process.

Found:
- The skip filter needed `IS NOT DISTINCT FROM`, because `processing_match_binding` can return NULL. Fixed in the design.
- The `retry_after` read had to count due requests as now, not only future ones. Otherwise a failed-only pass left due requests waiting 15 s. Fixed in the design and tasks.
- Skip expiry doesn't wake the sweep, so the recheck can take up to 75 s. Accepted and stated.

## Open items

None yet.
