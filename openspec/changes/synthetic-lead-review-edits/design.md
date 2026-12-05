# Design assessment

## Context and grounding

This is a small change inside one module. The lead (`synthetic-lead.ts`) keeps a per-observation checkpoint (`memory.observations`), forms lots by normalised marking (`memory.lots`), and publishes pending lots after reading the batch through `readBatchLots`. Both read forms already return each lot's active `observation_ids` and whether it is `retired`. They are currently narrowed to `id` and `observation_set_version`.

## Goals and constraints

See the [proposal](proposal.md). The lead must not give up observations because of a race with Review, and must never cite an observation that isn't an active member of the lot. All waits and retries stay bounded.

## Decisions and alternatives

### Re-plan a stale `propose_lot` with a fresh read

On `stale`, the lead takes the reply's `revision` and re-reads the batch. If the lot cached for that marking is gone or retired, it drops the lot from `memory.lots`, so the group forms a new lot. Then it calls `propose_lot` again on the fresh revision, up to `BATCH_READ_TRIES` attempts in all. A group still stale after that stays unplaced: the turn ends with `synthetic_examination_incomplete`, so its notices come again, and a later turn retries.

Rejected alternatives:

- **Retry without reading the batch:** the stale lot may be retired, so the retry could keep failing or extend a lot Review has removed.
- **Mark the group unformed:** this is the current behaviour, and it loses the work.

### Cite only active members

The lead records no extra state for a `suggested: true` reply. At publication, each pending lot cites only its unpublished observations that the fresh read lists among the lot's `observation_ids`. Unpublished observations that the read doesn't list are settled without being cited, because the operator decides on suggested memberships. If no observation remains to cite, the lot settles without an identity.

Rejected alternative: **trust the reply's `suggested` flag alone.** A partial suggestion moves some observations and only suggests others, and the reply doesn't say which. The batch read is the authority.

## State, authority and failure behavior

- **Checkpoint:** the checkpoint format is unchanged.
- **Authority:** membership authority stays with the server's batch view. The lead only reads it.
- **Failure behaviour:**
  - A re-read that fails throws `synthetic_batch_read_failed`, as now.
  - A refused (not stale) `propose_lot` still marks the group unformed.
  - `tool_failed` keeps its existing retry-on-a-later-turn behaviour.

## Verification strategy

Fast tests in `intake-server/tests/synthetic-lead.test.ts` drive scripted tool replies:

- **Stale, then success:** a `stale` reply followed by success forms the lot within the turn, with the second call on the fresh revision.
- **Stale target retired:** a `stale` reply for a lot that the re-read shows retired forms a new lot instead.
- **Stale beyond the budget:** the turn ends `synthetic_examination_incomplete` and a later turn places the group.
- **Suggested, nothing joined:** a `suggested` reply where the read lists no members publishes no identity.
- **Partial suggestion:** where the read lists one of two observations, the identity cites only that one.

Each test is mutation-checked against the fix it covers. The PG and process tiers run before publication, because they drive the lead through real sessions.

## Migration, rollout and recovery

Not applicable: the checkpoint format is unchanged, and the fixture agent has no deployment.

## Risks and open decisions

None.
