# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. Paths are under `intake-server/src` unless noted. In short:

- **Outcomes and staleness.** Match owns its outcomes in `processing_match_outcome`, revisioned by `outcome_revision`. `nextStep` keeps a question or outcome only while its covered fingerprint is unchanged (`processing/match/outcome.ts`).
- **Approval.** Pass 3 runs at preparation. `pinnedValidationRefusal` checks the pins both when a preparation is published and at approval. Preparations are immutable.
- **Apply.** The executor runs only the creates its typed plan bindings name, and recovers lost create responses by create-intent attribution (`execution/effects/*`). Plans `/1`–`/3` are in `main`. `bench-effects-plan/4` belongs to BI-042 (`write-to-real-inventree`, D3; its PR-D builds it), and `bench-effects-plan/5` to BI-043 (`import-parity-with-cli`, D1; its PR-E builds it), whose D5 already plans a new manufacturer or supplier Part on an existing Part as an expected-state create.

Complexity is high. The change spans Match search, outcomes, preparation and apply, and adds an effects plan version after two that other changes are still building.

## Goals and constraints

- **Inputs, never outputs.** The app keeps running every search. The proposal's scope item 1 maps to the requirements in `specs/processing-match`.
- **Absence is proved, never assumed.** A level or uncoded stock fact read from a page not proved complete is `unknown`, never absent.
- **Frozen apply authority.** New effects run only from typed bindings in an immutable plan, with preconditions, receipts and recovery checks.
- **Earlier plans are untouched.** Plans `/1`–`/5` decode and run as their own changes define them, and an approved plan keeps its bytes and behaviour.
- **One key rule.** An MPN or SKU means the same thing in Match, pass 3, the executor's precondition and recovery.

## Decisions and alternatives

### Levels and uncoded stock are read completely

Levels apply only to a **candidate-backed decision**: add stock, or add stock and fill what's missing, on a Part candidate the question showed. A clear outcome, an operator-chosen Part (BI-022's "Choosing an existing Part for an operator lot") and New Part record no levels and plan as today (PM-8).

**One equivalence rule.** Two MPNs, or two SKUs, are the same exactly when their `mpnKey` is equal: Unicode NFKC normalisation, upper case, whitespace removed (`processing/match/keys.ts`, `mpnKey`). It is the rule Match's search already uses to accept a manufacturer or supplier row (`processing/match/search.ts`, `searchKey`). Match, pass 3, the executor's precondition and create-intent recovery all call this one function. If the executor can't import it from `processing/match`, it moves to a module both import; it is never copied.

**A read that is complete for that rule.** InvenTree's `mpn` and `sku` filters are exact. Search makes up for that by asking for each spelling and then running InvenTree's case-insensitive search (`search.ts`, `mpnSpellings`), which is enough to find candidates but can't prove that no row with an equal key exists: a row stored as `rc0603fr-07 10kl` matches none of the spellings asked for. So a level read doesn't filter by MPN or SKU at all. It reads every row of the Part, through `everyRow`, and keeps the rows whose key is equal:

- **Manufacturer Part:** `list_manufacturer_parts {part}`, keeping rows of the lot's manufacturer pk whose `mpnKey(MPN)` equals the lot's.
- **Supplier Part:** `list_supplier_parts {part, supplier}`, keeping rows whose `mpnKey(SKU)` equals the lot's.

A Part has few manufacturer and supplier rows, so the walk is short. A walk that `everyRow` can't prove complete is `unknown`, never absent. Each read gives one of five facts:

| Fact | When | Effect |
| --- | --- | --- |
| `existing(pk)` | One row with an equal key | The lot uses it. |
| `create` | No row with an equal key, in a walk proved complete | Apply creates it under the Part. |
| `n/a` | The lot has no MPN or manufacturer (or no supplier or SKU) | Nothing to create. |
| `ambiguous` | More than one row with an equal key | Blocks provisional answers (once `match-provisional-answers` adds them), and pass 3 blocks the lot with `level_ambiguous`. |
| `unknown` | The read failed or could not be proved complete | The search is unavailable, as for any failed read. Unknown is never read as absent. |

**Uncoded stock.** A separate `list_stock {part}` read, through `everyRow`, gives the candidate's uncoded stock fact:

- `none`: the complete list has no item without a batch code;
- `some`: the complete list has such items; the fact keeps a digest of every uncoded item's pk and quantity, and the candidate shows the first `MAX_MATCH_CANDIDATE_STOCK` as `stock_without_code`, with the count;
- `unknown`: the list could not be proved complete within one page. The question says the Part has more stock than Match can list. The search stays available.

The display sample is never used as proof. Only `none` makes a provisional add stock eligible; `match-provisional-answers` reads the fact for that check.

**Fingerprints.** The level facts and the uncoded stock fact (kind and digest) join the candidate's covered fingerprint (`coveredOf` and `questionCoveredOf`). So `nextStep` keeps a question or a decided outcome only while they are unchanged: a changed level or uncoded stock asks the question again, as changed batch-code stock does today.

