# Design assessment

## Context and grounding

The change touches three existing owners: Match decides a lot's identity, the session inbox tells sessions, and the brief gives a session its context. Each already has the mechanism needed.

## Goals and constraints

See the [proposal](proposal.md). Two constraints shape the design:

- Values from deleted evidence must never reach a session, including evidence deleted after the drop.
- The Examine lead must not be woken only for this.

## Decisions and alternatives

### DA-1. Match's sweep drops the amendment

`driftedLots` also returns lots whose identity has a stale amendment, and the sweep requests a search for the identity without it. Check again and `correctedIdentity` use the same helper, `withoutStaleAmendments` (`match/stale-amendments.service.ts`).

**Rejected:** dropping in the transaction that marks the amendment stale. An amendment can stop being current with no such write, and those transactions don't hold the locks a search request needs.

The lot is held between the change and the sweep, as it is for a drifted binding.

### DA-2. Sessions are told where the search is requested

`requestSearch` compares the lot's identity before and after, and tells of each stale amendment left out on the same base. Every path that drops one goes through it.

When Examine's identity is stale too there is nothing to search with, so the sweep tells the sessions without a search. Examine's next identity starts without amendments.

If Examine publishes a new identity, or the operator corrects the lot, before the sweep sees the stale amendment, that identity replaces it and no drop is told. An identity from Examine replaces nothing while the operator's correction stands, so a drop is told then.

### DA-3. The value is in the brief, not the inbox item

The item says which amendment was dropped, its fields and why. What the amendment said is a `dropped_amendment` brief entry marked `context_only`, for Examine and Research.

The brief filters removed evidence each time it is read, so a value whose evidence is deleted later is withheld too. It also reaches a Research session that starts after the drop. Nothing can cite the entry: a stale proposal is already refused as a source.

**Rejected:** the value in the item. An item is stored once, and would need its own filter for evidence deleted afterwards.

Evidence is looked for in the amendment and in every output it relies on, at any depth, so the stored stale reason doesn't matter. Where a link can't be checked the value is withheld: an amendment citing a set of observations that has changed since, in a batch where an observation's evidence was deleted, since the set's earlier members aren't kept for amendments, or an amendment citing a message its session was sent, which can repeat what evidence showed. The entry then still gives the fields and the stale reason, and `withheld` says whether the evidence was deleted or couldn't be fully checked. Only evidence an output names, or that an identity kept, is said to be deleted.

The links that [`link-proposal-sources`](../2026-12-30-link-proposal-sources/) adds don't make this exact: they record a set by its lot and version, as the proposal does, and a lot's membership rows are deleted when an observation leaves. Fewer amendments would be withheld if a set's members were kept too.

**Rejected:** keeping each amendment's observations when it is published. That is exact, but needs a migration for a rare case.

The stored reason `evidence_removed` also covers an observation that only left the lot (`observationRemoved`), and stays when deleted evidence is restored. While nothing behind the amendment is deleted the sessions are told it was one or the other, and still given the value.

The rule covers the dropped entry and a pinned amendment that is stale. One that still counts is withheld only when its evidence is known to be deleted, as before. Text the app copied out of an amendment earlier isn't covered: the lot's label and Match keys (#1589), and the notices of a merge (#1592).

When any evidence behind an amendment is deleted the whole amendment is withheld, not single fields, since its summary and other values may repeat what the evidence showed.

### DA-4. The lead's item waits for its next turn

Items keyed `context:` never wake a session (`wakingInboxItem`). A running or later turn still gets them. Research's item does wake it, since it can publish the amendment again.

## State, authority and failure behavior

No stored field is added. One gains meaning:

| Field                                                                                                  | Meaning                                                   | Set by                | Cleared by | Read by                                                                        | Invariant                                              |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- | --------------------- | ---------- | ------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `agent_session_inbox.idempotency_key` of `dropped_amendment:<id>` and `context:dropped_amendment:<id>` | The session was told that this amendment no longer counts | `tellStaleAmendments` | Never      | `revisionSent`; `toldStale`, for the brief; `wakingInboxItem` reads `context:` | At most one item per amendment in each session lineage |

What was dropped is derived, not stored: the brief lists the stale amendments that any search request on the identity's current base carried (`selectSearchedAmendments`), and those any session was told of under an earlier one (`toldStale`), which reaches an Examine lead created later too. The reason is the one told, even if the evidence is deleted afterwards.

- **Concurrency:** the drop holds the lot's Match lock, so it is ordered against applying Research's work. An amendment waiting to be applied was built on the identity before the drop. When the drop changes what the identity says it is superseded, and the item tells Research to publish again. When it doesn't, the identity revision is kept and the amendment is still applied. If the amendment's turn comes before the drop it is superseded, since nothing merges into an identity with a stale part; Research is told and publishes it again.
- **Finished work:** a Research or Images session that began with the dropped amendment can't take another turn, since its pin is stale. It starts again from the new identity even when the search kept the outcome (`finishedIn`). Its output stays current until then. `finishedIn` is the one rule for finished work, so recovering a failed group follows it too. When Examine names a lot the operator corrected, work resting on the correction goes on, also while one of its amendments is stale (`unrevised`) or was dropped since the work began (`workRestsOn`); the search that drops the amendment starts again what was pinned to it, and leaves its outputs current.
- **Search in flight:** the sweep leaves a lot with a pending search alone, so that search settles first and the next pass drops the amendment. The lot's stages stay held throughout, because the amendment is still in the identity.
- **Restart:** the sweep reads current state, so a missed pass is made up by the next.

## Verification strategy

- Unit: which amendments are stale, what an identity keeps, and what the brief withholds.
- PostgreSQL: each path that drops one, who is told, waking, both briefs, deleted evidence before and after the drop, a search in flight and a waiting replacement.
- Sequence: a seeded harness, `intake/stale-amendments`, runs random orders of amend, stale, apply, settle, Check again and note, and checks that only stale amendments leave and that each is told once. A second, `intake/dropped-finished-work`, runs random orders of drop, settle, finish, fail, recover and amend, and checks that Research ends on current amendments and starts again at most once for each drop and failure.

Core flows touched: None. No flow in the register covers a stale amendment, and the paths it shares with matching keep their steps.

## Migration, rollout and recovery

None needed. A lot held today by a stale amendment is released by the first sweep.

## Risks and open decisions

- An amendment on a lot whose observations changed loses its value from the brief once any observation's photo in the batch is deleted, even an unrelated one. So does one citing a message, once any evidence in the batch is deleted. [#1525](https://github.com/MitchReyno/InvenTree-Importer/issues/1525) tracks keeping a set's earlier members.

- A lot's dropped amendments stay listed for as long as it is worked on, even once Examine names it again, since a session that starts later wasn't told. They are few, and marked as context only.

- A lot whose Research finished and then left a failed group has no session to wake, so its notice waits until Match starts Research again. No agent can propose an identity for that lot meanwhile except the lead, which has its own notice. The same holds for every kind of notice and is Pre-existing: [#1604](https://github.com/MitchReyno/InvenTree-Importer/issues/1604).

- Check again is refused while an amendment's question is open if another amendment has gone stale and the sweep hasn't dropped it yet. The next sweep clears it: [#1605](https://github.com/MitchReyno/InvenTree-Importer/issues/1605).
