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

### D3. Examine publishes an identity and a facts record for each lot

- `examine-identity/2` holds what Match searches with: `markings`, `candidates`, `maker`, `nsn` and `match_notes`. It relies on `identity` and the lot's observation set, as `examine-identity/1` does, so `onLeadIdentity`, the stable-identity reads and `MatchIdentity` keep working with one identity per lot.
- `examine-facts/1` holds the lot's other fields, each optional: `quantity`, `packaging`, `date_code`, `condition` and `nos_signals`. Each field present is either a `value` with `confidence`, its `sources`, optional `alternatives` and optional `why`, or `determined: false` with `why`. A quantity with a value also requires `basis`, which is written to the lot's `quantity_basis` as today. A field left out has not been recorded yet.
- A lot has one current facts record. Publishing one marks the lot's earlier one stale as `source_superseded`, so the lead sends every field it has recorded, changed or not. `publish` calls `onLeadIdentity` only for an identity, and the stable-identity reads select on `relies_on.fields ? 'identity'`, so a facts record is never taken for an identity.
- **Reliance.** A facts record relies on `facts` (a new `ProcessingField`), its lot's observation set and the evidence its values name, and on nothing else: the publish check refuses a facts record that relies on a proposal. It also refuses an identity that relies on a facts record, beside today's refusal of an identity relying on a proposal its publication would retire (`handlers.service.ts`, the identity replacement check). So no proposal can rest on a facts record, and superseding one has nothing to cascade to.
- **The lot's estimate.** `recordLotEstimate` writes the lot's stored estimate from a facts record whose quantity has a value, as it does from the identity today. The stored value is not cleared when that record stops being current. Readers already go through `lotEstimate` (`contracts/src/records-proposed.ts`), which lets the stored estimate stand only while the proposal that gave it is current and otherwise reports it withdrawn; it now looks for the lot's facts record. A record whose quantity could not be determined supersedes the earlier one, so the estimate reads as withdrawn with no extra write. Task 3 lists any reader of the stored column that does not go through `lotEstimate` and moves it.

Rejected:

- One proposal for each field. Mitch first suggested recording fields individually, and the first draft of this plan did so. Six proposals for each lot reach the 100-proposal limit of a job's public proposal list (`contracts/src/processing.ts`) at 16 lots, and each carries a 512-byte snapshot allowance (`processing/model.ts`) inside a 120 KiB budget that also counts superseded results (`sessions/session-attempts.repository.ts`). Keeping it would mean redesigning the snapshot's count, byte accounting and contract limit. One record for each lot keeps what the operator sees (each field with its own value, level and sources, corrected on its own) inside the limits as they are.
- One proposal with a patch operation. Every reader would have to apply patches.
- A fact table. It would repeat the staleness, provenance and brief plumbing proposals already have.
- Identity fields recorded separately. Match would search on half an identity while the rest arrived.

Trade-off: correcting one field resends the lot's other fields, and one changed source makes the whole record stale. Both are cheap for five small fields, and a regroup already makes all of a lot's fields stale.

Deferred limits, both owned by [`notify-sessions-of-overrides`](../notify-sessions-of-overrides/):

- A session working on the lot is not told when its facts change. It sees the current facts in its brief's current view.
- An operator's edit to an observation still makes the identity stale, because the identity keeps each member's revision. Only facts Examine publishes are decoupled. Telling a count-only edit from one that changes the identity needs per-value reliance.

### D4. A value names its sources; the proposal holds them

A value in an Examine kind does not carry source objects. Its `sources` is a list of references, each the kind and identifier of an entry in its own proposal's `relies_on.sources`: an observation, an evidence version, a note or an answer. The publish check refuses a reference that matches no entry.

