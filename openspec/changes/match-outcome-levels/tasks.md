# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Spec: [processing-match](specs/processing-match/spec.md).
- Reuse recommendation: extend Match's own search, covered fingerprint and outcomes, and BI-022's honest display of what a deployment can't apply, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `match-outcome-levels`. Index: BI-049.
- Before PR-A, resolve PM-3 and PM-8 ([design, Risks and open decisions](design.md#risks-and-open-decisions)) with Mitch. The tasks are written to the recommendations. PM-9 is decided when task 3 starts.
- Prerequisites:
  - BI-022 (`agent-stage-inputs-outputs`) through PR-G2c, which gives the `/7` pipeline and Processing › Match, before PR-A. PR-A waits on nothing else.
  - BI-043 (`import-parity-with-cli`) archived, which follows BI-042 (`write-to-real-inventree`) archived, before task 3 starts, unless PM-9 chooses folding into `/5` (design, PM-9).
  - BI-022's sync and archive, and every delivery task that task 3 adds, before this change's sync: `processing-match` exists only as BI-022's delta, and this change's modified blocks copy its text.
  - Independent of BI-048 (`match-with-examine`).
- Dependents: BI-050 (`match-provisional-answers`) needs PR-A merged. It doesn't use the level effects.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Level reads on the outcome and stock without a code | Behaviour | BI-022 PR-G2c | processing-match: "The match question", "Match settles the manufacturer and supplier Part", "One rule for equal MPNs and SKUs" |
| 2. Validation and display for levels | Behaviour | 1 | processing-match: "Validation compares the resolved target", "Fillable gaps", "Match settles the manufacturer and supplier Part" (a level to be created shown as not created), "One rule for equal MPNs and SKUs" |
| 3. Plan the level effects after BI-043 merges | Planning | 2; BI-043 archived (or BI-043 PR-E merged, if PM-9 folds into `/5`) | Design constraints C1–C6; the design addendum, spec deltas and delivery tasks reviewed and merged |
| Tasks added by 3 | Behaviour | As task 3 plans them | As task 3 plans them |
| 4. Sync specs and archive | Docs | 1–3 and every task 3 adds; BI-022 archived | All |

## PR delivery map

| Bundle | Outcome and included work | Tasks | Why this boundary | Prerequisites and order | Branch and subject | Gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A Levels | Match settles the manufacturer and supplier Part, pass 3 checks them, and Review shows a level to be created as not created by this import | 1, 2 | Outcome levels and their validation and display ship together, so a level never shows without pass 3 checking it. Apply is unchanged. | BI-022 PR-G2c merged; independent of BI-048. Base `main`. Migration: only if the outcome contract moves to `/2` and its storage needs one. | `feat/match-outcome-levels`; `feat(match-outcome-levels): settle the manufacturer and supplier Part` | `pnpm contracts:check`, intake fast tests, the Match and preparation PG files, the frontend checks, a demo recording. Independent review, CI green. |
| PR-P Level effects plan | The design addendum, spec deltas, delivery tasks and PR map for the level effects | 3 | A plan reviewed against merged code before anything is built | PR-A merged; BI-043 archived (or BI-043 PR-E merged, if PM-9 folds into `/5`); PM-9 decided. | `docs/match-outcome-levels-effects-plan`; `docs(match-outcome-levels): plan the level effects` | Strict validation, the overlap check, plan review rounds until clean against C1–C6, CI green. |
| Delivery PRs added by PR-P | As PR-P plans them | Tasks added by 3 | As PR-P plans them | PR-P merged | As PR-P plans them | As PR-P plans them |
| PR-Z Sync and archive | Sync the delta specs and archive the change | 4 | Closes the change | Every other bundle merged; BI-022 archived. | `docs/match-outcome-levels-archive`; `docs(match-outcome-levels): sync specs and archive` | Overlap check, strict validation, no unchecked box, review, CI green. |

Each migration takes the next free number when its PR is cut. Task 3 inserts its delivery tasks before task 4 and renumbers task 4 in the same plan PR.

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

## 2. Validation and display for levels

- PR delivery: PR-A.
- Outcome: for an outcome that records levels, pass 3 re-reads them and the uncoded stock fact and blocks on `level_changed`, `level_unknown`, `level_ambiguous` and `uncoded_stock_changed`; other outcomes keep today's pass 3. Preparation plans every lot as today, never blocks for a level to be created, and the preparation tree and Part record show such a level as not created by this import.
- Scope:
  - Level findings in `processing/match/validation.ts`, only for outcomes with `levels`; `chosenPartValidation` and the clear-verdict path unchanged.
  - `review/preparation-tree.ts` and the records read: each level and its finding, and a `create` level as not created by this import, following "Unsupported record changes are honest" (`openspec/specs/review-records/spec.md`) and the `confirmed_unavailable` wording (`frontend/src/components/review/records/ExistingPartFills.tsx`).
  - No change to `execution/effects/*`, the plan builder's output or any capability.
- Verification: PG tests for each level finding; pass 3 unchanged on an operator-chosen Part and on a clear verdict resolved to an earlier run's Part; a lot with a `create` level prepared and approved with plan bytes equal to the same lot without levels and nothing created for the level; an existing row under an equivalent spelling read as `existing` by pass 3; frontend tests for the not-created wording.

- [ ] 2.1 RED: the tests above.
- [ ] 2.2 GREEN: findings and display.
- [ ] 2.3 Refactor and run the checks.

## 3. Plan the level effects after BI-043 merges

- PR delivery: PR-P.
- Outcome: a reviewed plan, in this change, for apply creating a missing manufacturer or supplier Part under an existing Part and linking new stock to its supplier Part, written against the merged BI-042 and BI-043 code and the main specs they leave.
- Scope:
  - Decide PM-9 with Mitch first.
  - A design addendum covering the design's "What the addendum must cover", and stating how it meets each of constraints C1–C6.
  - Spec deltas against the then-current main specs, including the modified capability gates C2 names.
  - Delivery tasks, inserted before task 4, with their PR map, and the index entry's prerequisites (C1).
  - A state table for every persisted field the effects add.
- Approach: read the merged effects plan, capability, cutover and recovery code first, then write the addendum. Record what changed from the earlier `/6` design in `notes.md`.
- Verification: strict validation, the overlap check, and plan review rounds until a round finds nothing blocking within C1–C6 and the change's bar.

- [ ] 3.1 Decide PM-9 with Mitch.
- [ ] 3.2 Write the addendum, deltas and tasks against the merged code.
- [ ] 3.3 Review rounds until clean; merge PR-P.

## 4. Sync specs and archive

- PR delivery: PR-Z.

- [ ] 4.1 Reconcile `tasks.md`.
- [ ] 4.2 Run `pnpm openspec:overlap --change match-outcome-levels`.
- [ ] 4.3 Sync the delta specs.
- [ ] 4.4 Record open items in `notes.md`, archive and update the index links.
