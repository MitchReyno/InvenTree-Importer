# Implementation notes

Planned; no delivery PR has started.

## Changes to the plan

### Split from `match-with-examine` (2026-12-11)

Mitch decided on 2026-12-11 to split "Match with Examine" into four changes, so each is planned and reviewed on its own. This change holds the outcome levels part. See [`match-with-examine`'s notes](../match-with-examine/notes.md#changes-to-the-plan) for the whole split.

| Task here | Task in `match-with-examine` before the split |
| --- | --- |
| 1. Level reads on the outcome and stock without a code | 8 |
| 2. Validation and apply for levels under an existing Part | 9 |
| 3. Sync specs and archive | 11 (this change's share) |

- Old PR-B became PR-A. This part has no agent path, so it has no live VM check.
- PM-3 and PM-8 moved here with their recommendations and alternatives unchanged.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Decisions made during planning

- **Effects plan version (PM-9).** Claude, 2026-12-11, to avoid reordering BI-042; Mitch may revisit. BI-042 (`write-to-real-inventree`) owns `bench-effects-plan/4`, so this change takes the next free version and makes BI-042 PR-D, which introduces `/4`, a prerequisite of its effects PR. The decision as given named `/5`, but BI-043 (`import-parity-with-cli`, D1) already owns `bench-effects-plan/5`, build `bench-effects/5` and `inventree-effects/2`. Applying the same rule (the next free version, reordering neither change), this change takes `bench-effects-plan/6`, build `bench-effects/6`, capabilities `owned-fake-effects/6` and `inventree-effects/3`, and adds BI-043 PR-E (builds `/5`) before PR-A and BI-043 PR-H (its cutover) before the new cutover PR-B. BI-043 D5 already plans a new manufacturer or supplier Part on an existing Part, so `/6` reuses that create. The alternatives (fold the levels into `/5`, or swap versions with BI-043) are listed under PM-9 for Mitch.

## Plan review

Rounds 1 and 2 of the combined plan, in [`match-with-examine`'s notes](../match-with-examine/notes.md#plan-review), shaped this part: level reads that couldn't settle levels and new apply writes without contracts (round 1), and a capped stock page, level facts outside the covered fingerprint and frozen apply authority (round 2, findings 5, 7 and 8).

### Round 1 (2026-12-11, gpt-6.2-sol on 67a86064)

The review covered all four changes; see [`match-with-examine`'s notes](../match-with-examine/notes.md#plan-review) for the round's other findings. This change's:

- **Finding 1 (blocking): `/4` clashed with BI-042.** Fixed as the decision above: `bench-effects-plan/6` with its build, capabilities, manifests, gates, deployment check and cutover planned together (design, "Apply creates levels under an existing Part"); behaviour merges unprovisioned and preparation plans as today until PR-B's cutover; a new task 3 and PR-B; an `apply-execution` delta with two distinct added requirements, "Apply Match levels under an existing Part" and "Match levels leave earlier plans as approved", whose scenarios include a plan approved before the cutover running as approved. It modifies no requirement another change modifies.
- **Finding 2 (blocking): the absence read was narrower than the create key.** Fixed: one equivalence rule, `mpnKey` (`processing/match/keys.ts`: NFKC, upper case, no whitespace), the one search already uses to accept rows (`search.ts`), for Match, pass 3, the executor's precondition and recovery. The read that proves completeness is a full `everyRow` walk of the Part's own manufacturer Parts (`{part}`) and supplier Parts (`{part, supplier}`), filtered locally, not search's alternate spellings plus case-insensitive search, which can't prove absence. Tests: an existing row stored under an equivalent spelling read as `existing` at each of the four points. The rule is the added requirement "One rule for equal MPNs and SKUs", with that scenario.
- **Finding 3 (blocking): pass 3 reread levels for any existing Part.** Fixed: the rereads and findings apply only to outcomes that recorded levels (candidate-backed decisions). Added scenarios: a Part the operator chose (pk read only, as `chosenPartValidation` does) and a clear verdict on an earlier run's Part, both unchanged. PM-8 stays open.

**Pre-review impact check.** Line numbers are at 67a86064, before the fixes.

- Search: `grep -rn "effects-plan/4\|\`/4\`"` over the four changes and the index → this change's `proposal.md:70`, `design.md:68,93,95,106,114`, `tasks.md:31,58,61,62,66,69`. All now say `/6`; the matches left are the dependency statements on BI-042's `/4`. `match-with-examine/notes.md` round-2 history keeps `/4` as history.
- Search: `grep -rn "bench-effects-plan/5\|inventree-effects/2"` over `openspec/changes` → `import-parity-with-cli/design.md` (D1, D8 rollout) and `write-to-real-inventree/design.md:187`, which names BI-043 for `/5`. That is why `/6` is the next free version.
- Search: `grep -rn "mpnKey\|{part, mpn}\|{part, supplier, sku}"` over the four changes → only this change's `proposal.md`, `design.md` and `tasks.md`; all now use the walk and `mpnKey`. Siblings: `match-provisional-answers` reads the level facts (`ambiguous`, `unknown`) without re-reading, so the rule reaches it through the facts and needs no edit.
- Search: `grep -rn "pass 3 SHALL also read\|existing Part, pass 3"` → only this change's spec, now scoped. `chosenPartValidation` (`processing/match/validation.ts`) is the unchanged chosen-Part path the new scenario names.
- Readers of the new version: the index's BI-049 entry (summary, status, size, prerequisites), the proposal's capabilities and dependencies, the tasks' prerequisites, task map and PR map, and the design's state table, authority, verification and migration sections. Each updated.
- Ordering: PR-A now waits for BI-042 PR-D and BI-043 PR-E; BI-050 depends only on PR-A's Match-side facts, so its prerequisites don't change.

## Open items

- PM-3, PM-8 and PM-9 await Mitch before the first delivery PR ([design, Risks and open decisions](design.md#risks-and-open-decisions)).
