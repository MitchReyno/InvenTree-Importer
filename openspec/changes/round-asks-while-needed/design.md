# Design assessment

## Context and grounding

A small change to existing owners. No new architecture.

## Goals and constraints

See the [proposal](proposal.md). Hiding a round that needs someone is worse than showing one that doesn't, so whatever the server can't show to be settled still asks. A lost or uncertain write is never called made or finished.

## Decisions and alternatives

### DR-1. One rule gives what a round needs

`roundNeed` in the contracts gives `queue`, `recover`, `check`, `not_made` or nothing, in that order of what is known: a running round needs nobody yet, one never queued needs queuing, then anything recoverable, anything unknown, and anything not made that isn't accounted for. `needsSomebody` is "a need exists". The server puts the need on the header's and the inbox's round, because those reads don't carry the steps it is worked out from.

### DR-2. The server says which unmade steps need nobody

`nothingLeft` (`intake-server/src/review/nothing-left.service.ts`) decides it from the claims and the batch as it is now, and `needs_nobody` carries it on the step. Two things settle a step:

- It was ruled out by a record the operator kept, and no lot it could be for can be prepared again.
- Every lot it could be for is excluded, unless the step was to go on something its own round made. `goesOnMade` says that from one table of what each kind of step goes on.

A check under way withdraws every recovery, so a complete round keeps asking about what its last check missed until the new one answers.

Anything else asks. The lots a step could be for are all those that use its record or Part (`linesNeeding`). The server doesn't ask which of them wanted a change, or whether a change in another round is the same one. Four reviews showed that needs a definition of its own, so a change that was cleared, that a later round left out, or that InvenTree already had still asks. So does a step for a lot split or merged since, because the lots it went into may still want it. The `same-change-per-step` change settles those.

Rejected: an answer that a step was done by hand. It is a new stored record with its own lifecycle, and is filed as [#1702](https://github.com/MitchReyno/InvenTree-Importer/issues/1702).

### DR-3. Kept records are the operator's answer

BI-043's D12 kept a round listed when it fell short "only in records kept as found". Keeping a record is an answer, so it now ends the round's need. The rest of D12's list stands. A finished round that fell short with nothing to say why still asks.

### DR-4. "Failed" is for what can be recovered

A settled round that left changes out reads "Some import changes weren’t made" in the header, waiting for the operator, also while a check of another change is queued: an import that needs somebody never reads as queued, at work or done. A failed or working import comes before it. Outside its batch it is set aside like a failure, since it holds nothing up. The header's Inventory step is done only once every step is confirmed and the round needs nobody, not when its stock is there. Batches says "Some changes weren’t made", "Needs recovery" or "Waiting to be queued" from the same need. A round with nothing left to do falls through to what the batch's lots say, and is never "Complete" for having stopped short.

### DR-5. Added offers nothing for a step that needs nobody

`wayOn` leaves out its advice to do a step by hand once the step needs nobody. Where a step links is as it was. Sending a by-hand step to its record in InvenTree, and knowing whether that record is still there, needs one answer from the server, which is [#1518](https://github.com/MitchReyno/InvenTree-Importer/issues/1518)'s own change.

## State, authority and failure behavior

Nothing new is stored. Each fact is worked out on every read:

| Field                                          | Meaning                                 | Worked out from                              | Ends when                                         | Read by                                    | Invariant                                                                        |
| ---------------------------------------------- | --------------------------------------- | -------------------------------------------- | ------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------- |
| `needs_nobody` on a step's result              | No one has anything left to do about it | Claims, exclusions, retirements, the journal | A lot is included again, or its claim is released | `roundNeed`, `wayOn`                       | Only on a step that was never made; never while a lot that could send it is open |
| `round_need` on the header's and inbox's round | What the round needs of the operator    | `roundNeed` over the run's result            | The need is met                                   | The header's segments and summary, Batches | Absent exactly when `needsSomebody` is false                                     |
| `to_queue` in the attention's counts           | Rounds approved but never queued        | `neverStarted` over the batch's runs         | The round is queued                               | Added's count                              | `failed`, `uncertain` and `to_queue` add up to the rounds `needsSomebody` finds  |

The server always sends `to_queue`. The other two are left out when there is nothing to say, so their absence means nobody is needed for the round, or that somebody may still be for the step.

## Verification strategy

- `run-outcome.test.ts` and `nothing-left.service.test.ts` cover the two rules.
- `round-outcomes.service.integration.test.ts` checks attention, the header and the run together for an excluded lot, a cleared change, kept records and a value of a Part its round made.
- `prepare-selection.service.released-sequence.integration.test.ts` checks after every step of its seeded sequences that a round with an unknown result, a lot to add again or a step to do by hand asks, and that a finished one with neither doesn't. Its events now include excluding and including lots, also between a round's requests.
- `batchState.test.tsx`, `workSummary.test.ts`, `way-on.test.ts` and `Added.test.tsx` cover the words.

Core flows touched:

- `apply-run`: Added's words for what a round left out. Evidence: `Added.test.tsx` and the round-outcomes test.
- `workflow-status`: the header's words for the same. Evidence: `workSummary.test.ts`.

## Migration, rollout and recovery

No migration, and the client level stays: nothing a write sends or means changes.

## Risks and open decisions

- A step that can only be done by hand still links to Records ([#1518](https://github.com/MitchReyno/InvenTree-Importer/issues/1518)), fixed next in a change of its own.
- Batches still speaks only of the newest round ([#1706](https://github.com/MitchReyno/InvenTree-Importer/issues/1706)).
- A round still asks about a change that was cleared or that a later round left out, and about a lot split or merged since, even once its new lots are excluded ([#1505](https://github.com/MitchReyno/InvenTree-Importer/issues/1505)), and one can go quiet when a later round plans another value for the same parameter ([#1717](https://github.com/MitchReyno/InvenTree-Importer/issues/1717)). `same-change-per-step` owns both.
- A by-hand step, or one whose record was deleted in InvenTree, asks until the operator can say it was done ([#1702](https://github.com/MitchReyno/InvenTree-Importer/issues/1702)).
