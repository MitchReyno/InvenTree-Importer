# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. Paths are under `intake-server/src` unless noted. In short:

- **Outcomes and staleness.** Match owns its outcomes in `processing_match_outcome`, revisioned by `outcome_revision`. `nextStep` keeps a question or outcome only while its covered fingerprint is unchanged (`processing/match/outcome.ts`).
- **Approval.** Pass 3 runs at preparation. `pinnedValidationRefusal` checks the pins both when a preparation is published and at approval. Preparations are immutable.
- **Apply.** The executor runs only the creates its typed plan bindings name, and recovers lost create responses by create-intent attribution (`execution/effects/*`).

Complexity is high. The change spans Match search, outcomes, preparation and apply, and adds an effects plan version.

## Goals and constraints

- **Inputs, never outputs.** The app keeps running every search. The proposal's scope item 1 maps to the requirements in `specs/processing-match`.
- **Absence is proved, never assumed.** A level or uncoded stock fact read from a page not proved complete is `unknown`, never absent.
- **Frozen apply authority.** New effects run only from typed bindings in an immutable plan, with preconditions, receipts and recovery checks.
- **Earlier plans are untouched.** Plans `/1`–`/3` decode and run as today.

## Decisions and alternatives

### Levels and uncoded stock are read completely

Levels apply only to a **candidate-backed decision**: add stock, or add stock and fill what's missing, on a Part candidate the question showed. A clear outcome, an operator-chosen Part (BI-022's "Choosing an existing Part for an operator lot") and New Part record no levels and plan as today (PM-8).

For each Part candidate, Match reads its manufacturer and supplier Part exactly, using the filters the reader already supports, and through `everyRow`, so a read that cannot be proved complete is not read as absent:

- **Manufacturer Part:** `list_manufacturer_parts {part, mpn}`, filtered by `mpnKey` and the manufacturer's pk.
- **Supplier Part:** `list_supplier_parts {part, supplier, sku}`, filtered the same way.

Each read gives one of five facts:

| Fact | When | Effect |
| --- | --- | --- |
| `existing(pk)` | One row | The lot uses it. |
| `create` | No row, proved complete | Apply creates it under the Part. |
| `n/a` | The lot has no MPN or manufacturer (or no supplier or SKU) | Nothing to create. |
| `ambiguous` | More than one row | Blocks provisional answers (once `match-provisional-answers` adds them), and pass 3 blocks the lot with `level_ambiguous`. |
| `unknown` | The read failed or could not be proved complete | The search is unavailable, as for any failed read. Unknown is never read as absent. |

**Uncoded stock.** A separate `list_stock {part}` read, through `everyRow`, gives the candidate's uncoded stock fact:

- `none`: the complete list has no item without a batch code;
- `some`: the complete list has such items; the fact keeps a digest of every uncoded item's pk and quantity, and the candidate shows the first `MAX_MATCH_CANDIDATE_STOCK` as `stock_without_code`, with the count;
- `unknown`: the list could not be proved complete within one page. The question says the Part has more stock than Match can list. The search stays available.

The display sample is never used as proof. Only `none` makes a provisional add stock eligible; `match-provisional-answers` reads the fact for that check.

**Fingerprints.** The level facts and the uncoded stock fact (kind and digest) join the candidate's covered fingerprint (`coveredOf` and `questionCoveredOf`). So `nextStep` keeps a question or a decided outcome only while they are unchanged: a changed level or uncoded stock asks the question again, as changed batch-code stock does today.

**Outcome.** A candidate-backed decision's `MatchOutcome.levels` records the target's manufacturer and supplier facts as `existing`, `create`, `n/a` or `ambiguous`. `unknown` never reaches an outcome. If strict outcome decoding under `bench-intake-match-outcome/1` refuses an optional field, the outcome bumps to `/2`.

**Pass 3** re-reads both levels and the uncoded stock fact for the outcome's target, and blocks with:

- `level_changed`: an existing pk is gone, or a `create` level now exists, which would make a duplicate;
- `level_unknown`: a read failed or was not provably complete;
- `level_ambiguous`: more than one row;
- `uncoded_stock_changed`: the fact's kind or digest differs from the outcome's. An `unknown` fact at both times is not a finding, since no decision relied on it.

The preparation tree shows each level and its finding.

- **Rejected: a separate `stock` question kind.** Without adding to existing stock (PM-3), its options reduce to new stock and already imported, which the candidates question already offers. One answer then settles the Part and stock and keeps its Part pin.
- **Rejected: a level-choice step after the Part.** It doubles the questions for the common case where the codes decide.
- **Rejected: treating a capped stock page as complete.** A first page can hold only coded items while later pages hold uncoded stock.

### Apply creates levels under an existing Part

Preparation writes `bench-effects-plan/4`. Plans `/1`–`/3` decode and run as today. A `/4` plan adds typed level bindings, which the strict decoder rebuilds like every other binding:

