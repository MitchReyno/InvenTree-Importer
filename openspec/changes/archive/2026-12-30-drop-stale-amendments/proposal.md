# Change proposal

## Problem and intended outcome

When a Research amendment merged into a lot's identity goes stale, the lot stops in Match and nothing asks anyone to release it ([#1282](https://github.com/MitchReyno/InvenTree-Importer/issues/1282)). Research can't replace the amendment, because the app supersedes work built on an identity that isn't current, and Check again keeps it.

A stale amendment should leave the identity by itself, the lot should be matched again without it, and each session that may propose the next identity should be told what was dropped and why.

Mitch decided this on 2026-12-29: drop the amendment, but make sure that each agent that may then propose a new identity is informed of the drop, the stale value and why it went stale, as context for a better-informed proposal.

## Change identity and linked items

- Canonical change name: `drop-stale-amendments`.
- Related changes: [`bi-072-notify-sessions-of-overrides`](../2026-12-29-bi-072-notify-sessions-of-overrides/) specified the hold this change reverses. [`revalidate-stale-lots-in-session`](../2027-01-02-revalidate-stale-lots-in-session/) builds on this one.

## Current behavior and evidence

- `matchGate` (`intake-server/src/processing/match/gate.service.ts`) holds a lot's stages while an amendment isn't current.
- `stillBuildsOn` (`match/identity-work.service.ts`) supersedes a new amendment while an earlier one in the identity is stale.
- Check again (`identityNow`) and a standing operator correction (`correctedIdentity`) keep the identity as it is, stale amendments included.
- An amendment can stop being current with no stale row, as when a note it cites is replaced (`notCurrent`), so no single write sees every case.

## Scope and non-goals

In scope: dropping stale amendments, searching again, telling the lot's Research session and the batch's Examine lead, and showing the dropped amendment in their briefs and in the brief shown in Processing.

Out of scope: a stale base identity, which Examine publishes again as before; the rest of `revalidate-stale-lots-in-session`; any new kind of inbox change.

## Reuse and dependency assessment

This changes rules inside Match, the session inbox and the brief, so external packages don't apply. It reuses Match's sweep, `requestSearch`, `revision/2` items with the existing `identity` and `proposal` changes, and the brief's removal filter.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-match`: a stale amendment leaves the identity instead of holding the lot.
- `processing-agent-sessions`: the sessions that may propose the next identity are told, and their briefs list what was dropped.

## Impact and dependencies

Intake server (Match, inbox, brief), contracts (a new brief entry and its generated types) and the frontend's brief view. No migration.

## Open decisions and assumptions

None.
