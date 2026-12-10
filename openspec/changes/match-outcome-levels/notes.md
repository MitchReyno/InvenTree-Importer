# Implementation notes

Planned; no delivery PR has started.

## Changes to the plan

### Split from `match-with-examine` (2026-12-11)

Mitch decided on 2026-12-11 to split "Match with Examine" into four changes, so each is planned and reviewed on its own. This change holds the outcome levels part. See [`match-with-examine`'s notes](../match-with-examine/notes.md#changes-to-the-plan) for the whole split.

| Task now | Task in `match-with-examine` before the split | Task here at the split |
| --- | --- | --- |
| 1. Level reads on the outcome and stock without a code | 8 | 1 |
| 2. Validation and display for levels | 9 (validation and apply) | 2. Validation and apply for levels under an existing Part |
| 3. Plan the level effects after BI-043 merges | None: added after round 2 | None (round 1 added a cutover task 3, removed in round 2) |
| 4. Sync specs and archive | 11 (this change's share) | 3 |

The table below, "Level effects become a planning task", records the numbering between the split and now as history.

- Old PR-B became PR-A. This part has no agent path, so it has no live VM check.
- PM-3 and PM-8 moved here with their recommendations and alternatives unchanged.

### Level effects become a planning task (2026-12-11, after plan review round 2)

Claude decided on 2026-12-11 to stop designing the apply side against BI-042's and BI-043's unmerged plans, because rounds 1 and 2 both found the same class of problem there and patching each case wasn't converging (see Round 2 below). Mitch asked to keep all four features; the level effects stay in BI-049 as a planning task, not dropped.

| Task now | Before | Change |
| --- | --- | --- |
| 1. Level reads on the outcome and stock without a code | 1 | Unchanged |
| 2. Validation and display for levels | 2. Validation and apply for levels under an existing Part | Keeps pass 3's level findings; the `/6` plan, executor, recovery and `level_conflict` are removed; a level to be created shows as not created by this import |
| 3. Plan the level effects after BI-043 merges | 3. Cutover to `/6` | The cutover task is removed; a planning task (PR-P) writes the addendum, deltas and delivery tasks against the merged code |
| 4. Sync specs and archive | 4 | Now also waits on the tasks task 3 adds; no longer waits on BI-042's or BI-043's archive directly |

- Removed: the `apply-execution` delta ("Apply Match levels under an existing Part", "Match levels leave earlier plans as approved"), the `processing-match` requirement "Lots that disagree on a shared create are blocked", and the scenario "Two lots need the same supplier Part". The design's "What the addendum must cover" keeps their substance as inputs to task 3.
- PR-A now waits only on BI-022 PR-G2c; PR-B (cutover) is gone; PR-P is the level effects plan.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Decisions made during planning

- **Effects plan version (PM-9).** Superseded on 2026-12-11 by the planning task above: PM-9 is open again, reworded, and decided when task 3 starts. The original decision, kept as history: Claude, 2026-12-11, to avoid reordering BI-042; Mitch may revisit. BI-042 (`write-to-real-inventree`) owns `bench-effects-plan/4`, so this change takes the next free version and makes BI-042 PR-D, which introduces `/4`, a prerequisite of its effects PR. The decision as given named `/5`, but BI-043 (`import-parity-with-cli`, D1) already owns `bench-effects-plan/5`, build `bench-effects/5` and `inventree-effects/2`. Applying the same rule (the next free version, reordering neither change), this change takes `bench-effects-plan/6`, build `bench-effects/6`, capabilities `owned-fake-effects/6` and `inventree-effects/3`, and adds BI-043 PR-E (builds `/5`) before PR-A and BI-043 PR-H (its cutover) before the new cutover PR-B. BI-043 D5 already plans a new manufacturer or supplier Part on an existing Part, so `/6` reuses that create. The alternatives (fold the levels into `/5`, or swap versions with BI-043) are listed under PM-9 for Mitch.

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

### Round 2 (2026-12-11, gpt-6.2-sol on 028b350c)

The review covered all four changes and found 8 blocking findings and one non-blocking one. Finding 1 is `match-with-examine`'s, 7 and the non-blocking one are `match-provisional-answers`', 8 is `match-something-else-follow-ups`'; each change's notes record its own. Findings 2–6 are this change's, all in the `/6` delivery contract:

- **Finding 2 (blocking): `/6` was built before all the `/5` behaviour it promised to carry.** PR-A required only BI-043 PR-E, but `/6` admitted every `/5` effect, and BI-043 adds datasheets in PR-F and provenance and the archive in PR-G (`import-parity-with-cli/tasks.md`, PR map). Verified.
- **Finding 3 (blocking): the inherited capability allowlists forbade `/6`.** BI-043's modified "Apply supported capability scope" enumerates only through `/5`, and its "Target effect capability gating" limits catalogue, stock detail and attachment effects to the `/5` pair (`import-parity-with-cli/specs/apply-execution/spec.md:3–11`, `specs/inventory-target-protection/spec.md:3–18`). An added requirement doesn't amend them. Verified.
- **Finding 4 (blocking): BI-049 and BI-043 disagreed on what must be absent before a level create.** BI-043 requires absence "for that company" (`import-parity-with-cli/specs/approval-preparation/spec.md:66–68`); `/6` checked company and code, and the risk entry left the choice to implementation. Verified.
- **Finding 5 (blocking): an equal key was treated as proof that a lost create succeeded.** BI-042's pending "Apply unknown outcomes block further creates" forbids adopting records from matching reads (`write-to-real-inventree/specs/apply-execution/spec.md:84–98`). Verified.
- **Finding 6 (blocking): the cutover scenario expected an older writer to run after the switch.** BI-042's cutover drains write-capable runs first, retires unattributable ones and allows only read-only verification afterwards (`write-to-real-inventree/specs/apply-execution/spec.md:24–52`). Verified.

**Decision: restructure instead of patching.** Round 1's finding 1 (the `/4` clash) and round 2's findings 2–6 are one class: an effects contract designed against BI-042's and BI-043's plans, which aren't merged and whose pending requirements each round showed in a new conflict. Following the rule for a loop that isn't converging, the apply side is no longer designed here. Task 3, "Plan the level effects after BI-043 merges", writes it against the merged code, and findings 2–6 become its constraints C1–C5 in the design ("Apply is planned after BI-043 merges"), with C6 carrying round 1's one key rule. The Match part keeps its records, the `mpnKey` rule, the completeness read, the display and pass 3's level findings scoped to recorded levels. Until the effects ship, a level to be created shows as not created by this import, following BI-022's "Unsupported record changes are honest" (`openspec/specs/review-records/spec.md`) and its `confirmed_unavailable` wording (`frontend/src/components/review/records/ExistingPartFills.tsx`; BI-022's notes, "Fills promise only what this deployment applies"). PM-9 stays open, reworded to the choice that remains: a new version after `/5`, or folding into BI-043's `/5`, which is possible only before BI-043's cutover merges.

Mitch asked to keep all four features; the level effects stay in BI-049 as a planning task, not dropped.

**Pre-review impact check.** Line numbers are at 028b350c, before the fixes.

- Search: `git grep -n -e "effects-plan/6" -e "bench-effects/6" -e "owned-fake-effects/6" -e "inventree-effects/3" -e "level_conflict" -e "PR-B"` over the four changes and the index → this change's `proposal.md:74`, `design.md:79,80,93,111,130,136,138,152`, `tasks.md:12,35,36,62,65,66,67,71,79,80,82,83`, `specs/apply-execution/spec.md:7,17,21`, `notes.md:17,30,40`; `match-with-examine/notes.md:18,78`; the index's BI-049 entry (`PLANNED_FUNCTIONALITY.md:144,149`) and other items' unrelated PR-B lines. Every live match is gone: the delta file is deleted, and the proposal, design, tasks and index entry are rewritten. A second run finds only history in the notes.
- Search: `git grep -n -i -e "apply creates" -e "apply SHALL" -e "and apply"` over the four changes and the index → this change's spec (`processing-match/spec.md:7,69,75,79,85`), `proposal.md:5,9,30,39,54,68`, `design.md:11,39,75`, `tasks.md:26,34,59,62,73`, README, the index's BI-049 summary, and `match-with-examine/proposal.md:13`. Each that promised apply would create a level now says Review shows it as not created and task 3 plans the effects; `proposal.md:31` (today's apply behaviour) and BI-050's "applying its modes" are unrelated and unchanged.
- Readers of the removed apply side: BI-050 reads only the level and uncoded stock facts (its design's (b) conditions and its spec "Provisional add stock needs clear stock and levels"), never the effects. Its sync waited on BI-049's archive, which now waits on the effects, so that wait is removed; its spec describes the facts in its own words and modifies no requirement BI-049 modifies. BI-051 depends on BI-050 and BI-048 only; unchanged.
- Readers of `MatchOutcome.levels`: pass 3, the preparation tree and Part record, Processing › Match. The state table's "Read by" now names the planned effects as a future reader only.
- Ordering: PR-A no longer waits on BI-042 PR-D or BI-043 PR-E, so it can merge before them; preparation and apply are unchanged by it, so nothing BI-042 or BI-043 builds sees a new plan field.

### Round 3 (2026-12-11, gpt-6.2-sol on 4cf729fd)

The review covered all four changes and found 8 blocking findings and two non-blocking ones; see [`match-with-examine`'s notes](../match-with-examine/notes.md#plan-review) for the others. Findings 2–6 are this change's:

- **Finding 2 (blocking): no rule for which company and code a level settles.** Verified: a lot can carry several ranked MPNs, aliases, makers named only by name, a name-only MPN and supplier-less SKUs or house numbers (`processing/match/keys.ts:154–168,180–204,221–236`; `operatorKeys` alone carries company pks). Fixed: "Which company and code a level settles" gives a precedence (the operator's pk-carrying keys, then a key a row of the candidate Part confirms), pins the resolved company pk and normalised code with the fact, and adds a sixth fact, `unresolved` (no confirmed company, or competing pairs): shown as not settled, no pass 3 read or finding, and refused by BI-050's eligibility. A new requirement, "Each level settles one company and one code", with name-only and competing-codes scenarios; `match-rules` tests for each case; the limit that a maker known only by name stays unresolved goes to task 3.
- **Finding 3 (blocking): a complete list didn't prove its rows were in scope.** Verified: `everyRow` proves completeness (`search.ts:113–124`), and `rowMatchesOperation` enforces scope only for Part parameters, attachments and Part-filtered stock (`inventory/match-reads.ts:354–366`). Fixed: `rowMatchesOperation` also refuses a `list_manufacturer_parts {part}` row of another Part and a `list_supplier_parts {part, supplier}` row of another Part or supplier, making the read `unknown`; pass 3 and C6 use the same check. "One rule for equal MPNs and SKUs" gains the rule and a wrong-scope scenario; fast and PG tests added.
- **Finding 4 (blocking): the preparation tree's levels weren't pinned.** Verified: `tree` builds from the retained plan and preview (`review/repository.ts:153–196`), and `PreparationNode`'s state set is closed (`contracts/src/preparation-tree.ts`). Fixed: the tree projects levels from the `processing_match_outcome` row at the `outcome_revision` the preparation's `manual_match_validation` row pinned, and the level findings from its retained findings (immutable, migrations `0052`, `0057`), never from live Match. A display-only `not_created` node state shows a `create` or `unresolved` level; `accountsForPlan` doesn't count it and the frontend's groups and counts (`frontend/src/changes/model.ts`) exclude it. A state-table row records the pin. A new requirement, "A preparation shows the levels it validated", and a PG test of an old preparation after Match changes.
- **Finding 5 (blocking): C4 narrowed BI-042's unknown-create hold.** Verified against `write-to-real-inventree/specs/apply-execution/spec.md:84–98`: an unknown create blocks sibling operations, earlier recovery selections, later rounds for the same source and further creates. Fixed: C4 requires the full scope and forbids narrowing it, with a regression of a lost supplier Part response refusing its own stock step and an independent sibling or later round.
- **Finding 6 (blocking): PM-9's fold option gave the effect deltas two owners.** Verified: the fold put them in BI-043's plan while task 3 and PR-P still wrote deltas here. Fixed: ownership is conditional on PM-9 in the design, task 3, the task and PR maps, the proposal and the index. New version: BI-049 owns the deltas after BI-043 archives. Fold: BI-043 owns the deltas, delivery and cutover gates through its own plan PR, and BI-049's PR-P only records the dependency; PR-P's gate runs the overlap check on both changes.
- **Non-blocking: stale task numbers in the split table.** Fixed: the table maps current tasks to the pre-split and split-time numbers; the restructure table stays as history.
- **Non-blocking: the delivery gates named file classes, not files.** Fixed: each delivery PR's gate names the fast and PG test files (existing and planned), the one-file PG command and the expanded frontend commands (`pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`). The command `pnpm --filter @invimport/intake-server exec tsx --test --test-global-setup=tests/support/global-setup.ts <file>` follows the `test:pg` script's flags and is planned, not yet run.

**Pre-review impact check.** Line numbers are at 4cf729fd, before the fixes.

- Search: `git grep -n -e "five facts" -e "\`n/a\`" -e "or ambiguous"` over the four changes → this change's `design.md:35,41,55,72,110`, `spec.md:63`, `tasks.md:44,46`. Each now has six facts and the pinned pair. Search: `git grep -n -e ambiguous -e "not applicable"` → also `match-provisional-answers/design.md:37` and its `spec.md:75`, the only readers outside this change; both now refuse `unresolved` (see BI-050's notes).
- Search in `intake-server/src`: `grep -rn "rowMatchesOperation\|kind: 'list_manufacturer_parts'\|kind: 'list_supplier_parts'"` → `inventory/match-reads.ts:354,433`, `processing/match/search.ts:179,193,260,452,462`. The check applies where the operation carries `part` (and `supplier` for supplier Parts): the new level walks and `partGaps`' one-row reads at `search.ts:452,462`, which now fail closed on an out-of-scope row. The key reads at `179,193,260` carry no `part` and are unchanged.
- Search: `grep -rln "accountsForPlan\|'not_ticked'\|state === 'new'"` over `intake-server/src` and `frontend/src` → `review/preparation-tree.ts`, `review/repository.ts`, `frontend/src/changes/model.ts`, `components/changes/PreparationTreeView.tsx`, its test and `fixtures/ChangesProof.tsx`. `model.ts:26,49,61` (labels, groups, counts) must handle `not_created` as they handle `not_ticked`, now in the design and task 2; `accountsForPlan` needs no change since it checks only that writes are shown.
- Search: `git grep -n -e "preparation tree" -e "preparation-tree"` → `design.md:64,72,129,130`, `proposal.md:81`, `spec.md:69,79`, `tasks.md:63,66`, and history in notes. Each now names the pinned projection or the `not_created` node.
- Search: `git grep -n -e "PM-9" -e fold -e C4` → `design.md:94,98,150,152`, `proposal.md:87`, `tasks.md:8,11,26,35,79,87`, index `:147`. All ownership statements are now conditional; `proposal.md:87` and the index status line still hold.
- Set and clear: the preparation pin reuses immutable `manual_match_validation` rows, set by pass 3 and never cleared; the outcome's pinned pair is set by `recordOutcome` and replaced only by a newer outcome; `processing_match_outcome` rows are immutable (migration `0050`), so the pinned revision stays readable.

## Open items

- PM-3 and PM-8 await Mitch before PR-A; PM-9 is decided when task 3 starts ([design, Risks and open decisions](design.md#risks-and-open-decisions)).
- Task 3 owns the level effects and constraints C1–C6, in whichever change PM-9 makes their owner. Until they ship, apply creates no missing level and links no stock to a supplier Part; Review says so on each affected lot.
- Task 3 also owns the limit that a maker or supplier known only by name, with no row of the candidate Part to confirm it, leaves its level `unresolved` (design, Deferred limits).
