# Record what each proposal rests on once

## Problem and intended outcome

A proposal keeps what it relies on and cites inside its sealed value. Every query that asks "what rests on this?" or "what does this rest on?" takes those values apart again in its own SQL. A new way to cite something, or a new way for a fact to change, has to be added to each of them. A missed one leaves a proposal looking current when it isn't.

After this change a proposal's links are written to one table when it is published, by one TypeScript function. Every query reads that table. What reads as current, stale or provisional does not change.

Planned fix for [#1218](https://github.com/MitchReyno/InvenTree-Importer/issues/1218).

## Change identity and linked items

- Canonical change name: `link-proposal-sources`.
- Related changes: [`bi-072-notify-sessions-of-overrides`](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/proposal.md) added the per-value reliance this change leaves where it is. [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/proposal.md) adds readers of the same links. [`bi-073-read-proposals-per-lot`](../bi-073-read-proposals-per-lot/README.md) changes how values are read, not what they rest on.

## Current behavior and evidence

Paths are under `intake-server/src/processing/`. Read at `ee19f809`.

- **What a proposal cites is defined twice.** `proposalCitations` in `provenance.ts` lists it field by field for publish checks. `failingSql` in `inputs.repository.ts` and `selectProposalsCitingEvidence` in `attempts/attempt-currentness.repository.ts` find it with `$.**.sources[*]`. The second adds `$.datasheet.version` and `$.markings[*].observation_id` by hand, because the pattern misses both.
- **Links from proposal to proposal are walked in six queries.** Down to what rests on a proposal: `selectProposalsOnFields` (one level), `selectProposalsCitingProposals` (one level, repeated by `cascadeAll`), `selectProposalsBuiltOn` and `selectProposalsMovedOnMatch`. Up to what it rests on: `failingSql` and `selectReliesOnMovedOutcome`.
- **The walks differ on purpose in one respect.** The first three down walks stop at a proposal that already has a stale row. `selectProposalsMovedOnMatch` goes through it.
- **Six more queries match one source kind** with `relies_on->'sources' @> …`: `selectProposalsCitingObservation`, `selectProposalsOnObservations`, `selectStableLotIdentity`, `selectProposalsOnObservationSet` in `attempts/attempt-state.repository.ts`, and `citedBy` and `selectProposalsOnSetsHolding` in `inputs.repository.ts`.
- **Not every query asks the same question.** An observation leaving a lot makes stale only what *relies* on it. Deleting its photo also reaches what *cites* it. Which one applies is part of today's behavior.

## Scope and non-goals

In scope: the table, its migration, the one function that fills it, and moving the queries above onto it.

Out of scope:

- The fields and values a proposal relies on (`relies_on.fields`, `relies_on.values`). They name no other row, and each already has one definition.
- `processing_identity_basis`. It keeps what a lot looked like, not what a proposal points at.
- Which changes write a stale row, and the second check at read time. Both stay. This change makes them read the same links; it does not show that either is unnecessary.
- The pinned-identity check, which `revalidate-stale-lots-in-session` reworks.
- Known gaps in what is matched, such as [#1525](https://github.com/MitchReyno/InvenTree-Importer/issues/1525) and [#1526](https://github.com/MitchReyno/InvenTree-Importer/issues/1526). Fixing one here would hide a behavior change inside a refactor.

## Reuse and dependency assessment

No package fits: this is a few SQL queries over one application's own rows. Three ways to build it from what exists:

| Option                                         | Goal fit and strengths                                                             | Limitations and cost                                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **One table, filled at publish (recommended)** | One definition, in the language the publish checks already use. Indexed both ways. | A migration, and a wipe of development batches. A direct insert that skips the function leaves no links. |
| Shared SQL fragments                           | No migration.                                                                      | Keeps the TypeScript and SQL definitions apart, which is the problem. Every query still parses JSON.     |
| A trigger that fills the table                 | No insert can skip it.                                                             | Moves the definition into SQL, so the publish checks need a second one again.                            |

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: no requirement changes, because every read gives the same answer.

## Impact and dependencies

- `intake-server`: one migration, one table and its grants, and the queries above. No route, contract or frontend change.
- **Development batches must be wiped before the migration.** Proposals published earlier have no links, and would wrongly read as resting on nothing. The migration refuses to run while any proposal exists, as `0111` does for earlier inputs. No batch counts as real yet, so nothing is backfilled ([AGENTS.md](../../../AGENTS.md#database-contents)). Configuration is kept.

## Open decisions and assumptions

None. Assumed: no batch is declared real before PR-A merges. If one is, PR-A needs a backfill instead of a wipe.
