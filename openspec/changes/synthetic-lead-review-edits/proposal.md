# Change proposal

## Problem and intended outcome

The synthetic Examine lead (`synthetic-session/1`, `intake-server/src/agents/session/synthetic-lead.ts`) mishandles two `propose_lot` replies caused by Review edits. These were the last open findings from review round 14 of `harden-validation-follow-ups` (PR #318), and Mitch asked for them in a follow-up PR.

- **`stale`:** rows changed after the call's `base_revision`. The tool's message asks the caller to re-read and re-plan. The lead instead treats the reply as final, marking the observations `unformed` and the photo examined, so the notice is acknowledged and those observations never join a lot.
- **`ok` with `suggested: true`:** the target lot, or an observation, was edited by the operator, so some or all of the observations were only suggested rather than joining the lot. The lead treats every observation as placed and states an identity that cites them, which `/7` refuses (`synthetic_identity_refused`) because they are not active members.

The intended outcome: after a `stale` reply, the lead re-reads the batch and tries again, within a budget. Its identities cite only observations that are active members of the lot.

## Change identity and linked items

Change name `synthetic-lead-review-edits`; branch `fix/synthetic-lead-review-edits`; subjects `fix(synthetic-lead-review-edits): …`. No BI entry: this is a follow-up to a test-fixture agent, tracked by the open items in `openspec/changes/archive/2026-12-06-harden-validation-follow-ups/notes.md`.

## Current behavior and evidence

- **`stale` source:** `proposeLot` returns `{ ok: false }` when rows changed after `base_revision`. The handler in `intake-server/src/agents/tools/handlers.ts` replies `error: 'stale'`, with the current `revision` and the message "re-read and re-plan".
- **`suggested` source:** for an operator-edited target lot, `proposeLot` (`intake-server/src/capture/evidence-observations.ts`) writes only suggested memberships and returns `suggested: true`. For a lot that isn't edited, it suggests each operator-placed observation and moves the rest, so the result can be partial. The reply does not say which observations joined.
- **Membership is readable:** both `read_batch` forms report active members. The `/6` `leadBatchView` gives each lot's `observation_ids` and `retired`, and the `/7` brief's lot entries carry `observation_ids`, `operator_edited` and `retired`. The lead already reads the batch before publishing.

## Scope and non-goals

In scope:

- `synthetic-lead.ts`: re-plan on `stale` and cite active members only.
- Regression tests in `intake-server/tests/synthetic-lead.test.ts`.

Non-goals:

- Operation IDs for agent write tools. These need a contract, server and migration change, and remain an open item in `harden-validation-follow-ups`.
- Any server or contract change.
- Behaviour of real provider agents.

## Reuse and dependency assessment

Not applicable: the fix reuses the lead's existing `read_batch` call and its bounded retry constants. No package could own a fixture agent's re-planning policy.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: this changes only the deterministic fixture agent, which no main spec describes.

## Impact and dependencies

- **Code:** intake server only, in `synthetic-lead.ts` and its fast tests.
- **Checkpoints:** existing checkpoints stay readable. The design describes how older readings and `/6` identity keys are treated.
- **Tests:** the PG and process tiers exercise the synthetic lead through real sessions, so both run before publication.

## Open decisions and assumptions

None. Assumption: the lead keeps the existing three-attempt budget (`BATCH_READ_TRIES`) for re-planning.
