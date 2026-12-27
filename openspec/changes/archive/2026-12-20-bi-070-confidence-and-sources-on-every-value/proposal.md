# Change proposal

## Problem and intended outcome

An agent's values reach the operator with three unrelated uncertainty labels, sources that often cover a whole proposal instead of a value, and no way to change one fact about a lot without republishing all of them.

- **Three scales.** Examine ranks identity candidates `high`, `medium` or `low`. Research and observation readings carry `agreement` (`read`, `likely`, `disagree`). A quantity is `estimated` or `counted`. Most of Examine's fields (condition, date code, packaging, NSN) carry none.
- **Sources per proposal.** Examine cites photos and notes for its whole identity proposal. Only its markings name an observation. Research cites sources per value.
- **One proposal per lot.** Examine publishes one `examine-identity/1` per lot. Correcting the date code or the quantity republishes the identity, which retires the earlier one, requests a new Match search and releases the lot from its Research and Images sessions.

After this change:

- **Every agent value carries one confidence level**: High, Medium or Low. `agreement` and the separate candidate scale are gone.
- **Every agent value shows its sources separately from its confidence**: how many it has and of what kind, a warning when it has none, and a warning when its sources conflict. A conflict is worked out from the evidence, not claimed by a label.
- **Examine records a lot's other fields apart from its identity.** The fields Match searches with (markings, candidates, maker, NSN) are still published together as the lot's identity. Quantity, packaging, date code, condition and NOS signals are recorded as the lot's facts, each with its own value, level and sources, so correcting one leaves the identity, its Match search and the lot's sessions alone.
- **An agent can say it could not determine a field**, instead of leaving it out.

This change is display and recording only. It does not change what is accepted, asked or held. It is the first of four changes Mitch agreed on 2026-12-18:

| Order | Change                                                                                        | What it adds                                                                               | Needs   |
| ----- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------- |
| 1     | `bi-070-confidence-and-sources-on-every-value` (this change)                                  | One confidence scale, per-value sources, Examine's facts apart from the identity           | Nothing |
| 2     | [`bi-071-decide-fields-from-confidence`](../2026-12-24-bi-071-decide-fields-from-confidence/) | The app's accept, provisional, ask and hold rule, and questions tied to one field          | 1       |
| 3     | [`bi-072-notify-sessions-of-overrides`](../../bi-072-notify-sessions-of-overrides/)           | An operator's change reaches the session that gave the value and the sessions that used it | 2       |
| 4     | [`bi-068-join-running-lot-group-sessions`](../../bi-068-join-running-lot-group-sessions/)     | A lot that becomes ready late joins an existing session                                    | 3       |

## Change identity and linked items

- Canonical change name: `bi-070-confidence-and-sources-on-every-value`. Branches `<type>/bi-070-confidence-and-sources-on-every-value-<suffix>`; subjects `type(bi-070-confidence-and-sources-on-every-value): …`.
- Linked BI items: [BI-070 — Confidence and sources on every value](.openspec.yaml).
- Origin: Mitch's notes of 2026-12-18 on confidence levels, and the decisions made with them that day: keep the names High, Medium and Low; one scale on every field; sources shown apart from confidence; Examine's fields recorded individually with the identity fields kept together.

## Current behavior and evidence

Paths are under `intake-server/src` unless they start with another package.

- **Scales.**
  - `contracts/src/value-evidence.ts` defines `SourceKind` (label, packing slip, handwriting, distributor page) and `SourceAgreement` (read, likely, disagree), both optional on every value that takes them.
  - `contracts/src/processing.ts` spreads them into Research's catalogue values and `research/1` (`sourcedText`, description, parameters and their `alternatives`), and `contracts/src/evidence-observations.ts` into observation readings.
  - `ExamineIdentityV1.candidates[].confidence` is the only high/medium/low field. Nothing reads it: not Match, Review or the Processing pages.
  - No server code reads `agreement` to decide anything. It is stored and shown.
- **Sources.**
  - `ProcessingSource` is a note or a whole media version. No proposal source carries a region. A region can be cited only by citing an evidence observation, which `relies_on` allows and a value's `sources` do not.
  - `ExamineIdentityV1.sources` and `relies_on` cover the whole proposal. Its `markings` each name an observation.
- **Examine's proposal.**
  - `examine-identity/1` holds markings, ranked candidates, maker, packaging, date code, condition, NOS signals, NSN, a quantity estimate and match notes (`contracts/src/processing.ts`).
  - `onLeadIdentity` (`processing/stable-identity.service.ts`) retires the lot's earlier identities, supersedes the successors' unfinished work and requests a Match search each time one is published.
  - The stable-identity reads (`processing/attempts/attempt-currentness.repository.ts`) pick the Examine job's proposal whose `relies_on.fields` includes `identity`, without checking its kind. `MatchIdentity` of kind `examine` names one proposal.
  - Readers of its fields: Match's keys and merged identity (`processing/match/keys.ts`, `identity.service.ts`), the stock record (`contracts/src/records-stock.ts`: date code, packaging, condition, NOS signals, NSN, markings), the lot estimate (`lotEstimate` in `contracts/src/records-proposed.ts`, and `recordLotEstimate` in `intake-server/src/capture/evidence-observations.service.ts`), and Research's brief, which carries the whole proposal as one `identity` entry (`processing/brief/brief.service.ts`). Images' brief carries no identity entry.
