# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Spec: [processing-match](specs/processing-match/spec.md).
- Reuse recommendation: extend Match's own search, covered fingerprint and outcomes, and the apply plan's typed bindings, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `match-outcome-levels`. Index: BI-049.
- Before the first delivery PR, resolve PM-3 and PM-8 ([design, Risks and open decisions](design.md#risks-and-open-decisions)) with Mitch. The tasks are written to the recommendations.
- Prerequisites:
  - BI-022 (`agent-stage-inputs-outputs`) through PR-G2c, which gives the `/7` pipeline and Processing › Match.
  - BI-022's sync and archive before this change's sync: `processing-match` exists only as BI-022's delta, and this change's modified blocks copy its text.
  - Independent of BI-048 (`match-with-examine`).
- Dependents: BI-050 (`match-provisional-answers`) needs PR-A merged.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Level reads on the outcome and stock without a code | Behaviour | BI-022 PR-G2c | processing-match: "The match question", "Match settles the manufacturer and supplier Part" |
| 2. Validation and apply for levels under an existing Part | Behaviour | 1 | processing-match: "Validation compares the resolved target", "Fillable gaps", "Match settles the manufacturer and supplier Part", "Lots that disagree on a shared create are blocked" |
| 3. Sync specs and archive | Docs | 1–2, BI-022 archived | All |

## PR delivery map

| Bundle | Outcome and included work | Tasks | Why this boundary | Prerequisites and order | Branch and subject | Gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A Levels | Match settles the manufacturer and supplier Part, and apply creates them under an existing Part | 1, 2 | Outcome levels and the effects that consume them must ship together, or a level would show as created but never be made. | BI-022 PR-G2c merged; independent of BI-048. Base `main`. Migration: none unless the outcome contract moves to `/2`; the effects plan moves to `/4`. | `feat/match-outcome-levels`; `feat(match-outcome-levels): settle the manufacturer and supplier Part` | `pnpm contracts:check`, intake fast tests, the retained-plan contract tests, the Match and apply PG files against the fake InvenTree, the frontend checks. Independent review, CI green. |
| PR-Z Sync and archive | Sync the delta specs and archive the change | 3 | Closes the change | PR-A merged; BI-022 archived. | `docs/match-outcome-levels-archive`; `docs(match-outcome-levels): sync specs and archive` | Overlap check, strict validation, no unchecked box, review, CI green. |

If PR-A needs a migration, it takes the next free number when it is cut (`0069` is free today).

## 1. Level reads on the outcome and stock without a code

- PR delivery: PR-A.
- Outcome: each Part candidate's manufacturer and supplier Part are read completely, and a candidate-backed decision's outcome names each as existing, to be created, not applicable or ambiguous. Candidates carry an uncoded stock fact and show a sample. Clear outcomes, operator-chosen Parts and New Part record no levels (PM-8).
- Scope:
  - Exact `list_manufacturer_parts {part, mpn}` and `list_supplier_parts {part, supplier, sku}` reads through `everyRow` in `processing/match/search.ts`, with the five facts in the design's table.
  - A `list_stock {part}` read through `everyRow` giving `none`, `some` (digest, sample and count) or `unknown`.
  - Level facts and the uncoded stock fact in `coveredOf` and `questionCoveredOf`, so `nextStep` asks again when they change.
  - `MatchOutcome.levels`, as an optional field or under outcome contract `/2` if strict decoding refuses one.
  - Processing › Match and the question showing the levels and the stock.
- Verification:
  - `match-rules` fast tests for each level fact, the uncoded stock fact and the fingerprint;
  - PG tests for levels on a candidate-backed decision and none on clear or chosen-Part outcomes; an unknown level making the search unavailable; uncoded stock after the first page making the fact `unknown`; a changed level asking the question again;
  - frontend tests.

- [ ] 1.1 RED: the tests above.
- [ ] 1.2 GREEN: reads, facts, fingerprint, levels, view.
- [ ] 1.3 Refactor and run the checks.

## 2. Validation and apply for levels under an existing Part

- PR delivery: PR-A.
- Outcome: pass 3 re-reads the levels and the uncoded stock fact and blocks on `level_changed`, `level_unknown`, `level_ambiguous` and `uncoded_stock_changed`. Preparation writes a `bench-effects-plan/4` with typed level bindings, shows the levels, and blocks `level_conflict`. Apply creates a missing manufacturer or supplier Part under an existing Part and links the new stock item to the supplier Part, with preconditions, receipts and recovery by key.
- Scope:
  - Level findings in `processing/match/validation.ts`.
  - `review/preparation-tree.ts` and the plan builder: the `/4` bindings, shared create keys and `level_conflict`.
  - `execution/effects/effects-plan.ts`: the `/4` decoder, with `/1`–`/3` unchanged.
  - `execution/effects/*`: preconditions, dispatch waiting on `{create: key}`, the supplier and stock bodies, receipts.
  - `execution/effects/effects-sent-body.ts`: recovery checks of `manufacturer_part` and `supplier_part` against the resolved references.
  - The fake InvenTree's endpoints and the effect results.
- Verification: retained-plan contract tests (`/4` round trip, `/1`–`/3` still decoding, a reference to a missing create refused); PG apply tests against the fake InvenTree for two lots sharing one supplier create, a `level_conflict`, an `existing` reference gone before dispatch, and a lost create response recovered; receipt tests.

- [ ] 2.1 RED: validation, preparation and apply tests.
- [ ] 2.2 GREEN: findings, the `/4` plan and effects.
- [ ] 2.3 Refactor and run the checks.

## 3. Sync specs and archive

- PR delivery: PR-Z.

- [ ] 3.1 Reconcile `tasks.md`.
- [ ] 3.2 Run `pnpm openspec:overlap --change match-outcome-levels`.
- [ ] 3.3 Sync the delta specs.
- [ ] 3.4 Record open items in `notes.md`, archive and update the index links.
