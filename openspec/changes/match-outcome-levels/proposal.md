# Change proposal

## Problem and intended outcome

Match (the `bench-intake-input/7` pipeline) can only decide at the Part level. A lot decided as stock of an existing Part says nothing about its manufacturer Part or supplier Part, and apply can't create a missing one under an existing Part. The operator also can't see the Part's stock without a batch code, so can't judge new stock against stock already imported.

After this change:

- **Match settles the manufacturer and supplier Part.** A lot decided as stock of a Part the question showed names its manufacturer Part and supplier Part, each existing, to be created, not applicable or unresolved (when the lot's keys don't settle one company and code). Pass 3 checks them again, and Review shows the levels each preparation validated. Clear verdicts and Parts the operator chose by key plan as today (PM-8). The candidate shows the Part's stock without a batch code, so the operator can judge new stock against already imported. Adding to an existing stock item is deferred (PM-3).
- **Creating a missing level is planned later, in this change.** Apply creating a missing manufacturer or supplier Part under the existing Part needs a new effects plan built on BI-042's and BI-043's apply code, which hasn't merged. So this change holds it as a planning task, "Plan the level effects after BI-043 merges", whose output is a design addendum, spec deltas and delivery tasks written against that merged code. Until those deliver, a level to be created shows in Review as a gap this import doesn't create, and apply runs as today.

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
  - `main` has effects plans `/1`–`/3` (`effects-plan.ts`). BI-042 (`write-to-real-inventree`) plans `/4` (its design D3, PR-D), and BI-043 (`import-parity-with-cli`) plans `/5` (its D1, PR-E, with datasheets in PR-F, provenance and the archive in PR-G and its cutover in PR-H), including a new manufacturer or supplier Part on an existing Part as an expected-state create (its D5). Neither has merged its apply code.
  - Review already shows what this deployment can't apply: "Unsupported record changes are honest" (`openspec/specs/review-records/spec.md`), and a confirmed fill on a deployment that can't apply it reads `confirmed_unavailable` (`frontend/src/components/review/records/ExistingPartFills.tsx`; BI-022's notes, "Fills promise only what this deployment applies").
  - A lot can carry several ranked MPNs, aliases, makers named only by name, name-only MPNs and supplier-less SKUs (`processing/match/keys.ts`: `examineKeys`, `aliasKey`, `operatorKeys`); only the operator's draft keys carry company pks.
  - The reader checks that a list's rows are in scope only for Part parameters, attachments and Part-filtered stock, not for manufacturer or supplier Part reads (`inventory/match-reads.ts`, `rowMatchesOperation`).
  - Search accepts a manufacturer or supplier row when its `mpnKey` equals the lot's (`processing/match/keys.ts`). InvenTree's MPN and SKU filters are exact, so search asks for several spellings and runs a case-insensitive search (`search.ts`); that finds candidates but can't prove absence.
- **Pass 3.** Pass 3 re-runs the search at preparation (`review/prepare-selection.ts`). `nextStep` keeps a question or outcome only while its covered fingerprint is unchanged (`processing/match/outcome.ts`).

## Scope and non-goals

In scope:

1. Match beyond the Part: a decision on a Part the question showed names the manufacturer Part and the supplier Part, pass 3 checks them, and Review shows them, with a level to be created shown as a gap this import doesn't create yet. Candidates show the Part's stock without a batch code.
2. Planning the level effects: a planning task plans apply creating a missing level under the existing Part, against the merged BI-042 and BI-043 code. PM-9 decides where: for a new version after `/5`, once BI-043 has archived, its design addendum, spec deltas and delivery tasks belong to this change; for a fold into `/5`, before BI-043's cutover, they go into BI-043's plan and this change records the dependency. This change archives only after the level effects merge.

Non-goals:

- Adding the lot's quantity to an existing stock item (PM-3).
- Levels for clear verdicts and for Parts the operator chose by key (PM-8).
- Any agent path. Advice, provisional answers and follow-ups are the other Match changes.
- Any apply behaviour before the planning task's output is reviewed. This plan names no effects plan version, capability or cutover for levels.

Compatibility:

- Earlier batches (pipeline `/6` and before) keep today's behaviour.
- A batch prepared before this change has no levels.
- Apply is unchanged: plans keep their versions, bytes and behaviour, and no level is created until the planned level effects ship.

## Reuse and dependency assessment

No external package fits: this is the app's own Match state and Review display. The change reuses:

- **Reads:** the reader's existing manufacturer Part, supplier Part and stock list filters, through `everyRow`, and Match's `mpnKey` as the one equivalence rule.
- **Staleness:** the covered fingerprint and `nextStep`, which already ask a question again when batch-code stock changes.
- **Review display:** BI-022's honest display of what this deployment can't apply, for a level to be created.
- **Apply effects (planning task):** the existing manufacturer and supplier Part effect bodies and BI-043's expected-state create on an existing Part, assessed against their merged code when the planning task runs.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-match`: levels, uncoded stock, their validation and display. It exists only as BI-022's delta until BI-022 archives.
- For a new version, the planning task adds the apply capabilities it modifies (such as `apply-execution`, `inventory-target-protection` and `approval-preparation`) when it writes its deltas against the then-current main specs. For a fold into `/5`, BI-043 owns those deltas and this change adds none.

## Impact and dependencies

- `contracts`: outcome levels, candidate stock without a code, refusal codes and the preparation tree's display-only `not_created` node state.
- `intake-server`: Match search and outcomes (`processing/match/*`), the reader's row-scope check (`inventory/match-reads.ts`), preparation, validation and the preparation tree (`review/*`). Apply effects (`execution/effects/*`) only through the planning task's later delivery PRs.
- `frontend`: Processing › Match, the question's level rows and uncoded stock, and the preparation tree and records with a level shown as not created yet.
- Dependencies: the Match part (PR-A) waits only on BI-022 PR-G2c. The planning task waits on BI-043's archive, which follows BI-042's, for a new version, or runs between BI-043's PR-E and its cutover for a fold into `/5` (PM-9). This change's sync waits on BI-022's archive and on the planned level effects merging. Independent of `match-with-examine`.
- Dependents: `match-provisional-answers` reads the level and uncoded stock facts in its provisional check.

## Open decisions and assumptions

PM-3 and PM-8 await Mitch before PR-A; PM-9 is decided when the planning task starts. PM-3 and PM-8 have recommendations, and the plan is written to them. They are listed in the design's [Risks and open decisions](design.md#risks-and-open-decisions).
