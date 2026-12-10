# Change proposal

## Problem and intended outcome

Match (the `bench-intake-input/7` pipeline) can only decide at the Part level. A lot decided as stock of an existing Part says nothing about its manufacturer Part or supplier Part, and apply can't create a missing one under an existing Part. The operator also can't see the Part's stock without a batch code, so can't judge new stock against stock already imported.

After this change:

- **Match settles the manufacturer and supplier Part.** A lot decided as stock of a Part the question showed names its manufacturer Part and supplier Part, each existing, to be created or not applicable. Apply creates a missing one under that Part. Clear verdicts and Parts the operator chose by key plan as today (PM-8). The candidate shows the Part's stock without a batch code, so the operator can judge new stock against already imported. Adding to an existing stock item is deferred (PM-3).

This change is one of four that together build "Match with Examine", split on 2026-12-11 (see [`match-with-examine`'s notes](../match-with-examine/notes.md#changes-to-the-plan)). It is independent of [`match-with-examine`](../match-with-examine/) (Advice). [`match-provisional-answers`](../match-provisional-answers/) reads its level and uncoded stock facts.

## Change identity and linked items

- Change: `match-outcome-levels`. Branches `feat/match-outcome-levels-<suffix>`; subjects `type(match-outcome-levels): …`.
- Index: [BI-049 — Match outcome levels](../../../docs/PLANNED_FUNCTIONALITY.md#bi-049--match-outcome-levels).
- Origin: BI-022 (`agent-stage-inputs-outputs`) receiver decision D8 (2026-12-10), which made Match with Examine one design (M2, extended) after BI-022 PR-G2c. This part was planned in `match-with-examine` until the 2026-12-11 split.
- Design: the levels half of the canvas board "M2 · Examine advises on the question, and Match settles every level", in the look Mitch approved on 2026-12-10. This plan departs from the board where the design's decisions say so: no stock question.

## Current behavior and evidence

Paths are under `intake-server/src` unless noted.

- **Levels beyond the Part.**
  - Search reads manufacturer Parts, supplier Parts (SKU) and stock (NSN tags and batch codes), but only to find or rule out a Part candidate (`processing/match/search.ts`).
  - `partGaps` only checks whether any manufacturer row, or any row for the supplier, exists. It returns no keys. `batchStock` reads nothing without a batch code. Stock reads used as proof of absence must be proved complete (`everyRow`).
  - `matched_by` records positive matches only, and the candidate list is capped (`contracts/src/match.ts`, `search.ts`).
  - A Part the operator chose by key is read by pk with no list reads, and a clear outcome records no Part (`search.ts`, `settle.ts`).
  - A missing manufacturer Part or supplier Part on an existing Part is only shown as missing, and it is excluded from fill what's missing.
  - Apply creates manufacturer and supplier Parts only with a new Part, keyed by the Part's subject (`execution/effects/effects-body.ts`). The stock body has no supplier Part link. The executor allows only creates its typed plan bindings name, and recovery resolves a supplier's manufacturer by the Part subject's key (`effects-plan.ts`, `effects-sent-body.ts`). The transport has a stock-create route and no stock-add operation (`inventory/transport.ts`).
  - `main` has effects plans `/1`–`/3` (`effects-plan.ts`). BI-042 (`write-to-real-inventree`) plans `/4` (its design D3, PR-D), and BI-043 (`import-parity-with-cli`) plans `/5` (its D1, PR-E), including a new manufacturer or supplier Part on an existing Part as an expected-state create (its D5).
  - Search accepts a manufacturer or supplier row when its `mpnKey` equals the lot's (`processing/match/keys.ts`). InvenTree's MPN and SKU filters are exact, so search asks for several spellings and runs a case-insensitive search (`search.ts`); that finds candidates but can't prove absence.
- **Pass 3.** Pass 3 re-runs the search at preparation (`review/prepare-selection.ts`). `nextStep` keeps a question or outcome only while its covered fingerprint is unchanged (`processing/match/outcome.ts`).

## Scope and non-goals

In scope:

1. Match beyond the Part: a decision on a Part the question showed names the manufacturer Part and the supplier Part, and apply creates a missing one under that Part. Candidates show the Part's stock without a batch code.

Non-goals:

- Adding the lot's quantity to an existing stock item (PM-3).
- Levels for clear verdicts and for Parts the operator chose by key (PM-8).
- Any agent path. Advice, provisional answers and follow-ups are the other Match changes.

Compatibility:

- Earlier batches (`/6` and before) keep today's behaviour.
- A batch prepared before this change has no levels.

## Reuse and dependency assessment

No external package fits: this is the app's own Match state and apply plan. The change reuses:

- **Reads:** the reader's existing manufacturer Part, supplier Part and stock list filters, through `everyRow`, and Match's `mpnKey` as the one equivalence rule.
- **Staleness:** the covered fingerprint and `nextStep`, which already ask a question again when batch-code stock changes.
- **Apply effects:** the existing manufacturer and supplier Part effect bodies, create-intent recovery and BI-043's `/5` expected-state create on an existing Part, extended with level bindings in the next free effects plan version, `/6`.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-match`: levels, uncoded stock, their validation and apply. It exists only as BI-022's delta until BI-022 archives.
- `apply-execution`: the `/6` level effects, and earlier approved plans keeping their behaviour.

## Impact and dependencies

- `contracts`: outcome levels, candidate stock without a code and refusal codes.
- `intake-server`: Match search and outcomes (`processing/match/*`), preparation and validation (`review/*`), apply effects (`execution/effects/*`: `bench-effects-plan/6`, build `bench-effects/6`, capabilities `owned-fake-effects/6` and `inventree-effects/3` with their manifests and gates), the deployment capability check and cutover build list, and the fake InvenTree.
- `frontend`: Processing › Match, the question's level rows and uncoded stock, and the preparation tree.
- Dependencies: BI-022 through PR-G2c; BI-042 PR-D (builds `/4`) and BI-043 PR-E (builds `/5`) before PR-A; BI-043 PR-H (its cutover to `/5`) before this change's cutover; BI-022's, BI-042's and BI-043's archives before this change's sync. Independent of `match-with-examine`.
- Dependents: `match-provisional-answers` reads the level and uncoded stock facts in its provisional check.

## Open decisions and assumptions

PM-3, PM-8 and PM-9 await Mitch. Each has a recommendation, and the plan is written to it. They are listed in the design's [Risks and open decisions](design.md#risks-and-open-decisions).
