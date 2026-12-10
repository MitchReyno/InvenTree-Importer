# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Spec: [processing-match](specs/processing-match/spec.md).
- Reuse recommendation: extend Match's own search, covered fingerprint and outcomes, and the apply plan's typed bindings, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `match-outcome-levels`. Index: BI-049.
- Before the first delivery PR, resolve PM-3, PM-8 and PM-9 ([design, Risks and open decisions](design.md#risks-and-open-decisions)) with Mitch. The tasks are written to the recommendations.
- Prerequisites:
  - BI-022 (`agent-stage-inputs-outputs`) through PR-G2c, which gives the `/7` pipeline and Processing › Match.
  - BI-042 (`write-to-real-inventree`) PR-D, which builds `bench-effects-plan/4`, and BI-043 (`import-parity-with-cli`) PR-E, which builds `/5` and its expected-state create on an existing Part, before PR-A: `/6` extends `/5`.
  - BI-043 PR-H, its cutover to `/5`, before PR-B, which cuts over to `/6`.
  - BI-022's, BI-042's and BI-043's sync and archive before this change's sync: `processing-match` exists only as BI-022's delta, and this change's modified blocks copy its text; `apply-execution` has pending deltas from all three.
  - Independent of BI-048 (`match-with-examine`).
- Dependents: BI-050 (`match-provisional-answers`) needs PR-A merged.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Level reads on the outcome and stock without a code | Behaviour | BI-022 PR-G2c | processing-match: "The match question", "Match settles the manufacturer and supplier Part", "One rule for equal MPNs and SKUs" |
| 2. Validation and apply for levels under an existing Part | Behaviour | 1; BI-042 PR-D, BI-043 PR-E | processing-match: "Validation compares the resolved target", "Fillable gaps", "Match settles the manufacturer and supplier Part", "Lots that disagree on a shared create are blocked"; processing-match: "One rule for equal MPNs and SKUs"; apply-execution: "Apply Match levels under an existing Part", "Match levels leave earlier plans as approved" (deployment without `/6`) |
| 3. Cutover to `/6` | Behaviour | 2; BI-043 PR-H | apply-execution: "Match levels leave earlier plans as approved" (plan approved before the cutover) |
| 4. Sync specs and archive | Docs | 1–3, BI-022, BI-042 and BI-043 archived | All |

## PR delivery map

| Bundle | Outcome and included work | Tasks | Why this boundary | Prerequisites and order | Branch and subject | Gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A Levels | Match settles the manufacturer and supplier Part, and apply can create them under an existing Part, with `/6` unprovisioned | 1, 2 | Outcome levels and the effects that consume them ship together, so a level never shows as to be created on a plan that can't make it; until the cutover, preparation says a level isn't created on this deployment. | BI-022 PR-G2c, BI-042 PR-D and BI-043 PR-E merged; independent of BI-048. Base `main`. Migration: only if the outcome contract moves to `/2` or the `/6` operation kinds need one. | `feat/match-outcome-levels`; `feat(match-outcome-levels): settle the manufacturer and supplier Part` | `pnpm contracts:check`, intake fast tests, the retained-plan contract tests with `/1`–`/5` byte stability, the Match and apply PG files against the fake InvenTree, the frontend checks. Independent review, CI green. |
| PR-B Cutover | Provision `/6` and cut targets over to it | 3 | Changes retained-target behaviour, reviewed apart from new code, as BI-042 and BI-043 do. | PR-A and BI-043 PR-H merged. Migration: the deployment capability check and the cutover build list. | `feat/match-outcome-levels-cutover`; `feat(match-outcome-levels): cut targets over to effects plan 6` | Cutover tests over the build list, an earlier approved plan running as approved, the dev setup test. Independent review, CI green. |
| PR-Z Sync and archive | Sync the delta specs and archive the change | 4 | Closes the change | PR-A and PR-B merged; BI-022, BI-042 and BI-043 archived. | `docs/match-outcome-levels-archive`; `docs(match-outcome-levels): sync specs and archive` | Overlap check, strict validation, no unchecked box, review, CI green. |

Each migration takes the next free number when its PR is cut.

## 1. Level reads on the outcome and stock without a code

- PR delivery: PR-A.
- Outcome: each Part candidate's manufacturer and supplier Part are read completely, and a candidate-backed decision's outcome names each as existing, to be created, not applicable or ambiguous. Candidates carry an uncoded stock fact and show a sample. Clear outcomes, operator-chosen Parts and New Part record no levels (PM-8).
- Scope:
  - Complete `list_manufacturer_parts {part}` and `list_supplier_parts {part, supplier}` walks through `everyRow` in `processing/match/search.ts`, keeping rows whose `mpnKey` equals the lot's, with the five facts in the design's table. `mpnKey` (`processing/match/keys.ts`) is the one equivalence rule.
  - A `list_stock {part}` read through `everyRow` giving `none`, `some` (digest, sample and count) or `unknown`.
  - Level facts and the uncoded stock fact in `coveredOf` and `questionCoveredOf`, so `nextStep` asks again when they change.
  - `MatchOutcome.levels`, as an optional field or under outcome contract `/2` if strict decoding refuses one.
  - Processing › Match and the question showing the levels and the stock.
- Verification:
  - `match-rules` fast tests for each level fact, the uncoded stock fact, the fingerprint and the equivalence rule;
  - PG tests for levels on a candidate-backed decision and none on clear or chosen-Part outcomes; an existing manufacturer Part and supplier Part under an equivalent spelling read as `existing`; an unknown level making the search unavailable; uncoded stock after the first page making the fact `unknown`; a changed level asking the question again;
  - frontend tests.

- [ ] 1.1 RED: the tests above.
- [ ] 1.2 GREEN: reads, facts, fingerprint, levels, view.
- [ ] 1.3 Refactor and run the checks.

## 2. Validation and apply for levels under an existing Part

- PR delivery: PR-A.
- Outcome: for an outcome that records levels, pass 3 re-reads them and the uncoded stock fact and blocks on `level_changed`, `level_unknown`, `level_ambiguous` and `uncoded_stock_changed`; other outcomes keep today's pass 3. On a deployment holding `/6`, preparation writes a `bench-effects-plan/6` with typed level bindings, shows the levels, and blocks `level_conflict`; on one without it, preparation plans as today and shows a level to be created as not created. Apply creates a missing manufacturer or supplier Part under an existing Part and links the new stock item to the supplier Part, with preconditions, receipts and recovery by key.
- Scope:
  - Level findings in `processing/match/validation.ts`, only for outcomes with `levels`; `chosenPartValidation` and the clear-verdict path unchanged.
  - `review/preparation-tree.ts` and the plan builder: the `/6` bindings, shared create keys and `level_conflict`, and the not-created note on an earlier capability.
  - `execution/effects/effects-plan.ts`: `bench-effects-plan/6` and build `bench-effects/6` in the version table and decoder, with `/1`–`/5` unchanged.
  - `execution/effects/effects-capability.ts`: the `owned-fake-effects/6` and `inventree-effects/3` manifests and `CAPABILITY_GATES` entries, unprovisioned.
  - `execution/effects/*`: preconditions by the complete walk and `mpnKey`, dispatch waiting on `{create: key}`, the supplier and stock bodies, receipts.
  - `execution/effects/effects-sent-body.ts`: recovery checks of `manufacturer_part` and `supplier_part` against the resolved references, and attribution by key under `mpnKey`.
  - The fake InvenTree's `/6` behaviour and the effect results, each behaviour citing its source.
- Verification: retained-plan contract tests (`/6` round trip, `/1`–`/5` still decoding with unchanged bytes, a reference to a missing create refused); PG tests for pass 3 unchanged on an operator-chosen Part and on a clear verdict resolved to an earlier run's Part; PG apply tests against the fake InvenTree for two lots sharing one supplier create, a `level_conflict`, an `existing` reference gone before dispatch, an existing row under an equivalent spelling refusing a create at the precondition and attributed in recovery, and a lost create response recovered; receipt tests.

- [ ] 2.1 RED: validation, preparation and apply tests.
- [ ] 2.2 GREEN: findings, the `/6` plan and effects.
- [ ] 2.3 Refactor and run the checks.

## 3. Cutover to `/6`

- PR delivery: PR-B.
- Outcome: the `pnpm dev` mock and designated targets move to `bench-effects/6`, and plans approved earlier still run as approved.
- Scope:
  - A migration adding the `/6` build and capabilities to the deployment capability check, and `bench-effects/6` to BI-042's generalised cutover build list.
  - The dev setup provisioning `owned-fake-effects/6`, and `pnpm apply:designate --next-build` (BI-043) reaching `inventree-effects/3`.
- Verification: cutover tests parameterised over `/5`→`/6` for owned and designated targets; a `/5` plan approved before the cutover running as approved with no level effect; the dev setup test.

- [ ] 3.1 RED: the tests above.
- [ ] 3.2 GREEN: migration, provisioning and cutover.
- [ ] 3.3 Refactor and run the checks.

## 4. Sync specs and archive

- PR delivery: PR-Z.

- [ ] 4.1 Reconcile `tasks.md`.
- [ ] 4.2 Run `pnpm openspec:overlap --change match-outcome-levels`.
- [ ] 4.3 Sync the delta specs.
- [ ] 4.4 Record open items in `notes.md`, archive and update the index links.