**Outcome.** A candidate-backed decision's `MatchOutcome.levels` records the target's manufacturer and supplier facts as `existing`, `create`, `n/a` or `ambiguous`. `unknown` never reaches an outcome. If strict outcome decoding under `bench-intake-match-outcome/1` refuses an optional field, the outcome bumps to `/2`.

**Pass 3** re-reads both levels and the uncoded stock fact, with the same reads and rule, only for an outcome that records levels: a candidate-backed decision, whose `MatchOutcome.levels` holds the facts to compare. It blocks with:

- `level_changed`: an existing pk is gone, or a `create` level now exists, which would make a duplicate;
- `level_unknown`: a read failed or was not provably complete;
- `level_ambiguous`: more than one row;
- `uncoded_stock_changed`: the fact's kind or digest differs from the outcome's. An `unknown` fact at both times is not a finding, since no decision relied on it.

The preparation tree shows each level and its finding.

Outcomes without levels keep today's pass 3 and get no level reads or level findings:

- an operator-chosen Part, whose pass 3 reads the Part by pk only, with no list reads (`processing/match/validation.ts`, `chosenPartValidation`);
- a clear verdict, including one resolved to the Part an earlier run created for the lot's draft, which never recorded levels;
- New Part.

- **Rejected: a separate `stock` question kind.** Without adding to existing stock (PM-3), its options reduce to new stock and already imported, which the candidates question already offers. One answer then settles the Part and stock and keeps its Part pin.
- **Rejected: a level-choice step after the Part.** It doubles the questions for the common case where the codes decide.
- **Rejected: treating a capped stock page as complete.** A first page can hold only coded items while later pages hold uncoded stock.

### Apply creates levels under an existing Part

**Plan version (PM-9).** `/4` and `/5` are taken (see "Context and grounding"), so this change takes the next free version and plans it whole, following BI-042 D3 and BI-043 D1:

- plan `bench-effects-plan/6` and build `bench-effects/6`;
- capabilities `owned-fake-effects/6` for the owned fake and `inventree-effects/3` for designated servers, each with its manifest and its `CAPABILITY_GATES` entry (`execution/effects/effects-capability.ts`);
- `/6` admits every `/5` effect. Its create of a manufacturer or supplier Part on an existing Part is `/5`'s expected-state create (BI-043 D5), keyed by this change's rule and bound by the level bindings below;
- the deployment capability check gains the `/6` pair, and a target reaches the `/6` deployment through BI-042's generalised cutover (D8) and, for a designated target, BI-043's `pnpm apply:designate --next-build`.

Behaviour merges with `/6` unprovisioned, as BI-043 stages `/5`, and a cutover PR provisions it. Until then preparation writes the target's current version and plans as today: the preparation tree shows a lot's levels, and a level to be created is shown as not created on this deployment. Nothing is blocked for it, so the change regresses no lot that applies today.

Plans `/1`–`/5` decode and run as before. An approved plan of an earlier version keeps its bytes, digest and manifest, runs on its own build, and gains no level effect. A `/6` plan adds typed level bindings, which the strict decoder rebuilds like every other binding:

- `create_manufacturer_part`: `{part_pk, manufacturer_pk, mpn}`, keyed `(part pk, manufacturer pk, mpnKey(MPN))`;
- `create_supplier_part`: `{part_pk, supplier_pk, sku, manufacturer_part}`, keyed `(part pk, supplier pk, mpnKey(SKU))`;
- on each stock step, `supplier_part`: a reference that is either `{existing: pk}` or `{create: key}`;
- `manufacturer_part` on a supplier create is a reference of the same shape.

**Sharing and conflicts.** Two lots whose creates have the same key share one effect, and both lots' stock steps reference it. Two lots that share a supplier key but need different `manufacturer_part` references conflict: preparation blocks both lots with `level_conflict`, and nothing is deduplicated.

**Execution.**

- Preconditions: before dispatch, a create walks its Part's rows with the same complete read and refuses if a row with an equal key exists, or if the walk can't be proved complete. An `existing` reference re-reads its pk and refuses if it is gone.
- Dispatch: a `{create: key}` reference waits until that create's pk is attributed.
- Bodies: the supplier create's `manufacturer_part` and the stock body's `supplier_part` are the resolved references.
- Receipts list each created row with its key.
- Recovery: create-intent attribution covers the new creates by key, under the same rule. `effects-sent-body.ts` checks a supplier body's `manufacturer_part` and a stock body's `supplier_part` against the resolved references, not the Part subject's manufacturer key.

**Rejected here: adding the lot's quantity to an existing stock item (PM-3).** The transport has no stock-add operation, and an add is non-idempotent and creates no attributable record, so a retry after an unknown write could add the quantity twice. It needs a tracking-entry marker that recovery can search, which is a change of its own.