- **One validation path.** Delivery, the revision check at publish (`requireCurrentReliance`), removal and the observation-change reads all work from `relies_on.sources` today. A value's sources are entries of that list, so nothing can be cited without being relied on, and no second citation path is added: `ProposalCitation` and the delivered-evidence predicate in `handlers.service.ts` are untouched for Examine.
- **The lot check.** Today the lead may rely on an observation of any lot of its batch. For an identity or a facts record, the reliance check also requires each relied-on observation to be a member of the proposal's lot. Evidence that covers several lots, such as a packing slip, is relied on as its evidence version or note, which has no lot.
- **Readers resolve the reference.** The projections replace each reference with its reliance entry, so the display gets the observation's region and crop route.

Rejected: source objects on each value, as Research's catalogue values have. They need their own delivery and currentness checks, and the first draft's attempts to keep those in step with reliance failed review twice.

Rejected for now: a region on any source (CS-4). It needs a new source kind in every source reader, and Research's sources are web pages and whole documents, where a region means something else.

**Research's values keep their source objects, and may cite a listed web page (CS-5).** A Research value's sources stay delivered evidence, checked on the existing citation path. A value may also cite a web page that the same proposal lists in its own `sources`; the publish check refuses one it does not list. A web page stays an agent-reported source, exempt from the delivered-evidence check as today (`handlers.service.ts`, the web-page exemption), and is never a relied-on source. The summary marks it as reported by the agent.

### D5. New kind versions, not edited ones

A kind that changes which fields it holds gets a new version: `examine-identity/2` replaces `examine-identity/1`, which loses five fields, and `examine-facts/1` is new. Proposals are validated by kind when read, so a stale fixture or a retained row fails by name, not by a confusing shape error. `examine-identity/1` is removed with its readers.

A kind whose values only gain a confidence level and their own sources keeps its version: `research/1`, `research-identity/1`, the earlier pipelines' proposals and `images/1`. Their rows are removed with the batches, and renaming them would touch every requirement and fixture that names them for no gain.

Rejected: changing `examine-identity/1` in place. It is fewer edits, and a wrong fixture then fails far from its cause.

### D6. Replace the `shared-vm-agent/4` packs in place (CS-1)

Pack and guide rows are immutable and keyed by profile and stage. One new migration replaces the `shared-vm-agent/4` Examine and Research pack rows and the affected guide sections, and `stage-policy.service.ts` pins the new digests. The migration lifts the immutability trigger for those statements only and restores it. No batch sealed under the old digests survives the cutover, so nothing can observe a pack changing under it.

Rejected: a new profile `shared-vm-agent/5`. It keeps every row immutable, and it reaches the settings page, the development launcher, the worker's handling of earlier profiles and six main-spec requirements that name `/4`, for no benefit while only test data exists.

The synthetic profile's one-line packs say nothing about these fields and stay as they are. The synthetic lead and turn publish the new kinds.

### D7. The sources summary is computed in `contracts`

`RecordProposedValue` and the step origin gain `confidence` and `sources`: `count`, `kinds`, `conflict`, the resolved entries themselves for the popover, and, for a conflict, the other values with their stage and sources. `kinds` come from the source entries (photo, document, observation, note, answer, web page), not from the agent's `source_kind`, which stays as the agent's description of the medium and is shown in the popover. The frontend renders the summary and computes nothing.

### D8. Research's brief carries the lot's facts

Research's brief gains one `facts` entry for the lot's current facts record, beside the `identity` entry. Images' brief is unchanged: Images does not use these fields. A sealed brief keeps what it sealed; the current view reads the current record. A new brief entry kind has two exhaustive readers that must change with it: evidence removal (`processing/brief/brief-removal.service.ts`), which treats a facts entry as it treats the identity entry, and the session history view (`frontend/src/processing/brief-view.ts`), which lists it.

### D9. The display extends the source chip

The chip defined by "Short source chips with details on demand" gains the confidence level, the source count and a no-sources glyph. Processing › Examine gains a list of each lot's fields, which it has never shown. The look is CS-2: two or three mock options go to Mitch, and the approved one is recorded in the change's notes before the interface PR starts.

