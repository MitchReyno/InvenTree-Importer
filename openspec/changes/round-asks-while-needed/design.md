# Design assessment

## Context and grounding

A small change to existing owners. No new architecture.

## Goals and constraints

See the [proposal](proposal.md). Hiding a round that needs someone is worse than showing one that doesn't, so whatever the server can't show to be settled still asks. A lost or uncertain write is never called made or finished.

## Decisions and alternatives

### DR-1. One rule gives what a round needs

`roundNeed` in the contracts gives `queue`, `recover`, `check`, `not_made` or nothing, in that order of what is known: a running round needs nobody yet, one never queued needs queuing, then anything recoverable, anything unknown, and anything not made that isn't accounted for. `needsSomebody` is "a need exists". The server puts the need on the header's and the inbox's round, because those reads don't carry the steps it is worked out from.

### DR-2. The server says which unmade steps need nobody

`nothingLeft` (`intake-server/src/review/nothing-left.service.ts`) decides it from the claims and the batch as it is now, and `needs_nobody` carries it on the step. In order:

1. The operator cleared the value or company part, for every lot that had confirmed it. Settled.
2. A lot that needs the step is open: not retired, excluded or in a round. It asks.
3. The step was ruled out by a record the operator kept, or InvenTree already had what it would add. Settled.
4. Every lot it was for is in a later round, excluded, or replaced by a split or merge that asks for its own records. Settled, unless the step was to go on something its own round made.
5. Otherwise it asks.

**One set of lots decides everything about a change.** A change to an existing Part is for the lots that confirmed that very value, or that company and number, and haven't cleared it since. Another lot on the same Part doesn't count, whatever it confirms for the same field. A lot that now confirms something else still counts, since the server can't tell whether the first is still wanted: clearing it, or a later round of the lot, ends it. `stepAskers` works that set out once. What comes only of the change takes the set of the step it is for: the company drafted for it, and the pages and whole document for its manufacturer part. The set decides whether the step is settled and whether it can go again, and `wanted_by` gives it to the page, which takes its advice and its link from the same lots. An empty set means every lot cleared the change.

A file for a manufacturer part InvenTree already has names no company in the plan, so each lot that has a manufacturer part chosen for that Part counts. That can ask once too often, never too seldom. A later round takes over a file only when it puts it on the same manufacturer part.

The exception in 4 is what keeps a by-hand step asking. When a round made a Part but not its parameter, no later round can send the parameter, so the lot going into a later round says nothing about it. An existing Part's change is different: a later round of the lot would have sent it again had it still been wanted.

Rejected: an answer that a step was done by hand. It is a new stored record with its own lifecycle, and is filed as [#1702](https://github.com/MitchReyno/InvenTree-Importer/issues/1702).

### DR-3. Kept records are the operator's answer

BI-043's D12 kept a round listed when it fell short "only in records kept as found". Keeping a record is an answer, so it now ends the round's need. The rest of D12's list stands. A finished round that fell short with nothing to say why still asks.

### DR-4. "Failed" is for what can be recovered

A settled round that left changes out reads "Some import changes weren’t made" in the header, waiting for the operator. A failed or working import comes before it. Outside its batch it is set aside like a failure, since it holds nothing up. Batches says "Some changes weren’t made", "Needs recovery" or "Waiting to be queued" from the same need. A round with nothing left to do falls through to what the batch's lots say, and is never "Complete" for having stopped short.

### DR-5. A by-hand step links to its record in InvenTree

`wayOn` names the kind of record its words send the operator to, and `byHandRecord` finds that record's page: the stock item, Part, manufacturer part or order. With no known number, or no address for InvenTree, there is no link. A change confirmed in Records keeps its Records link too, and says to clear it there, because clearing is what ends its need. A lot split or merged since has no page to clear it on, so its step says neither.

## State, authority and failure behavior

Nothing new is stored. Each fact is worked out on every read:

| Field                                          | Meaning                                                              | Worked out from                                             | Ends when                                                                       | Read by                                    | Invariant                                                                        |
| ---------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------- |
| `needs_nobody` on a step's result              | No one has anything left to do about it                              | Claims, exclusions, retirements, confirmations, the journal | A lot is included again, its claim is released, or the value is confirmed again | `roundNeed`, `wayOn`                       | Only on a step that was never made; never while a lot that could send it is open |
| `round_need` on the header's and inbox's round | What the round needs of the operator                                 | `roundNeed` over the run's result                           | The need is met                                                                 | The header's segments and summary, Batches | Absent exactly when `needsSomebody` is false                                     |
| `wanted_by` on a step's result                 | The round's lots that still ask for this change, or what comes of it | Every confirmation of each lot, oldest first                | Every one is cleared, which gives `needs_nobody`                                | `lotsOf` in Added, for advice and links    | Only on a step never made; never a lot that didn't ask for it                    |

An older tab gets none of these fields and shows a round as before.

## Verification strategy

- `run-outcome.test.ts` and `nothing-left.service.test.ts` cover the two rules.
- `round-outcomes.service.integration.test.ts` checks attention, the header and the run together for a cleared change, an excluded lot, kept records and a value of a Part its round made.
- `prepare-selection.service.released-sequence.integration.test.ts` checks after every step of its seeded sequences that a round with an unknown result, a lot to add again or a step to do by hand asks, and that a finished one with neither doesn't. Its events now include excluding, including and clearing, also between a round's requests.
- `batchState.test.tsx`, `workSummary.test.ts`, `way-on.test.ts`, `by-hand.test.ts` and `Added.test.tsx` cover the words and links.

Core flows touched:

- `apply-run`: Added's words and links for what a round left out. Evidence: `Added.test.tsx` and the round-outcomes test.
- `workflow-status`: the header's words for the same. Evidence: `workSummary.test.ts`.

## Migration, rollout and recovery

No migration. Read level 30.

## Risks and open decisions

- Batches still speaks only of the newest round ([#1706](https://github.com/MitchReyno/InvenTree-Importer/issues/1706)).
- A by-hand step that isn't confirmed in Records, or one whose record was deleted in InvenTree, asks until the operator can say it was done ([#1702](https://github.com/MitchReyno/InvenTree-Importer/issues/1702)).