## State, authority and failure behavior

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| Candidate level facts and uncoded stock fact | The Part's manufacturer and supplier Part facts, and `none`/`some(digest)`/`unknown` uncoded stock with a display sample | Search | A newer search | Question, `nextStep` (covered fingerprint); from `match-provisional-answers`, the provisional check | Never derived from a page not proved complete |
| `MatchOutcome.levels` | The target's manufacturer and supplier Part facts | `recordOutcome` for a candidate-backed decision | A newer outcome | Preparation tree, pass 3, apply effects, Processing › Match | `existing` with a pk read in the deciding search, `create`, `n/a` or `ambiguous`; never `unknown`; absent on other outcomes |
| `bench-effects-plan/6` level bindings | The frozen creates and references for levels | Preparation, on a target whose deployment holds `/6` | Never (immutable plan) | Executor preconditions, dispatch, receipts, recovery | Every reference resolves to an existing pk or a create in the same plan; no supplier key has two manufacturer references |

**Authority.** Level creates run only through approval and the supervised executor, from the frozen `/6` plan, under a `/6` capability the deployment gate admits. No authority beyond `/5`'s expected-state creates is added.

**Failure.**

- An `unknown` level makes the search unavailable; an `unknown` uncoded stock fact keeps it available but never proves absence.
- A lost response from a level create is recovered through its create-intent attribution by key.

## Verification strategy

- **Fast tests:**
  - `match-rules` for the level facts and the uncoded stock fact;
  - `match-rules` for the equivalence rule: lower case, inner spaces and NFKC variants equal, other characters not;
  - contract tests for outcome levels and `/6` plan bindings, and `/1`–`/5` plans still decoding with their bytes unchanged.
- **PG tests:**
  - uncoded stock after the first page making the fact `unknown`, and a changed level asking the question again;
  - an existing manufacturer Part and an existing supplier Part stored under an equivalent spelling (lower case, with a space) read as `existing`, not `create`, by Match, by pass 3, by the executor's precondition and by recovery;
  - pass 3 unchanged for an operator-chosen Part (no list reads) and for a clear verdict resolved to an earlier run's Part (no level reads or findings);
  - apply under a `/6` plan: two lots sharing one supplier create, a `level_conflict`, an `existing` reference gone before dispatch, and a lost create response recovered (fake InvenTree);
  - a `/5` plan approved before the `/6` cutover running as approved, with no level effect, and preparation on a deployment without `/6` planning as today.
- **Frontend:** the level rows and uncoded stock.

## Migration, rollout and recovery

- **Migrations.** PR-A: none if `levels` is an optional outcome field (otherwise the outcome contract moves to `/2`) and the `/6` operation kinds fit the journal's existing kind check; otherwise one migration. PR-B: the deployment capability check with the `/6` build and capabilities, and the cutover's build list. Each takes the next free number when its PR is cut.
- **Apply.** The new effects are additive. Earlier preparations use plans `/1`–`/5` and have no level bindings, so they run as approved.
- **Rollout.** PR-A merges with `/6` unprovisioned. PR-B cuts the `pnpm dev` mock and designated targets over to `/6` through BI-042's generalised cutover, after BI-043's own cutover to `/5`. An external server moves only by `pnpm apply:designate --next-build` with Mitch's go-ahead.

## Risks and open decisions

**Decisions for Mitch.** The plan is written to each recommendation until Mitch decides.

- **PM-3 — More of the same stock.**
  - **Recommended:** defer to a follow-up change. There is no stock question: the candidate shows the Part's stock without a code, and the operator chooses new stock or already imported.
  - **Alternative:** build stock add here, with a tracking-entry marker that recovery can search, so a retry after an unknown write can't add the quantity twice.
- **PM-8 — Levels for operator-chosen Parts and clear outcomes.**
  - **Recommended:** defer. Only a decision on a candidate the question showed settles levels. A Part the operator chose by pk, and a clear verdict on an earlier run's Part, plan as today, with no creates under the existing Part.
  - **Alternative:** add level reads to the chosen-Part path and preparation-time level reads for a clear verdict's resolved Part, and amend BI-022's "Choosing an existing Part" requirement, whose pass 3 does no list reads today.

- **PM-9 — Which effects plan version carries the levels.**
  - **Applied (Claude, 2026-12-11, to avoid reordering BI-042 and BI-043; Mitch may revisit):** the next free version, `bench-effects-plan/6`, after BI-043's `/5`, reusing `/5`'s expected-state create on an existing Part. BI-049's PR-A waits on BI-042 PR-D and BI-043 PR-E; its cutover waits on BI-043's.
  - **Alternative:** fold the level bindings into BI-043's `/5` before its cutover, so one version and one cutover carry both. That changes BI-043's plan and makes its cutover wait on this change.
  - **Alternative:** BI-049 claims `/5` and BI-043 moves to `/6`, which reorders BI-043's plan, already in delivery.

**Deferred limits.** PM-3 and PM-8, if deferred, each become a follow-up item in the functionality index that owns the limit. The plan PR's body lists them.

**Risks.**

- Unverified until implementation: whether strict outcome decoding accepts an optional `levels`, and whether InvenTree's supplier SKU uniqueness conflicts with the shared-create preconditions. Each is checked in the task that relies on it.
- BI-043 D5 expects absence of a manufacturer or supplier Part "for that company", while this change keys by company and MPN or SKU. PR-A reconciles the two keys against BI-043's merged `/5` code and records the outcome in `notes.md`.
- BI-042 and BI-043 are still in delivery. If either changes its version, build or capability names, PR-A follows the merged names and updates this design.
