# Design assessment

## Context and grounding

This change crosses three packages. `contracts` owns the shapes agents publish and the projections Review reads. `intake-server` checks what agents publish, keeps it current and builds briefs. `frontend` shows values with a source chip. [proposal.md](proposal.md#current-behavior-and-evidence) lists the code each statement below rests on.

Complexity: high in breadth, moderate in depth. It adds no table and no process. Most of the work is a contract change followed through its readers. The part that needs care is letting a lot hold several current Examine proposals where the code has assumed one.

## Goals and constraints

- One confidence level on every agent value, and a sources summary the app works out ([spec deltas](specs/)).
- A changed fact must not disturb the lot's identity, its Match search or its sessions.
- Nothing about acceptance, holds or questions changes here.
- Existing batches are test data and are removed, per [AGENTS.md](../../../AGENTS.md#database-contents). No old shape stays readable.
- Agents must receive instructions that match the contract. A pack that asks for `agreement` after the field is gone would be worse than no instruction.

## Decisions and alternatives

### D1. One scale, named `confidence`, required on every agent value

`contracts/src/value-evidence.ts` gains `Confidence` (`high`, `medium`, `low`) and loses `SourceAgreement`. `valueEvidence` becomes `{ confidence, source_kind? }`, with `confidence` required, in every kind that spreads it, earlier pipelines' proposals included. Examine's candidates use the same type. Research's identity amendment has plain `mpn` and `manufacturer` strings today and no evidence field; each gains a required `confidence` and its own `sources` when present, and its aliases and cross-references gain `confidence`. The stored readings shape keeps `confidence` optional, because the operator also writes readings and gives none; the `record_observation` arguments require it. Agent-visible descriptions on the type say what each level means: High is read plainly from the source, Medium is partly legible or inferred from evidence, Low is a value with weak or no direct evidence.

- Rejected: keeping `agreement` beside `confidence`. Two labels on one value can contradict each other, and Mitch chose one scale.
- Rejected: optional `confidence`. The display and the later decision rule would then need a fourth "unstated" state.
- Trade-off: an agent must commit to a level for every value. The pack tells it that Low is an acceptable answer.

### D2. A conflict is derived, never labelled

A value's sources conflict when either holds:

- The value carries `alternatives`. Research's parameters have them today; this change adds the same optional list to Research's other sourced values and to Examine's facts.
- A later stage's current output replaces an earlier stage's value for the field with a different one. Each record field has one owning stage, so in practice this is Research's identity amendment against Examine's identity. Match's merged identity already records each merged field's stage and proposal (`MatchLot.merged`). Today the projection gives a merged value empty evidence (`records-proposed.ts`); it now reads both proposals from the lot's step proposals, fills the merged value's confidence and sources from the one that gave it, keeps the other side's value, stage and sources for the conflict display, and compares the two after identifier normalisation, and a value that only extends the earlier one (CS-6) is not a conflict.

Rejected: keeping `disagree` as a third label. It repeats what `alternatives` says and cannot express a cross-stage conflict.

### D3. Examine publishes an identity group and separate facts

- `examine-identity/2` holds what Match searches with: `markings`, `candidates`, `maker`, `nsn` and `match_notes`. It relies on `identity` and the lot's observation set, as `examine-identity/1` does, so `onLeadIdentity`, the stable-identity reads and `MatchIdentity` keep working with one identity per lot.
- `examine-fact/1` holds one field: `field` (`quantity`, `packaging`, `date_code`, `condition` or `nos_signals`), then either `value` with `confidence`, optional `sources`, optional `alternatives` and optional `why`, or `determined: false` with `why`. `ProcessingField` gains `packaging`, `date_code`, `condition` and `nos_signals`.
- **Reliance.** A fact relies on its own field name, its lot's observation set and the sources its value cites, and on nothing else: the publish check refuses a fact that relies on a proposal. It also refuses an identity that relies on a fact, beside today's refusal of an identity relying on a proposal its publication would retire (`handlers.service.ts`, the identity replacement check). So no proposal can rest on a fact, and superseding a fact has nothing to cascade to.
- The stable-identity reads select on `relies_on.fields ? 'identity'`, so a fact is never taken for an identity. `publish` calls `onLeadIdentity` only for an identity; for a fact it marks the lot's earlier fact for that field stale as `source_superseded` and stops.
- The lot's estimate. `recordLotEstimate` writes the lot's stored estimate from a quantity fact with a value, as it does from the identity today. The stored value is not cleared when the fact stops being current. Readers already go through `lotEstimate` (`contracts/src/records-proposed.ts`), which lets the stored estimate stand only while the proposal that gave it is current and otherwise reports it withdrawn; it now looks for the lot's quantity fact. A fact that could not determine the quantity supersedes the earlier one, so the estimate reads as withdrawn with no extra write. Task 3 lists any reader of the stored column that does not go through `lotEstimate` and moves it.

Rejected:

- One proposal with a patch operation. Every reader would have to apply patches, and staleness would still be per proposal.
- A fact table. It would repeat the staleness, provenance and brief plumbing proposals already have.
- One facts proposal for each lot, holding every non-identity field. It needs fewer rows, but correcting one field resends them all and one changed source makes them all stale. It stays the fallback if D10's budget cannot be met.
- Every field as its own record, identity fields included. Match would search on half an identity while the rest arrived.

Trade-off: Examine makes more `propose` calls per lot, so its turns cost somewhat more.

Deferred limits, both owned by [`notify-sessions-of-overrides`](../notify-sessions-of-overrides/):

- A session working on the lot is not told when a fact changes. It sees the current fact in its brief's current view.
- An operator's edit to an observation still makes the identity stale, because the identity keeps each member's revision. Only a fact Examine publishes is decoupled. Telling a count-only edit from one that changes the identity needs per-value reliance.

### D4. An Examine value's source may be an observation

A value's `sources` accept an `evidence_observation` (with its revision) besides a note, a media version and an answer. The observation supplies the region, its crop route and its staleness rule.

**Every source a value cites is also relied on.** Only the evidence-removal read walks nested `sources` arrays (`attempt-currentness.repository.ts`). Delivery, the revision check at publish (`requireCurrentReliance`) and the observation-change reads all work from `relies_on.sources`. So the publish check refuses a value source that is not also in the proposal's `relies_on.sources`, and the existing checks and staleness then cover it with no new query. `proposalCitations` (`processing/provenance.ts`), which lists a proposal's citations by kind, gains the new kinds' value sources.

Rejected for now: a region on any source (CS-4). It needs a new source kind in every source reader, and Research's sources are web pages and whole documents, where a region means something else.

**A Research value may cite a listed web page (CS-5).** Today a Research value's sources accept only delivered evidence, and web pages appear only among the proposal's own sources. A value read from a datasheet page would then show the wrong count. A value's sources accept a web page that the same proposal lists; the publish check refuses one it does not list, and the summary marks it as reported by the agent, as the proposal's sources already are.

### D5. New kind versions, not edited ones

A kind that changes which fields it holds gets a new version: `examine-identity/2` replaces `examine-identity/1`, which loses five fields, and `examine-fact/1` is new. Proposals are validated by kind when read, so a stale fixture or a retained row fails by name, not by a confusing shape error. `examine-identity/1` is removed with its readers.

A kind whose values only gain a confidence level and their own sources keeps its version: `research/1`, `research-identity/1`, the earlier pipelines' proposals and `images/1`. Their rows are removed with the batches, and renaming them would touch every requirement and fixture that names them for no gain.

Rejected: changing `examine-identity/1` in place. It is fewer edits, and a wrong fixture then fails far from its cause.

### D6. Replace the `shared-vm-agent/4` packs in place (CS-1)

Pack and guide rows are immutable and keyed by profile and stage. One new migration replaces the `shared-vm-agent/4` Examine and Research pack rows and the affected guide sections, and `stage-policy.service.ts` pins the new digests. The migration lifts the immutability trigger for those statements only and restores it. No batch sealed under the old digests survives the cutover, so nothing can observe a pack changing under it.

Rejected: a new profile `shared-vm-agent/5`. It keeps every row immutable, and it reaches the settings page, the development launcher, the worker's handling of earlier profiles and six main-spec requirements that name `/4`, for no benefit while only test data exists.

The synthetic profile's one-line packs say nothing about these fields and stay as they are. The synthetic lead and turn publish the new kinds.

### D7. The sources summary is computed in `contracts`

`RecordProposedValue` and the step origin gain `confidence` and `sources: { count, kinds, conflict }`. `kinds` come from the source objects (photo, document, observation, note, answer, web page), not from the agent's `source_kind`, which stays as the agent's description of the medium and is shown in the popover. The frontend renders the summary and computes nothing.

### D8. Briefs carry facts

Research's brief gains one `fact` entry per current fact of the lot, beside the `identity` entry. Images' brief is unchanged. A sealed brief keeps what it sealed; the current view reads the current facts. A new brief entry kind has two exhaustive readers that must change with it: evidence removal (`processing/brief/brief-removal.service.ts`), which treats a fact entry as it treats the identity entry, and the session history view (`frontend/src/processing/brief-view.ts`), which lists it. The entry, both readers and the brief builder ship in one PR.

### D9. The display extends the source chip

The chip defined by "Short source chips with details on demand" gains the confidence level, the source count and a no-sources glyph. Processing › Examine gains a list of each lot's fields, which it has never shown. The look is CS-2: two or three mock options go to Mitch, and the approved one is recorded in the change's notes before the interface PR starts.

### D10. Proposal budgets

A session attempt may hold at most 100 proposals (`MAX_JOB_RESULTS`, checked at publish in `handlers.service.ts` and again where a job's proposals are read in `processing/read.service.ts`), and retained results must fit half the 240 KiB snapshot budget. The lead is one attempt for the whole batch, so today the limit is one identity for each of 100 lots with no room to revise. An identity and five facts for each lot would reach it at 17 lots.

- The count for a lead attempt becomes a limit for each lot: 24 proposals that are not superseded. A superseded fact or a retired identity is not counted and is left out of the job's proposal list; it stays stored for provenance. Task 3 first confirms no reader of the job snapshot needs a superseded Examine proposal.
- The byte budget is unchanged and is the real bound. A fact is small beside an identity.
- Supported size: 33 lots. A batch's snapshot already allows 100 jobs (`MAX_JOBS_PER_BATCH`) and each lot has a Research and an Images job at least, so a batch cannot be much larger today; task 3 confirms the bound. Task 3 publishes an identity and five facts for each of 33 lots, revises each fact once, and reads the snapshot.

## State, authority and failure behavior

No table is added. The change alters what existing rows hold.

| Field                                               | Meaning                                     | Set by                                                                                                                                          | Cleared by                                                                                      | Read by                                                           | Invariant                                                                                                         |
| --------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| A proposal of kind `examine-fact/1`                 | One field of one lot, as Examine found it   | `publish` on the lead's writer connection                                                                                                       | Never deleted; marked stale                                                                     | Records projection, brief, the lot estimate, Processing › Examine | Names exactly one field the identity does not hold                                                                |
| Its stale mark                                      | The fact is no longer the lot's current one | A newer fact for the same lot and field (`source_superseded`); a relied-on source changing or being removed; the lot's observation set changing | Never                                                                                           | Every reader above                                                | At most one fact that is not stale for each lot and field; no proposal relies on a fact                           |
| The lot's `estimated_quantity` and `quantity_basis` | Capture's stored copy of the estimate       | `recordLotEstimate`, from a quantity fact with a value                                                                                          | The operator accepting or replacing it, as today. Not cleared when its fact stops being current | Through `lotEstimate`: Review, Capture, the Examine brief         | The effective estimate is the stored one while the quantity fact that gave it is current, and withdrawn otherwise |
| `readings.confidence` on an observation             | The agent's level for that reading          | `record_observation`                                                                                                                            | An operator's edit of the reading, which stores none                                            | Capture, Processing, briefs                                       | Present on every agent reading; absent on an operator's                                                           |
| Pack and guide rows for `shared-vm-agent/4`         | The stage's instructions                    | The new migration                                                                                                                               | Never                                                                                           | Sealing, the claim's digest check, `read_guide`                   | Their digests equal those pinned in `stage-policy.service.ts`                                                     |

- **Authority.** Facts are published by the Examine lead only, for a live lot of its batch, under the capture lock, as identities are. A fact needs no writer-only step that an identity does not.
- **Ordering.** Publishing a fact and superseding the earlier one happen in one transaction under the capture lock, so two facts for one field cannot both stay current.
- **Failure.** A refused fact stores nothing, supersedes nothing and writes no estimate. That includes a fact whose reliance is not current when it is published: `/7` publishing already refuses stale reliance before it stores (`requireCurrentReliance`), so a fact published after the operator regroups its lot is refused as stale and the session reads its brief again.
- **A batch that was not removed.** Its sealed inputs name the old pack digests, so its sessions are refused at the claim's digest check and do not run under instructions that no longer match. Its proposals fail validation where Review reads them. Neither is handled further: the batch must be removed.
- **Removed rows.** Batches and everything that hangs off them: captures, evidence observations, processing jobs, attempts, inputs, proposals, questions, sessions and their inboxes and outboxes. Agent settings, credentials, profiles, stage packs and the inventory binding stay.

## Verification strategy

- **Contract tests** (`contracts`): each new kind's schema, the required level, required sources on identity values and quantity, the "could not determine" shape, and the sources summary and both conflict rules in the projections, with vectors built through the contract builders.
- **Integration tests** (`intake-server`, PostgreSQL): the publish checks; fact supersession; a fact going stale on a source change and on a regroup; a fact refused when its reliance is stale, when a value source is not relied on, and when it relies on a proposal; an identity refused when it relies on a fact; the estimate written from a quantity fact and withdrawn when that fact is superseded or stale; the 33-lot budget case; Match's keys from `examine-identity/2`; the brief's `fact` entries; the pack digests against the migrated rows.
- **Sequence test** (new, seeded): events are publish identity, publish a fact for a field, edit an observation, move an observation between lots, remove and restore evidence, and claim or run a Research turn, injected between the lead's tool calls as well as between turns. Invariants after every step: at most one current fact for each lot and field; a fact publish never changes the identity's currentness, the Match search generation or a successor's membership; the effective estimate (`lotEstimate`) equals the current quantity fact's value, or is withdrawn when there is none, unless the operator replaced it; no proposal relies on a fact.
- **Component tests** (`frontend`): the chip's states (each level, count, no sources, conflict, operator edit), the Examine field list and the record rows.
- **Live VM check**: one batch on the real VM agents, to see that Examine and Research fill the level on every value and cite sources. It needs Mitch's go-ahead for the run.

Core flows touched:

| Flow                      | What changes                                                               | Evidence                                                                                                                                                |
| ------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processing-examine`      | The lead publishes an identity and facts, and readings carry a level       | `intake-server/src/agents/session/examine-lead.integration.test.ts` and `intake-server/tests/processing/stage-briefs.functional.test.ts`, both extended |
| `processing-stages`       | Successors still start on the identity alone; a fact does not restart them | `intake-server/tests/processing/stage-briefs.functional.test.ts`, extended                                                                              |
| `processing-match`        | Keys come from `examine-identity/2`                                        | `intake-server/tests/processing/match.integration.test.ts`, updated                                                                                     |
| `processing-rework`       | A changed fact reworks nothing; a changed identity reworks as before       | The flow has no server test today (it is on the gap list); the new sequence test covers the fact side and is named as its server test                   |
| `capture-proposed-values` | The quantity estimate arrives as a fact                                    | `intake-server/src/processing/processing-suggestions.functional.test.ts`, checked; it covers earlier inputs and may need no change                      |
| `review-lots-records`     | Record values show a level and a sources summary                           | `intake-server/tests/records/record-edits.integration.test.ts` and `frontend/src/App.capture-review.feature.test.tsx`, extended                         |

## Migration, rollout and recovery

- One migration replaces the pack and guide rows (D6). No other schema change is needed: proposals and readings are stored as bytes and JSON.
- The pull request that switches the server to the new kinds states that existing batches must be removed first, and names the rows above. On a development machine `pnpm dev:wipe-batches` removes them; nothing is migrated or backfilled.
- The server and the frontend ship the contract change together, so no client meets a shape it cannot read.
- Rollback is reverting the pull requests and removing batches again. No rollback path keeps rows readable.

## Risks and open decisions

- **Decided by Mitch on 2026-12-18, as recommended:**
  - **CS-1 — Packs in place or a new profile.** In place (D6).
  - **CS-3 — Which values require sources.** Every value of the identity group, and a quantity that has a value. Condition, packaging, date code and NOS signals stay optional so the no-sources warning is rare enough to mean something.
  - **CS-4 — Regions on Research's sources.** Deferred. No follow-up item is recorded until Mitch asks for one.
  - **CS-5 — A Research value citing a web page.** Allowed for a page the proposal lists (D4).
  - **CS-6 — Extension or conflict.** A later value that begins with the earlier one after normalisation is a refinement, not a conflict (D2). Task 2 pins the rule with vectors.
- **Open: CS-2 — The look of the display.** Mitch chooses from mock options before PR-C (D9).
- **Risk: agents mark everything High.** The level is a claim. This change shows it beside the sources so a High value with none stands out; the cap belongs to `decide-fields-from-confidence`.
- **Risk: more Examine tool calls.** Measured in the live VM check; if a lot's facts cost too much, a later change can accept several facts in one call without changing how they are stored.
- **Deferred limit: no notice for a changed fact** (D3), owned by `notify-sessions-of-overrides`.
- **Coordination: `import-parity-with-cli`** reads Examine's fields and `source_kind` in its plan. Whichever change lands second updates its readers.