### D10. Limits stay as they are

A job's proposals are limited in three places: 100 at publish (`MAX_JOB_RESULTS` in `handlers.service.ts`) and in the public proposal list (`contracts/src/processing.ts`), and 120 KiB of retained results, counting a 512-byte allowance for each proposal and counting superseded ones (`sessions/session-attempts.repository.ts`). The lead is one attempt for the whole batch.

This change adds one proposal for each lot and one more for each correction of its facts, and changes no limit. A batch of 33 lots with one facts correction each holds 99 proposals. Whether their bytes fit depends on real value sizes, so task 3 measures it first with full-size fixture values: an identity and facts for each of 33 lots, each facts record corrected once. If that does not fit, the change stops and the byte accounting is redesigned in the plan before any server work; it is not patched during delivery.

### D11. Contract kinds join the active unions with their consumers

`StageProposal` and the brief entry union have exhaustive consumers (`stage-outputs.ts` `VALUE_FIELDS`, `provenance.ts`, `brief-removal.service.ts`, the retained-proposal and Processing projections), and making `confidence` required changes what running sessions may publish. So PR-A adds only what nothing consumes yet: the `Confidence` type, the two Examine schemas as exported but unregistered objects, and the sources-summary function, each with tests. Registering the kinds, requiring `confidence`, the brief entry, the projections and every consumer land together in PR-B.

## State, authority and failure behavior

No table is added. The change alters what existing rows hold.

| Field                                               | Meaning                                                       | Set by                                                                                                                                   | Cleared by                                                                                        | Read by                                                                   | Invariant                                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A proposal of kind `examine-facts/1`                | A lot's fields other than its identity, as Examine found them | `publish` on the lead's writer connection                                                                                                | Never deleted; marked stale                                                                       | Records projection, Research's brief, `lotEstimate`, Processing › Examine | Holds no field the identity holds; relies on no proposal                                                         |
| Its stale mark                                      | The record is no longer the lot's current one                 | A newer facts record for the lot (`source_superseded`); a relied-on source changing or being removed; the lot's observation set changing | Never                                                                                             | Every reader above                                                        | At most one facts record that is not stale for each lot; no proposal relies on one                               |
| The lot's `estimated_quantity` and `quantity_basis` | Capture's stored copy of the estimate                         | `recordLotEstimate`, from a facts record whose quantity has a value and basis                                                            | The operator accepting or replacing it, as today. Not cleared when its record stops being current | Through `lotEstimate`: Review, Capture, the Examine brief                 | The effective estimate is the stored one while the facts record that gave it is current, and withdrawn otherwise |
| `readings.confidence` on an observation             | The agent's level for that reading                            | `record_observation`                                                                                                                     | An operator's edit of the reading, which stores none                                              | Capture, Processing, briefs                                               | Present on every agent reading; absent on an operator's                                                          |
| Pack and guide rows for `shared-vm-agent/4`         | The stage's instructions                                      | The new migration                                                                                                                        | Never                                                                                             | Sealing, the claim's digest check, `read_guide`                           | Their digests equal those pinned in `stage-policy.service.ts`                                                    |

- **Authority.** A facts record is published by the Examine lead only, for a live lot of its batch, under the capture lock, as an identity is. It needs no writer-only step that an identity does not.
- **Ordering.** Publishing a facts record and superseding the earlier one happen in one transaction under the capture lock, so two records for one lot cannot both stay current.
- **Failure.** A refused facts record stores nothing, supersedes nothing and writes no estimate. That includes one whose reliance is not current when it is published: `/7` publishing already refuses stale reliance before it stores (`requireCurrentReliance`), so a record published after the operator regroups its lot is refused as stale and the session reads its brief again.
- **A batch that was not removed.** Its sealed inputs name the old pack digests, so its sessions are refused at the claim's digest check and do not run under instructions that no longer match. Its proposals fail validation where Review reads them. Neither is handled further: the batch must be removed.
- **Removed rows.** Batches and everything that hangs off them: captures, evidence observations, processing jobs, attempts, inputs, proposals, questions, sessions and their inboxes and outboxes. Agent settings, credentials, profiles, stage packs and the inventory binding stay.

