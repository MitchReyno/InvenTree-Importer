# Change proposal

## Problem and intended outcome

When a group's session fails after finishing a lot, recovery takes the lot out of the group and leaves it Done. No session is left for the lot, so a notice it has or gets later is never read ([#1604](https://github.com/MitchReyno/InvenTree-Importer/issues/1604)). An operator who corrects a count then sees Research's output go stale and nothing revise it, and Start fresh is refused.

Such a notice should start the lot's stage again, as it would wake a session that hadn't failed, without letting a lot whose sessions keep failing start new ones for ever.

## Change identity and linked items

- Canonical change name: `restart-finished-lots-for-notices`.
- Related changes: [`drop-stale-amendments`](../archive/2026-12-30-drop-stale-amendments/) found the issue. [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/) changes when an output counts as finished work in the same file, and queues a lot again for a new identity revision.

## Current behavior and evidence

- `settleFailedGroup` (`intake-server/src/processing/lot-work.service.ts`) ends a finished lot's membership as `finished` and keeps its job `ready`.
- `selectPendingGroups` (`agents/session/session-reads.repository.ts`) wakes only a group with an active member.
- Match queues the lot again only for a new identity or decision, or when a later search finds its output no longer in force. A count correction requests no search.
- `replaceableSession` (`start-fresh-eligibility.service.ts`) refuses a lot whose membership is `finished`.

## Scope and non-goals

In scope: Research and Images lots that a failed group had finished; every kind of notice; the limit; Start fresh for these lots.

Out of scope: which notices exist and which of them wake a session; a session that was interrupted or can't resume, which still holds its lots; messages that name the failed session, which only Start fresh moves on; how Match reacts to a new identity revision.

## Reuse and dependency assessment

This changes one rule inside the lot state machine, so external packages don't apply. It reuses the claim sweep, the requeue of a failed group's unfinished lots, `wakingInboxItem` and Start fresh.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: a notice starts a lot again that a failed session had finished, up to the retry limit, and so does a dropped amendment's notice.

## Impact and dependencies

Intake server only. No migration, contract or frontend change.

## Open decisions and assumptions

None.