- `create_manufacturer_part`: `{part_pk, manufacturer_pk, mpn}`, keyed `(part pk, manufacturer pk, normalised MPN)`;
- `create_supplier_part`: `{part_pk, supplier_pk, sku, manufacturer_part}`, keyed `(part pk, supplier pk, SKU)`;
- on each stock step, `supplier_part`: a reference that is either `{existing: pk}` or `{create: key}`;
- `manufacturer_part` on a supplier create is a reference of the same shape.

**Sharing and conflicts.** Two lots whose creates have the same key share one effect, and both lots' stock steps reference it. Two lots that share a supplier key but need different `manufacturer_part` references conflict: preparation blocks both lots with `level_conflict`, and nothing is deduplicated.

**Execution.**

- Preconditions: before dispatch, a create re-reads its key and refuses if a row exists. An `existing` reference re-reads its pk and refuses if it is gone.
- Dispatch: a `{create: key}` reference waits until that create's pk is attributed.
- Bodies: the supplier create's `manufacturer_part` and the stock body's `supplier_part` are the resolved references.
- Receipts list each created row with its key.
- Recovery: create-intent attribution covers the new creates by key. `effects-sent-body.ts` checks a supplier body's `manufacturer_part` and a stock body's `supplier_part` against the resolved references, not the Part subject's manufacturer key.

**Rejected here: adding the lot's quantity to an existing stock item (PM-3).** The transport has no stock-add operation, and an add is non-idempotent and creates no attributable record, so a retry after an unknown write could add the quantity twice. It needs a tracking-entry marker that recovery can search, which is a change of its own.

## State, authority and failure behavior

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| Candidate level facts and uncoded stock fact | The Part's manufacturer and supplier Part facts, and `none`/`some(digest)`/`unknown` uncoded stock with a display sample | Search | A newer search | Question, `nextStep` (covered fingerprint); from `match-provisional-answers`, the provisional check | Never derived from a page not proved complete |
| `MatchOutcome.levels` | The target's manufacturer and supplier Part facts | `recordOutcome` for a candidate-backed decision | A newer outcome | Preparation tree, pass 3, apply effects, Processing › Match | `existing` with a pk read in the deciding search, `create`, `n/a` or `ambiguous`; never `unknown`; absent on other outcomes |
| `bench-effects-plan/4` level bindings | The frozen creates and references for levels | Preparation | Never (immutable plan) | Executor preconditions, dispatch, receipts, recovery | Every reference resolves to an existing pk or a create in the same plan; no supplier key has two manufacturer references |

**Authority.** Level creates run only through approval and the supervised executor, from the frozen `/4` plan. No new authority is added.

**Failure.**

- An `unknown` level makes the search unavailable; an `unknown` uncoded stock fact keeps it available but never proves absence.
- A lost response from a level create is recovered through its create-intent attribution by key.

## Verification strategy

- **Fast tests:**
  - `match-rules` for the level facts and the uncoded stock fact;
  - contract tests for outcome levels and `/4` plan bindings, and `/1`–`/3` plans still decoding.
- **PG tests:**
  - uncoded stock after the first page making the fact `unknown`, and a changed level asking the question again;
  - apply under a `/4` plan: two lots sharing one supplier create, a `level_conflict`, an `existing` reference gone before dispatch, and a lost create response recovered (fake InvenTree).
- **Frontend:** the level rows and uncoded stock.

## Migration, rollout and recovery

- **Migrations.** PR-A: none if `levels` is an optional outcome field; otherwise the outcome contract moves to `/2`. The `/4` effects plan is a contract version, not a migration. If a migration is needed, it takes the next free number when PR-A is cut (`0069` is free today).
- **Apply.** The new effects are additive. Earlier preparations use plans `/1`–`/3` and have no `levels`, so they plan as today.

## Risks and open decisions

**Decisions for Mitch.** The plan is written to each recommendation until Mitch decides.

- **PM-3 — More of the same stock.**
  - **Recommended:** defer to a follow-up change. There is no stock question: the candidate shows the Part's stock without a code, and the operator chooses new stock or already imported.
  - **Alternative:** build stock add here, with a tracking-entry marker that recovery can search, so a retry after an unknown write can't add the quantity twice.
- **PM-8 — Levels for operator-chosen Parts and clear outcomes.**
  - **Recommended:** defer. Only a decision on a candidate the question showed settles levels. A Part the operator chose by pk, and a clear verdict on an earlier run's Part, plan as today, with no creates under the existing Part.
  - **Alternative:** add level reads to the chosen-Part path and preparation-time level reads for a clear verdict's resolved Part, and amend BI-022's "Choosing an existing Part" requirement, whose pass 3 does no list reads today.

**Deferred limits.** PM-3 and PM-8, if deferred, each become a follow-up item in the functionality index that owns the limit. The plan PR's body lists them.

**Risks.**

- Unverified until implementation: whether strict outcome decoding accepts an optional `levels`, and whether InvenTree's supplier SKU uniqueness conflicts with the shared-create preconditions. Each is checked in the task that relies on it.