## Verification strategy

- **Contract tests** (`contracts`): each new kind's schema, the required level, required sources on identity values and quantity, the required quantity basis, the "could not determine" shape, and the sources summary and both conflict rules in the projections, with vectors built through the contract builders.
- **Integration tests** (`intake-server`, PostgreSQL): the publish checks; supersession of a lot's facts record; a record going stale on a source change and on a regroup; a record refused when its reliance is stale, when a value names a source it does not rely on, when it relies on a proposal, and when it relies on another lot's observation; an identity refused when it relies on a facts record; a Research value citing a listed and an unlisted web page; the estimate written from a quantity and withdrawn when its record is superseded or stale; the 33-lot measurement; Match's keys from `examine-identity/2`; Research's `facts` brief entry; the pack digests against the migrated rows.
- **Sequence test** (new, seeded): events are publish identity, publish a lot's facts, edit an observation, move an observation between lots, remove and restore evidence, and claim or run a Research turn, injected between the lead's tool calls as well as between turns. Invariants after every step: at most one current facts record for each lot; a facts publish never changes the identity's currentness, the Match search generation or a successor's membership; the effective estimate (`lotEstimate`) equals the quantity of the lot's current facts record, or is withdrawn when there is none, unless the operator replaced it; no proposal relies on a facts record.
- **Component tests** (`frontend`): the chip's states (each level, count, no sources, conflict, operator edit), the Examine field list and the record rows.
- **Live VM check**: one batch on the real VM agents, to see that Examine and Research fill the level on every value and cite sources. It needs Mitch's go-ahead for the run.

Core flows touched:

| Flow                      | What changes                                                                    | Evidence                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processing-examine`      | The lead publishes an identity and a facts record, and readings carry a level   | `intake-server/src/agents/session/examine-lead.integration.test.ts` and `intake-server/tests/processing/stage-briefs.functional.test.ts`, both extended |
| `processing-stages`       | Successors still start on the identity alone; changed facts do not restart them | `intake-server/tests/processing/stage-briefs.functional.test.ts`, extended                                                                              |
| `processing-match`        | Keys come from `examine-identity/2`                                             | `intake-server/tests/processing/match.integration.test.ts`, updated                                                                                     |
| `processing-rework`       | Changed facts rework nothing; a changed identity reworks as before              | The flow has no server test today (it is on the gap list); the new sequence test covers the fact side and is named as its server test                   |
| `capture-proposed-values` | The quantity estimate arrives in the facts record                               | `intake-server/src/processing/processing-suggestions.functional.test.ts`, checked; it covers earlier inputs and may need no change                      |
| `review-lots-records`     | Record values show a level and a sources summary                                | `intake-server/tests/records/record-edits.integration.test.ts` and `frontend/src/App.capture-review.feature.test.tsx`, extended                         |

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
  - **CS-6 — Extension or conflict.** A later value that begins with the earlier one after normalisation is a refinement, not a conflict (D2). Task 1 pins the rule with vectors.
- **Open: CS-2 — The look of the display.** Mitch chooses from mock options before PR-C (D9).
- **Risk: agents mark everything High.** The level is a claim. This change shows it beside the sources so a High value with none stands out; the cap belongs to `decide-fields-from-confidence`.
- **Risk: more Examine tool calls.** Measured in the live VM check; if a lot's facts cost too much, a later change can accept several facts in one call without changing how they are stored.
- **Deferred limit: no notice for a changed fact** (D3), owned by `notify-sessions-of-overrides`.
- **Coordination: `import-parity-with-cli`** reads Examine's fields and `source_kind` in its plan. Whichever change lands second updates its readers.