- **Display.**
  - `frontend/src/operator/value-evidence.ts` turns `agreement` into "Read", "Likely" or "Sources disagree" on a source chip (`components/ui/SourceChip.tsx`). The design system's "Short source chips with details on demand" requirement defines the chip and its popover.
  - Processing › Examine shows a lot's identity as its summary and top-level sources only. Examine's structured fields are not listed there.
  - `frontend/src/records/parameter-matrix.ts` keeps `source_kind` and drops `agreement` for a parameter whose sources disagree.
- **Agent instructions.**
  - The `shared-vm-agent/4` Examine pack (`intake-server/migrations/0044_stage_profile.sql`) tells Examine to give `source_kind` and `agreement` on readings and a high/medium/low confidence on candidates. The Research pack mentions neither, and `CATALOGUE_GUIDANCE` is not sent under that profile, so in practice only Examine's readings are asked for them.
  - Pack and guide rows are immutable and pinned by digest in `processing/stage-policy.service.ts`. No migration after `0044` has replaced one.

Not verified: how often real agents fill `agreement` today. The dev database held no batches when this was planned.

## Scope and non-goals

In scope:

1. One `Confidence` scale (`high`, `medium`, `low`) on every value an agent gives, in every pipeline: observation readings, each of Examine's fields and each catalogue value of a Research proposal. It is required on each. A reading the operator enters carries none.
2. Optional sources on each of Examine's values, naming observations (which carry the region), media versions, notes and answers that its proposal relies on. Sources are required on the identity group and on a quantity that has a value, the values other stages and the import depend on. A Research value may also cite a web page its proposal lists, so its source count is true.
3. Examine's output as an identity (`examine-identity/2`) plus one facts record for each lot (`examine-facts/1`) holding its other fields, including "could not determine". Research's kinds keep their names.
4. A sources summary for each value, worked out by the app: count, kinds, none, and conflict. Conflict comes from a value's alternatives, or from a later stage replacing an earlier stage's value with a different one.
5. Showing confidence and the sources summary wherever agent values are shown: Review's records, Processing › Examine (which gains the lot's fields), observation readings and session history.
6. New Examine and Research packs and guide sections that ask for the above.

Non-goals:

- Any change to what is accepted, held or asked. That is `bi-071-decide-fields-from-confidence`.
- Notices to agents when the operator changes a value. That is `bi-072-notify-sessions-of-overrides`.
- Crop regions on Research's web and document sources. Research's values keep whole-page sources (deferred, CS-4).
- Images' output, which has no values of this kind.
- The app checking an agent's confidence against its sources. The cap on High with no sources belongs to the decision rule in `bi-071-decide-fields-from-confidence`.
- The structure of earlier pipelines' outputs (`/6` and before). Their values take the same confidence field, and nothing else about them changes.
- Which observation edits make an identity stale. An operator's edit to an observation still does, as today; only the facts Examine publishes are decoupled from the identity.

Compatibility:

- Every existing batch holds test data. Batches sealed before this change cannot be loaded by the new code: their inputs, proposals, observations and sessions use the old shapes. They are removed before the app runs with this change, with their related data. Configuration, agent settings, credentials and inventory records stay. No backfill, dual-read or fallback is built.
- A remote inventory server is not touched.

## Reuse and dependency assessment

No external package applies: this is a contract, storage-shape and display change inside the app's own schemas. The assessment is of what to reuse in the repository.

