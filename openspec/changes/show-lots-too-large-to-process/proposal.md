# Change proposal

## Problem and intended outcome

A Research or Images session takes at most 64 media versions and 240 KiB of input. Processing says little about a lot over those limits:

- A lot that is too large when a session is due to take it ends as Failed. Processing gives no reason, and doesn't list it at all if no session ever had it ([#1644](https://github.com/MitchReyno/InvenTree-Importer/issues/1644)).
- A lot that grows over the media limit after its session reads as superseded, as if other work had replaced it, and no longer as Done or Failed ([#1639](https://github.com/MitchReyno/InvenTree-Importer/issues/1639)).

The operator should see such a lot in its own state, with the limit as the reason and what to do about it.

## Change identity and linked items

- Canonical change name: `show-lots-too-large-to-process`.
- Related changes: [`show-outputs-that-still-count`](../archive/2027-01-01-show-outputs-that-still-count/) lists a lot whose wait ended, and [`restart-finished-lots-for-notices`](../archive/2027-01-01-restart-finished-lots-for-notices/) marks a finished lot Failed when it has grown too large. Both left these two issues.

## Scope and non-goals

In scope: what the Processing read, the header's read and the job card say of a lot over a limit.

Out of scope: the limits themselves; Start and match answers refusing every lot sent with one over the limit ([#1672](https://github.com/MitchReyno/InvenTree-Importer/issues/1672)); the Batches list's progress, which leaves out lots without a session ([#1715](https://github.com/MitchReyno/InvenTree-Importer/issues/1715)).

## Reuse and dependency assessment

Uses the read's `blocked_code` and its existing `media_input_capacity` value, which the Start fresh refusal already words for photos, documents and notes alike. No external package applies.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: which ended waits are listed, and how a lot over a limit reads.

## Impact and dependencies

Intake server, the test builders in `contracts` and one card in the frontend. The contract's shapes don't change, and nothing is stored or migrated.

## Open decisions and assumptions

None.
