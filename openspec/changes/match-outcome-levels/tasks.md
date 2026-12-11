# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Spec: [processing-match](specs/processing-match/spec.md).
- Reuse recommendation: extend Match's own search, covered fingerprint and outcomes, and BI-022's honest display of what a deployment can't apply, with no new dependency (proposal, "Reuse and dependency assessment").
- Change name: `match-outcome-levels`. Index: BI-049.
- Before PR-A, resolve PM-3 and PM-8 ([design, Risks and open decisions](design.md#risks-and-open-decisions)) with Mitch. The tasks are written to the recommendations. PM-9 is decided when task 3 starts.
- Prerequisites:
  - BI-022 (`agent-stage-inputs-outputs`) through PR-G2c, which gives the `/7` pipeline and Processing › Match, before PR-A. PR-A waits on nothing else.
  - Task 3 depends on PM-9 (design, "Apply is planned after BI-043 merges"). For a new version after `/5`: BI-043 (`import-parity-with-cli`) archived, which follows BI-042 (`write-to-real-inventree`) archived, before task 3 starts. For a fold into `/5`: BI-043 PR-E merged and its PR-H (cutover) not yet merged; BI-043's plan then owns the effect deltas, delivery and cutover gates, and this change only records the dependency.
  - BI-022's sync and archive before this change's sync: `processing-match` exists only as BI-022's delta, and this change's modified blocks copy its text. Also, before the sync, the level effects merged: every delivery task task 3 adds here (new version), or the BI-043 tasks it names (fold into `/5`).
  - Independent of BI-048 (`match-with-examine`).
- Dependents: BI-050 (`match-provisional-answers`) needs PR-A merged. It doesn't use the level effects.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work it covers, staging `tasks.md` in the same commit. Review, publication, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Level reads on the outcome and stock without a code | Behaviour | BI-022 PR-G2c | processing-match: "The match question", "Match settles the manufacturer and supplier Part", "Each level settles one company and one code", "One rule for equal MPNs and SKUs" |
| 2. Validation and display for levels | Behaviour | 1 | processing-match: "Validation compares the resolved target", "Fillable gaps", "Match settles the manufacturer and supplier Part" (a level to be created shown as not created), "A preparation shows the levels it validated", "One rule for equal MPNs and SKUs" |
| 3. Plan the level effects after BI-043 merges | Planning | 2; PM-9 decided; then BI-043 archived (new version), or BI-043 PR-E merged and PR-H not merged (fold into `/5`) | Design constraints C1–C6. New version: the addendum, spec deltas and delivery tasks here, reviewed and merged. Fold into `/5`: the same content reviewed and merged in BI-043's plan, and the dependency recorded here |
| Tasks added by 3 (new version only) | Behaviour | As task 3 plans them | As task 3 plans them |
| 4. Sync specs and archive | Docs | 1–3; the level effects merged (the tasks task 3 adds, or the BI-043 tasks it names); BI-022 archived | All |

## PR delivery map

| Bundle | Outcome and included work | Tasks | Why this boundary | Prerequisites and order | Branch and subject | Gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A Levels | Match settles the manufacturer and supplier Part, pass 3 checks them, and Review shows a level to be created as not created by this import | 1, 2 | Outcome levels and their validation and display ship together, so a level never shows without pass 3 checking it. Apply is unchanged. | BI-022 PR-G2c merged; independent of BI-048. Base `main`. Migration: only if the outcome contract moves to `/2` and its storage needs one. | `feat/match-outcome-levels`; `feat(match-outcome-levels): settle the manufacturer and supplier Part` | `pnpm contracts:check`; `pnpm test:intake` (fast, including `tests/match-rules.test.ts`, `tests/inventory-match-reads.test.ts`, `tests/preparation-tree.test.ts`); the PG files `tests/pg/match.test.ts`, `tests/pg/match-validation.test.ts`, `tests/pg/match-validation-identity.test.ts`, `tests/pg/preparation-tree.test.ts`, `tests/pg/stage-preparation.test.ts` and `tests/pg/manual.test.ts`, each run alone with `pnpm --filter @invimport/intake-server exec tsx --test --test-global-setup=tests/support/global-setup.ts <file>` (the full tier runs in CI); `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`; a demo recording. Independent review, CI green. |
| PR-P Level effects plan | New version: the design addendum, spec deltas, delivery tasks and PR map for the level effects. Fold into `/5`: the dependency on the BI-043 tasks that deliver them, recorded in this design, `tasks.md` and the index, with no apply-capability delta here | 3 | A plan reviewed against merged code before anything is built | PR-A merged; PM-9 decided; BI-043 archived (new version), or BI-043 PR-E merged, PR-H not merged and BI-043's plan PR carrying the level effects merged (fold into `/5`). | `docs/match-outcome-levels-effects-plan`; `docs(match-outcome-levels): plan the level effects` | `pnpm exec openspec validate match-outcome-levels --strict`, for a new version `pnpm openspec:overlap --change match-outcome-levels`; for a fold, a pairwise ownership check that no requirement has a pending operation in both BI-049 and BI-043 (not the full overlap check for BI-043, which still rejects BI-022's and BI-042's pending shared requirements then; each change runs the full check at its own sync), `pnpm lint:markdown`, plan review rounds until clean against C1–C6, CI green. |
| Delivery PRs added by PR-P (new version only) | As PR-P plans them | Tasks added by 3 | As PR-P plans them | PR-P merged | As PR-P plans them | As PR-P plans them |
| PR-Z Sync and archive | Sync the delta specs and archive the change | 4 | Closes the change | Every other bundle merged; BI-022 archived. New version: the delivery PRs PR-P adds merged. Fold into `/5`: the BI-043 delivery PRs that PR-P names for the level effects merged (PR-P only records them). | `docs/match-outcome-levels-archive`; `docs(match-outcome-levels): sync specs and archive` | Overlap check, strict validation, no unchecked box, review, CI green. |

Each migration takes the next free number when its PR is cut. For a new version, task 3 inserts its delivery tasks before task 4 and renumbers task 4 in the same plan PR. For a fold into `/5`, it adds no task here.

## 1. Level reads on the outcome and stock without a code

- PR delivery: PR-A.
- Outcome: each Part candidate's manufacturer and supplier Part are read completely, and a candidate-backed decision's outcome names each as existing, to be created, not applicable, unresolved or ambiguous, with the company and code it settled pinned. Candidates carry an uncoded stock fact and show a sample. Clear outcomes, operator-chosen Parts and New Part record no levels (PM-8).
- Scope:
  - Complete `list_manufacturer_parts {part}` and `list_supplier_parts {part, supplier}` walks through `everyRow` in `processing/match/search.ts`, keeping rows whose `mpnKey` equals the lot's, with the six facts in the design's table. `mpnKey` (`processing/match/keys.ts`) is the one equivalence rule.
  - Key resolution by the design's precedence ("Which company and code a level settles"): the operator's pk-carrying keys, then keys a candidate row confirms; no company or competing pairs give `unresolved`. The resolved company pk and normalised code are pinned with each fact.
  - The row-scope check in `rowMatchesOperation` (`inventory/match-reads.ts`): a `list_manufacturer_parts {part}` row of another Part, or a `list_supplier_parts {part, supplier}` row of another Part or supplier, makes the read malformed.
  - A `list_stock {part}` read through `everyRow` giving `none`, `some` (digest, sample and count) or `unknown`.
  - Level facts and the uncoded stock fact in `coveredOf` and `questionCoveredOf`, so `nextStep` asks again when they change.
  - `MatchOutcome.levels`, as an optional field or under outcome contract `/2` if strict decoding refuses one.
  - Processing › Match and the question showing the levels and the stock.
- Verification:
  - `match-rules` fast tests for each level fact, the uncoded stock fact, the fingerprint, the equivalence rule and key resolution (operator precedence; name-only MPN, unconfirmed maker name, supplier-less SKU and house number `unresolved`; two competing ranked MPNs `unresolved`);
  - `inventory-match-reads` fast tests: a complete response with another Part's manufacturer row, and with another Part's or supplier's supplier row, refused as malformed;
  - PG tests for levels on a candidate-backed decision and none on clear or chosen-Part outcomes; an existing manufacturer Part and supplier Part under an equivalent spelling read as `existing`; an unknown level making the search unavailable; a complete but wrong-scope response making the search unavailable, never `existing` or `create`; a name-only key and conflicting keys recorded as `unresolved`; uncoded stock after the first page making the fact `unknown`; a changed level asking the question again;
  - frontend tests.
- Requirement (plan review round 4, finding 2): a level is `create` only when its company is confirmed by its pk; a supplier or maker known only by name, or a row the deciding search's spellings missed, never gives `create`. This task decides whether to add an authoritative company-resolution read before deciding absence, and records the decision in `notes.md` (and updates the photographed-lot scenario if it adds one). Test: PG cases in `tests/pg/match.test.ts` with keys built by the real `aliasKey`, `examineKeys` and `operatorKeys`, not hand-written keys: an operator-confirmed Mouser pk with no row gives `create`; a photographed lot whose supplier is only named gives `unresolved`; an equivalent-spelling row the search missed never gives `create`.

- [ ] 1.1 RED: the tests above.
- [ ] 1.2 GREEN: reads, facts, fingerprint, levels, view.
- [ ] 1.3 Refactor and run the checks.

## 2. Validation and display for levels

- PR delivery: PR-A.
- Outcome: for an outcome that records levels, pass 3 re-reads them and the uncoded stock fact and blocks on `level_changed`, `level_unknown`, `level_ambiguous` and `uncoded_stock_changed`; other outcomes keep today's pass 3. Preparation plans every lot as today, never blocks for a level to be created, and the preparation tree and Part record show such a level as not created by this import.
- Scope:
  - Level findings in `processing/match/validation.ts`, only for outcomes with `levels`, reading each level with the outcome's pinned company and code and the row-scope check; no read or finding for `n/a` or `unresolved`; `chosenPartValidation` and the clear-verdict path unchanged.
  - `review/repository.ts` (`tree`) and `review/preparation-tree.ts`: the level rows projected from the preparation's pin, the `manual_match_validation` row's `outcome_revision` (the `processing_match_outcome` row at that revision), never live Match; a `create` or `unresolved` level as a display-only `not_created` node (`contracts/src/preparation-tree.ts`), not counted by `accountsForPlan` or as a write, and excluded from the frontend's new and update groups and counts (`frontend/src/changes/model.ts`) as `not_ticked` is.
  - The records read: each level and its finding, and a `create` level as not created by this import, following "Unsupported record changes are honest" (`openspec/specs/review-records/spec.md`) and the `confirmed_unavailable` wording (`frontend/src/components/review/records/ExistingPartFills.tsx`).
  - No change to `execution/effects/*`, the plan builder's output or any capability.
  - Requirement (plan review round 4, finding 3): any reread of a level recorded `ambiguous` blocks until Match decides the lot again: `level_ambiguous` while several rows match, `level_changed` when one or none does. Test: PG cases in `tests/pg/match-validation.test.ts` going from two matching rows to one and from two to none, each blocked.
  - Requirement (plan review round 5, non-blocking): a transport failure on the uncoded-stock reread follows the design's `unknown` policy (`unknown` at both times is no finding), although the read journal today turns any unavailable read into a blocking `unavailable` finding (`review/match-gate.ts`, `anyUnavailable`). Test: a PG regression in `tests/pg/match-validation.test.ts` where the uncoded-stock reread fails in transport on an outcome whose fact was `unknown`, kept apart from a failed required level read, which still blocks, with the failure receipt retained in the journal in both cases.
  - Requirement (plan review round 4, finding 4): blocking level findings show through the blocked-preparation issues path (`blockedPreparation`, `review/prepare-selection.ts`), keyed to that preparation command; the immutable tree shows only a successful preparation's levels. Test: PG cases in `tests/pg/stage-preparation.test.ts` for a blocked command showing its level finding in that command's issues, and a successful preparation's tree showing its levels.
- Verification: PG tests for each level finding; pass 3 unchanged on an operator-chosen Part and on a clear verdict resolved to an earlier run's Part; no level reads or findings for an `unresolved` level; `level_unknown` for a complete but wrong-scope response; a lot with a `create` level prepared and approved with plan bytes equal to the same lot without levels and nothing created for the level; an existing row under an equivalent spelling read as `existing` by pass 3; an old preparation's tree after the supplier Part is added and Check again (or Change) runs, still showing the level it pinned; a `preparation-tree` fast test that a `not_created` node isn't counted as a write; frontend tests for the not-created wording.

- [ ] 2.1 RED: the tests above.
- [ ] 2.2 GREEN: findings and display.
- [ ] 2.3 Refactor and run the checks.

## 3. Plan the level effects after BI-043 merges

- PR delivery: PR-P.
- Outcome: a reviewed plan for apply creating a missing manufacturer or supplier Part under an existing Part and linking new stock to its supplier Part, written against the merged BI-042 and BI-043 code, in the change PM-9 makes its owner.
- Scope:
  - Decide PM-9 with Mitch first. The rest of the scope depends on it.
  - **New version after `/5` (BI-049 owns the deltas).** After BI-043 archives: a design addendum here covering the design's "What the addendum must cover" and stating how it meets each of constraints C1–C6; spec deltas against the then-current main specs, including the modified capability gates C2 names; delivery tasks, inserted before task 4, with their PR map; the index entry's prerequisites (C1); and a state table for every persisted field the effects add.
  - **Fold into `/5` (BI-043 owns the deltas).** Before BI-043's PR-H merges: the same addendum content, deltas, tasks and state table go into BI-043's plan through a plan PR of BI-043's own (its change name and branch), under C1–C6 where they apply, and BI-043's cutover gates cover the level effects. Here, PR-P records the dependency on those BI-043 tasks and PRs in this design, these tasks and the BI-049 index entry, writes no apply-capability delta and adds no delivery task.
- Approach: read the merged effects plan, capability, cutover and recovery code first, then write the addendum. Record what changed from the earlier `/6` design in `notes.md`.
- Verification: strict validation of each change the plan touches; for a new version, this change's overlap check; for a fold, a pairwise BI-049/BI-043 ownership check that no requirement is pending in both, with the full overlap check left to each change's sync (plan review round 4, finding 5); and plan review rounds until a round finds nothing blocking within C1–C6 and the change's bar.

- [ ] 3.1 Decide PM-9 with Mitch.
- [ ] 3.2 New version: write the addendum, deltas and tasks here against the merged code. Fold into `/5`: check that BI-043's merged plan PR carries them under C1–C6, and record the dependency here.
- [ ] 3.3 Review rounds until clean; merge PR-P.

## 4. Sync specs and archive

- PR delivery: PR-Z.

- [ ] 4.1 Reconcile `tasks.md`.
- [ ] 4.2 Run `pnpm openspec:overlap --change match-outcome-levels`.
- [ ] 4.3 Sync the delta specs.
- [ ] 4.4 Record open items in `notes.md`, archive and update the index links.