| Option                                                                              | Goal fit and strengths                                                                                                                               | Limitations, risks and cost                                                                                                        | Evidence (checked 2026-12-18)                                                                                            | Unknowns                                                                           |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Extend `agreement` to every field                                                   | No rename for Research and readings                                                                                                                  | Its values describe sources, not confidence; "disagree" duplicates `alternatives`; has no level for "one source, doubted"          | `contracts/src/value-evidence.ts`, `contracts/src/processing.ts`                                                         | None                                                                               |
| One new `confidence` scale, conflict derived from alternatives (chosen)             | One vocabulary; conflict cannot be misreported; maps onto the later decision rule                                                                    | Renames a field in two contracts and the interface                                                                                 | Same, plus `frontend/src/operator/value-evidence.ts`                                                                     | None                                                                               |
| A lot's facts as one proposal of a new kind (chosen)                                | Reuses proposal storage, staleness, provenance and the brief; no new table; stays inside the proposal count limit; the byte limits rise (design D10) | A lot has two current Examine proposals, so the reads that assume one must filter by kind; correcting one field resends the others | `processing/attempts/attempt-currentness.repository.ts`, `processing/stable-identity.service.ts`, `processing/limits.ts` | Byte fit at 33 lots: measured in task 3.1, did not fit, limits raised (design D10) |
| One proposal for each field                                                         | Each field corrected and made stale on its own                                                                                                       | Six proposals for each lot reach the 100-proposal list limit at 16 lots and the retained-bytes budget sooner                       | `contracts/src/processing.ts`, `processing/model.ts`, `sessions/session-attempts.repository.ts`                          | None                                                                               |
| Facts in a new table                                                                | Clean per-field rows                                                                                                                                 | Repeats staleness, provenance and brief plumbing that proposals have                                                               | `processing/provenance.ts`                                                                                               | None                                                                               |
| A region on a value's source                                                        | Regions on any source                                                                                                                                | A new source kind in every source reader                                                                                           | `contracts/src/media.ts` (`MediaViewGeometry`)                                                                           | Deferred, CS-4                                                                     |
| Name an observation the proposal relies on as a value's source (chosen for Examine) | The observation already has the region, its crop route and its staleness rule, and reliance is already validated                                     | Examine can cite only what it recorded as an observation                                                                           | `contracts/src/evidence-observations.ts`, `intake-server/src/media/routes.ts`, `agents/tools/handlers.service.ts`        | None                                                                               |

Recommended: the three chosen rows. They add no storage and reuse the rules that already keep proposals current.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: typed stage outputs name Examine's new kinds; every value carries confidence; value sources.
- `processing-stage-pipeline`: Examine publishes an identity and a facts record; the record's currentness; what changed facts do and do not disturb.
- `processing-lot-forming`: readings carry confidence; the quantity estimate is in the lot's facts.
- `review-records`: proposed values show confidence and a sources summary.
- `processing-workspace`: Processing › Examine lists a lot's fields.
- `ui-design-system`: the source chip shows confidence and the sources summary.

## Impact and dependencies

- **Contracts**: `value-evidence.ts`, `processing.ts` (new kinds), `evidence-observations.ts`, `brief.ts` (a `facts` entry), `records.ts`, `records-proposed.ts`, `records-projection.ts`, `records-stock.ts`, generated OpenAPI.
- **Intake server**: `agents/tools/stage-outputs.ts` and `handlers.service.ts` (publish checks), `processing/stable-identity.service.ts`, `processing/attempts/attempt-currentness.repository.ts`, `processing/match/identity.service.ts` and `keys.ts`, `processing/brief/brief.service.ts`, `capture/evidence-observations.service.ts` (the lot estimate), `processing/stage-policy.service.ts` (pack digests), the synthetic lead and turn, and one migration for the packs and guides.
- **Frontend**: `operator/value-evidence.ts`, `components/ui/SourceChip*`, Review's record components, `components/processing/ExamineView.tsx`, `ObservationReading.tsx`, `ProposalDetails.tsx`, and their fixtures.
- **Other active changes**: `bi-048-match-with-examine` and its three followers read Match questions, not these fields; no delta of theirs touches the requirements this change modifies. `pnpm openspec:overlap --change bi-070-confidence-and-sources-on-every-value` reported no sync conflicts on 2026-12-18; seven other active changes touch the same capabilities on other requirements, and the check runs again before sync. `bi-043-import-parity-with-cli` reads Examine's fields and per-value `source_kind` as provenance in its proposal and design; whichever lands second adapts.
- **Prerequisites**: none.

## Open decisions and assumptions

Decided by Mitch on 2026-12-18: the names High, Medium and Low; one scale on every field; sources shown apart from confidence, with count, no-sources and conflict states; kinds shown with the sources (in the popover, since CS-2 on 2026-12-19); operator-entered values never warn for having no sources; a value derived from other fields cites them; conflicts found by the app count as well as those the agent declares; sources required on the fields other stages depend on; Examine's fields recorded individually with the identity fields together.

Also decided by Mitch on 2026-12-18, each as recommended in [design.md](design.md#risks-and-open-decisions):

- **CS-1.** The `shared-vm-agent/4` packs are replaced in place; no new profile version.
- **CS-3.** Sources are required on the identity group's values and on a quantity that has a value.
- **CS-4.** Regions on Research's sources are deferred.
- **CS-5.** A Research value may cite a web page its proposal lists.
- **CS-6.** A later value that only extends an earlier one is not a conflict.

Decided by Mitch on 2026-12-19:

- **CS-2 — The look of the confidence and sources display.** Mitch chose on 2026-12-19, from three options on the design canvas: one chip in two halves, confidence on the left and sources on the right, with a compact form for tables whose sources half is an icon and the number. [notes.md](notes.md) has the detail.

Assumptions: `source_kind` stays as it is, as the agent's description of the medium; the synthetic profile's one-line packs need no new text.
