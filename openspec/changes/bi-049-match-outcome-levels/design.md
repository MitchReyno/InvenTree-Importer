# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. Paths are under `intake-server/src` unless noted. In short:

- **Outcomes and staleness.** Match owns its outcomes in `processing_match_outcome`, revisioned by `outcome_revision`. `nextStep` keeps a question or outcome only while its covered fingerprint is unchanged (`processing/match/outcome.ts`).
- **Approval.** Pass 3 runs at preparation. `pinnedValidationRefusal` checks the pins both when a preparation is published and at approval. Preparations are immutable.
- **Apply.** The executor runs only the creates its typed plan bindings name, and recovers lost create responses by create-intent attribution (`execution/effects/*`). Plans `/1`–`/4` are in `main`: BI-042 (`bi-042-write-to-real-inventree`, D3) merged `bench-effects-plan/4` in its PR-D, and its remaining PRs are in delivery. `bench-effects-plan/5` belongs to BI-043 (`bi-043-import-parity-with-cli`, D1; PR-E to PR-G build it, and PR-H provisions it fresh, with no cutover), whose D5 already plans a new manufacturer or supplier Part on an existing Part as an expected-state create. BI-043 has not merged its apply code.
- **Honest display.** Review shows what this deployment can't apply rather than dropping it: "Unsupported record changes are honest" (`openspec/specs/review-records/spec.md`), and `confirmed_unavailable` for a confirmed fill on a deployment that can't apply it (`frontend/src/components/review/records/ExistingPartFills.tsx`; BI-022's notes, "Fills promise only what this deployment applies").

Complexity is high for the Match part, which spans search, outcomes, preparation and Review. The apply part is planned later (see "Apply is planned after BI-043 merges").

## Goals and constraints

- **Inputs, never outputs.** The app keeps running every search. The proposal's scope item 1 maps to the requirements in `specs/processing-match`.
- **Absence is proved, never assumed.** A level or uncoded stock fact read from a page not proved complete is `unknown`, never absent.
- **No apply design against unmerged plans.** This plan adds no effects plan version, capability, gate or cutover. Apply is unchanged until the planning task's output is reviewed and delivered.
- **Honest about what apply won't do.** A level to be created shows in Review as a gap this import doesn't create, and never as if apply will create it.
- **One key rule.** An MPN or SKU means the same thing in Match and pass 3, and the planned level effects use the same rule.

## Decisions and alternatives

### Levels and uncoded stock are read completely

Levels apply only to a **candidate-backed decision**: add stock, or add stock and fill what's missing, on a Part candidate the question showed. A clear outcome, an operator-chosen Part (BI-022's "Choosing an existing Part for an operator lot") and New Part record no levels and plan as today (PM-8).

**One equivalence rule.** Two MPNs, or two SKUs, are the same exactly when their `mpnKey` is equal: Unicode NFKC normalisation, upper case, whitespace removed (`processing/match/keys.ts`, `mpnKey`). It is the rule Match's search already uses to accept a manufacturer or supplier row (`processing/match/search.ts`, `searchKey`). Match and pass 3 call this one function, and the planned level effects must call it too (constraint C6 below). If the executor can't import it from `processing/match`, it moves to a module both import; it is never copied.

**Which company and code a level settles.** A lot can carry several MPN and SKU keys: Examine's ranked candidates each give an MPN, Research amendments and match notes add aliases, a key may name its maker or supplier only by name, a name-only MPN has no maker at all, and a house or distributor number has no supplier (`processing/match/keys.ts`: `candidateKeys`, `aliasKey`, `examineKeys`, `amendmentKeys`, `operatorKeys`, `strongKey`). A level needs exactly one company pk and one code, so each level resolves them from the lot's keys by this precedence, first tier that gives a pair wins:

1. **The operator's confirmed identifiers.** For the manufacturer, the MPN key carrying `manufacturer_pk`; for the supplier, the SKU key carrying `supplier_pk`. `operatorKeys` builds these from the lot's draft Part, with the companies the operator chose by pk, and any other key carrying a company pk ranks with them.
2. **A key confirmed by the candidate's own row.** For the manufacturer, an MPN key whose row on the candidate Part matched it as `mpn_and_manufacturer` in the deciding search (`searchKey`: equal `mpnKey` and `companiesAgree` on the row's maker); the pair is that row's `manufacturer` pk and the key's `mpnKey`. For the supplier, a SKU key naming a supplier whose row on the candidate Part matched it with an agreeing supplier; the pair is that row's `supplier` pk and the key's `mpnKey`.

A key that names no company (a name-only MPN, an alias with no maker, a SKU with no supplier, a house or distributor number), and a key whose company is only a name that no row of the candidate Part confirms, resolves nothing. `type` keys, `mpn_only` and `name` reasons resolve nothing. When one tier gives two or more distinct pairs (two ranked MPNs that both match rows of the candidate, or two operator keys), the keys compete and the level is `unresolved`, never a guess. A lower tier never competes with a higher one.

**`create` needs a company confirmed by its pk** (plan review round 4, finding 2). Tier 2 can confirm only a row that exists, and Examine's SKU aliases carry no supplier (`aliasKey`, `processing/match/keys.ts`), so a photographed lot whose supplier is only named, with no row on the candidate, resolves its supplier level `unresolved`, not `create`; the spec says so in "Each level settles one company and one code". A row stored under a spelling the deciding search missed gives tier 2 nothing to confirm, so it too leaves the level `unresolved`, never `create`. Task 1 decides, and tests through real key construction (`aliasKey`, `examineKeys`, `operatorKeys`), whether to add an authoritative company-resolution read before deciding absence; if it adds one, its PR updates that scenario and records the decision in `notes.md`.

The resolved company pk and normalised code (`mpnKey`) are pinned with the fact, with the code as given for display. The fact never changes its pair silently: the keys are covered by the identity revision and keys digest, so a key change asks the question again, and pass 3 reads with the pinned pair, not a new resolution.

**A read that is complete for that rule.** InvenTree's `mpn` and `sku` filters are exact. Search makes up for that by asking for each spelling and then running InvenTree's case-insensitive search (`search.ts`, `mpnSpellings`), which is enough to find candidates but can't prove that no row with an equal key exists: a row stored as `rc0603fr-07 10kl` matches none of the spellings asked for. So a level read doesn't filter by MPN or SKU at all. It reads every row of the Part, through `everyRow`, and keeps the rows whose key is equal:

- **Manufacturer Part:** `list_manufacturer_parts {part}`, keeping rows of the resolved manufacturer pk whose `mpnKey(MPN)` equals the resolved code.
- **Supplier Part:** `list_supplier_parts {part, supplier}`, with the resolved supplier pk, keeping rows whose `mpnKey(SKU)` equals the resolved code.

**Every row must be in scope.** `everyRow` proves a response complete, but it doesn't check that the reader applied the `part` and `supplier` filters: `rowMatchesOperation` (`inventory/match-reads.ts`) enforces the scope only for Part parameters, Part attachments and Part-filtered stock. A response that is complete but holds another Part's row, or another supplier's, would turn into a false `existing` or `create`. So `rowMatchesOperation` also refuses, as a malformed read, a `list_manufacturer_parts {part}` row whose `part` isn't the requested Part, and a `list_supplier_parts {part, supplier}` row whose `part` or `supplier` isn't the requested one. The read is then unavailable and the fact `unknown`. The check applies whenever an operation carries those filters, so `partGaps`' existing one-row reads with `{part}` and `{part, supplier}` (`search.ts`) also fail closed on an out-of-scope row; search's key reads, which filter by MPN, SKU or supplier but not Part, are unchanged. The same check guards pass 3's rereads, and constraint C6 carries it to the planned level effects.

A Part has few manufacturer and supplier rows, so the walk is short. A walk that `everyRow` can't prove complete is `unknown`, never absent. Each level gives one of six facts:

| Fact           | When                                                                                                                                               | Effect                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `existing(pk)` | One in-scope row with an equal key for the resolved pair                                                                                           | The lot uses it.                                                                                                                                       |
| `create`       | A resolved company pk and code, and no row with an equal key in a walk proved complete and in scope (a company named only by name is `unresolved`) | Review shows it as to be created and not created by this import yet; the planned level effects create it.                                              |
| `n/a`          | The lot has no MPN key at all (or no SKU key at all)                                                                                               | Nothing to create.                                                                                                                                     |
| `unresolved`   | The lot has MPN (or SKU) keys, but none resolves a company and code, or they compete                                                               | No level read. Shown as not settled, naming why (no company, or competing codes). Pass 3 ignores the level. Provisional answers refuse it.             |
| `ambiguous`    | More than one row with an equal key                                                                                                                | Blocks provisional answers (once `bi-050-match-provisional-answers` adds them), and pass 3 always blocks the lot until Match decides it again (below). |
| `unknown`      | The read failed, could not be proved complete, or returned a row out of scope                                                                      | The search is unavailable, as for any failed read. Unknown is never read as absent.                                                                    |

`existing`, `create` and `ambiguous` carry the resolved company pk and normalised code; `unresolved` carries its reason.

**Uncoded stock.** A separate `list_stock {part}` read, through `everyRow`, gives the candidate's uncoded stock fact:

- `none`: the complete list has no item without a batch code;
- `some`: the complete list has such items; the fact keeps a digest of every uncoded item's pk and quantity, and the candidate shows the first `MAX_MATCH_CANDIDATE_STOCK` as `stock_without_code`, with the count;
- `unknown`: the list could not be proved complete within one page. The question says the Part has more stock than Match can list. The search stays available.

The display sample is never used as proof. Only `none` makes a provisional add stock eligible; `bi-050-match-provisional-answers` reads the fact for that check.

**Fingerprints.** The level facts and the uncoded stock fact (kind and digest) join the candidate's covered fingerprint (`coveredOf` and `questionCoveredOf`). So `nextStep` keeps a question or a decided outcome only while they are unchanged: a changed level or uncoded stock asks the question again, as changed batch-code stock does today.

**Outcome.** A candidate-backed decision's `MatchOutcome.levels` records the target's manufacturer and supplier facts as `existing`, `create`, `n/a`, `unresolved` or `ambiguous`, each with its pinned company pk and normalised code, or its reason. `unknown` never reaches an outcome. If strict outcome decoding under `bench-intake-match-outcome/1` refuses an optional field, the outcome bumps to `/2`.

**Pass 3** re-reads both levels and the uncoded stock fact, with the same reads, row-scope check and rule, only for an outcome that records levels: a candidate-backed decision, whose `MatchOutcome.levels` holds the facts to compare. It reads each level with the outcome's pinned company pk and code. A level recorded `n/a` or `unresolved` gets no read and no finding. It blocks with:

- `level_changed`: an existing pk is gone, or a `create` level now exists, which would make a duplicate;
- `level_unknown`: a read failed, was not provably complete or returned a row out of scope;
- `level_ambiguous`: more than one row;
- for a level recorded `ambiguous`, any reread blocks (plan review round 4, finding 3): `level_ambiguous` while several rows still match, `level_changed` when one or none does, since the outcome approved no row pk. Every transition from a recorded `ambiguous` needs a fresh Match decision (Check again or Change);
- `uncoded_stock_changed`: the fact's kind or digest differs from the outcome's. An `unknown` fact at both times is not a finding, since no decision relied on it.

**The preparation tree shows the preparation's levels, not live ones.** The tree is built from the retained plan and preview (`review/manual.service.ts`, `tree`), and a preparation is immutable, so its level rows must be too. They are projected from what the preparation pinned when pass 3 ran: the lot's `manual_match_validation` row for that preparation command records the `outcome_revision` pass 3 validated (immutable, migrations `0052`, `0057`). The tree reads the levels from the `processing_match_outcome` row at that pinned revision. It never reads the live `processing_match` row, so Check again or Change after preparation can't make an old preparation describe a different decision.

**Blocking level findings show on the blocked preparation** (plan review round 4, finding 4). Every level finding blocks, and a blocked command creates no preparation (`review/prepare-selection.service.ts`, `blockedPreparation`), so there is no tree to show it in. Level findings show through the blocked-preparation issues path, keyed to that preparation command; the immutable tree is only for successfully prepared levels. Task 2 tests both outcomes.

A `create` level, and an `unresolved` one, shows as a display-only node: a new node state, `not_created`, in the closed `PreparationNode` state set (`contracts/src/preparation-tree.ts`), of kind `manufacturer_part` or `supplier_part`, keyed `level:<lot_id>:manufacturer` or `level:<lot_id>:supplier` under the lot's Part. It is not a planned write: no `effectNodeKey` maps to it, `accountsForPlan` is unchanged and never requires or counts it, and the frontend's groupings and counts of records to create or update (`frontend/src/changes/model.ts`) exclude it as they exclude `not_ticked`, with its own label in `STATE_LABELS`. An `existing` level shows as an `exists` node; an `n/a` level shows nothing.

Outcomes without levels keep today's pass 3 and get no level reads or level findings:

- an operator-chosen Part, whose pass 3 reads the Part by pk only, with no list reads (`processing/match/validation.ts`, `chosenPartValidation`);
- a clear verdict, including one resolved to the Part an earlier run created for the lot's draft, which never recorded levels;
- New Part.

**Display until apply creates levels.** Preparation plans the lot exactly as today: the stock item is created under the existing Part with no supplier Part link, and nothing is created for a level. Preparation doesn't block the lot for a level to be created or unresolved, so the change regresses no lot that applies today. The preparation tree (as a `not_created` node) and the Part record show a `create` level as a gap this import doesn't create yet, following BI-022's "Unsupported record changes are honest" and its `confirmed_unavailable` wording, with the nearest supported choice: add it in InvenTree, or approve without it. An `unresolved` level shows the same way, saying Match couldn't tell which manufacturer or supplier Part the lot means. An `existing` or `n/a` level shows as it is.

- **Rejected: a separate `stock` question kind.** Without adding to existing stock (PM-3), its options reduce to new stock and already imported, which the candidates question already offers. One answer then settles the Part and stock and keeps its Part pin.
- **Rejected: a level-choice step after the Part.** It doubles the questions for the common case where the codes decide.
- **Rejected: treating a capped stock page as complete.** A first page can hold only coded items while later pages hold uncoded stock.

### Apply is planned after BI-043 merges

Two plan reviews found the same class of problem in this section: an effects contract designed against BI-042's and BI-043's plans, which are still being built, conflicted with their pending requirements in a new way each round. So the apply side is not designed here. Task 3, "Plan the level effects after BI-043 merges", designs it against the merged BI-042 and BI-043 code. PM-9 (below) puts the level effects in a new effects plan version after `/5`, so once BI-043 has archived, task 3 writes a design addendum in this change, spec deltas against the main specs BI-043 leaves and new delivery tasks with their PR map. It is reviewed as a plan PR before any of it is built.

**What the addendum must cover.** These carry over from the earlier plan as inputs, not decisions:

- typed level bindings in an immutable plan: a manufacturer Part create keyed `(part pk, manufacturer pk, mpnKey(MPN))`, a supplier Part create keyed `(part pk, supplier pk, mpnKey(SKU))`, and references from a stock step to its supplier Part and from a supplier create to its manufacturer Part, each either an existing pk or a create in the same plan;
- two lots needing the same create sharing one effect, and two lots that need the same supplier Part linked to different manufacturer Parts blocked as a conflict, with nothing created;
- preconditions that read the Part's rows completely, dispatch that waits for a referenced create, bodies built from resolved references, receipts and recovery;
- how the Review gap from "Display until apply creates levels" turns into a planned create on a deployment that can apply it.

**Constraints the addendum must meet.** Round 2 of this change's plan review (see `notes.md`) found each of these in the earlier design. The addendum states how it meets each one, and the plan PR's review checks them:

- **C1 — Carry every effect of the version it builds on.** A new version that admits every `/5` effect can't be built or provisioned before BI-043's datasheet effects (its PR-F) and provenance and archive effects (its PR-G) exist. The addendum either waits for both or assigns and tests parity with `/5` for each of them before provisioning, and `.openspec.yaml` records the same dependency.
- **C2 — Amend the inherited capability gates, in order.** After BI-043 syncs, "Apply supported capability scope" enumerates capabilities only through `/5`, and "Target effect capability gating" limits catalogue, stock detail and attachment effects to the `/5` capability pair (BI-043's `apply-execution` and `inventory-target-protection` deltas). An added requirement can't override them. The addendum plans modified blocks of both, copied from the then-current main specs, with tests for each new manifest, the profile kinds that may hold it, and older manifests unchanged.
- **C3 — One absence rule with BI-043.** BI-043's "Existing-Part changes expect the value Review showed" requires the absence of a manufacturer or supplier Part "for that company", while a level is keyed by company and `mpnKey`. The normative text either keeps `/5`'s company-level absence and defines a separate Match-bound expectation for the new version, or keeps the company-level rule for levels too. It never leaves the choice to implementation. Tests cover both versions with the same company and a different code.
- **C4 — An equal key is not proof of a lost create, and an unknown create holds everything BI-042 holds.** A row with an equal key proves the row exists, not that this run created it: another writer may have added it after the precondition read. A designated-server level create whose response was lost stays unknown, unless the spec then in force permits run-specific attribution for that kind. While it is unknown it holds the full scope of BI-042's "Apply unknown outcomes block further creates" (`bi-042-write-to-real-inventree/specs/apply-execution/spec.md`), not only its dependants: its sibling operations, earlier recovery selections, later rounds for the same source and any further create attempt. The addendum may not narrow that scope for level creates. Tests include a lost response followed by a matching row created by another writer, and a lost supplier Part response that refuses both its own stock step and an independent sibling create or a later round for the same source, with no request sent.
- **C5 — No cutover, as BI-042 decides.** BI-042's D8 (Mitch, 2026-12-21) builds no cutover and no compatibility path: a new effects version is provisioned only in a new namespace or a new designation, and a target on an earlier version is wiped first. The level effects' version does the same: no scenario expects an earlier writer or an earlier run to continue under it, and a `pnpm dev` mock namespace on an earlier build fails setup's normal validation, with no dedicated refusal (BI-042, Mitch, 2026-12-22). Tests cover that validation.
- **C6 — One key rule.** The precondition and any attribution use `mpnKey`, the outcome's pinned company pk and code, and complete `everyRow` walks whose every row is checked to be the requested Part's (and supplier's), as Match and pass 3 do. Tests include a complete response holding another Part's or another supplier's row, read as unknown.

**A new version after `/5` (PM-9, decided).** The level effects get a new effects plan version after BI-043's `/5`. BI-049 owns the effect deltas, written in its PR-P against the main specs BI-043's archive leaves, and its own delivery tasks. It builds no cutover: the new version is provisioned only in a new namespace or a new designation (C5). Task 3 waits for BI-043's archive.

- **Rejected: folding the level effects into BI-043's `/5`.** It would reorder BI-043, which is in delivery, and make its `/5` provisioning wait on the level effects (PM-9).
- **Rejected: designing the `/6` contract now.** Rounds 1 and 2 each found it disagreeing with a pending BI-042 or BI-043 requirement in a new way. Patching each case wasn't converging, because the requirements it builds on can still change before they merge.
- **Rejected: dropping the level effects.** Mitch asked to keep all four Match features, so the effects stay in this change as planned work.

**Rejected here: adding the lot's quantity to an existing stock item (PM-3).** The transport has no stock-add operation, and an add is non-idempotent and creates no attributable record, so a retry after an unknown write could add the quantity twice. It needs a tracking-entry marker that recovery can search, which is a change of its own.

## State, authority and failure behavior

| Field                                                                                                                                | Meaning                                                                                                                               | Set by                                                      | Cleared by                                        | Read by                                                                                                                                       | Invariant                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Candidate level facts and uncoded stock fact                                                                                         | The Part's manufacturer and supplier Part facts, and `none`/`some(digest)`/`unknown` uncoded stock with a display sample              | Search                                                      | A newer search                                    | Question, `nextStep` (covered fingerprint); from `bi-050-match-provisional-answers`, the provisional check                                    | Never derived from a page not proved complete                                                                                                                                                                                                              |
| `MatchOutcome.levels`                                                                                                                | The target's manufacturer and supplier Part facts, each with its resolved company pk and normalised code (or its `unresolved` reason) | `recordOutcome` for a candidate-backed decision             | A newer outcome; the row at each revision is kept | Preparation tree (at the preparation's pinned revision) and Part record, pass 3, Processing › Match; the planned level effects once delivered | `existing` with a pk read in the deciding search, `create`, `n/a`, `unresolved` or `ambiguous`; never `unknown`; the pair resolved by the design's precedence, never chosen between competing keys; absent on other outcomes                               |
| Preparation's level pin (existing `manual_match_validation.outcome_revision` and `findings_bytes`, with `manual_match_finding_page`) | The outcome revision pass 3 validated for this lot in this preparation, and its findings, level findings included                     | Pass 3, when the preparation command runs (unchanged write) | Never: immutable (migrations `0052`, `0057`)      | The tree's level rows, for a successful preparation; the blocked preparation's issues, for level findings                                     | The tree reads a preparation's levels only through this pin, never from live Match; a `create` or `unresolved` level shows as a `not_created` node that is never a planned write; a level finding blocks, so it shows only on the blocked command's issues |

**Authority.** This plan adds no inventory write authority: Match reads InvenTree as it does today, and apply runs as today. The planned level effects add their own state rows and authority in the addendum.

**Failure.**

- An `unknown` level makes the search unavailable; an `unknown` uncoded stock fact keeps it available but never proves absence. A complete response with a row out of scope is `unknown`.
- An `unresolved` level never becomes `create` or `existing` by a guess.
- A level to be created is never shown as if apply will create it.

## Verification strategy

- **Fast tests:**
  - `processing/match` unit tests for the level facts and the uncoded stock fact;
  - `processing/match` unit tests for the equivalence rule: lower case, inner spaces and NFKC variants equal, other characters not;
  - `processing/match` unit tests for key resolution: the operator's pk-carrying keys win over row-confirmed ones; a name-only MPN, an MPN whose maker name no candidate row confirms, a SKU with no supplier and a house number each give `unresolved` (no company); two ranked MPNs that both match agreeing rows of the candidate give `unresolved` (competing); a lower-tier key never competes with a higher one;
  - `inventory-match-reads` for the row-scope check: a complete `list_manufacturer_parts {part}` response with another Part's row, and a complete `list_supplier_parts {part, supplier}` response with another Part's or another supplier's row, each refused as malformed;
  - `preparation-tree` for the `not_created` node: not counted by `accountsForPlan`, not in any count of records to create; and a frontend `changes/model` test that it is in no group or count of new or updated records;
  - contract tests for outcome levels and the `not_created` node state.
- **PG tests:**
  - uncoded stock after the first page making the fact `unknown`, and a changed level asking the question again;
  - an existing manufacturer Part and an existing supplier Part stored under an equivalent spelling (lower case, with a space) read as `existing`, not `create`, by Match and by pass 3;
  - a complete but wrong-scope response (another Part's supplier row) making the search unavailable at Match and `level_unknown` at pass 3, never `existing` or `create`;
  - a name-only key and conflicting keys recorded as `unresolved` on the outcome, with no level reads and no level findings at pass 3, and the lot planned as today;
  - pass 3 unchanged for an operator-chosen Part (no list reads) and for a clear verdict resolved to an earlier run's Part (no level reads or findings);
  - a lot with a `create` level prepared and approved: its plan bytes the same as without levels, the stock created as today, nothing created for the level, and the preparation tree naming the level as not created by this import;
  - an old preparation after Match changes: prepare a lot with a `create` level, then add the supplier Part in InvenTree and Check again (or use Change), and read the old preparation's tree: it still shows the level it pinned, not the live outcome;
  - a preparation blocked by a level finding: the finding shown on that command's issues, with no preparation tree (round 4, finding 4);
  - a level recorded `ambiguous` whose reread finds one row, and one whose reread finds none, each blocking until Match decides again (round 4, finding 3);
  - keys built by the real `aliasKey`, `examineKeys` and `operatorKeys`: a confirmed company pk with no row gives `create`, a supplier known only by name gives `unresolved` (round 4, finding 2).
- **Frontend:** the level rows (including `unresolved`) and uncoded stock, and the not-created wording in the preparation tree and Part record.
- **Level effects:** planned by task 3.

## Migration, rollout and recovery

- **Migrations.** PR-A: none if `levels` is an optional outcome field; otherwise the outcome contract moves to `/2`, and a migration only if its storage needs one. It takes the next free number when the PR is cut.
- **Apply.** Unchanged by PR-A. Plans, versions and capabilities stay as they are.
- **Rollout.** PR-A ships Match levels and the Review gap on every deployment at once; there is nothing to provision. The level effects' rollout is planned by task 3 under constraint C5.

## Risks and open decisions

**Decisions for Mitch.** The plan is written to each recommendation until Mitch decides.

- **PM-3 — More of the same stock.**
  - **Recommended:** defer to a follow-up change. There is no stock question: the candidate shows the Part's stock without a code, and the operator chooses new stock or already imported.
  - **Alternative:** build stock add here, with a tracking-entry marker that recovery can search, so a retry after an unknown write can't add the quantity twice.

- **PM-8 — Levels for operator-chosen Parts and clear outcomes.**
  - **Recommended:** defer. Only a decision on a candidate the question showed settles levels. A Part the operator chose by pk, and a clear verdict on an earlier run's Part, plan as today, with no creates under the existing Part.
  - **Alternative:** add level reads to the chosen-Part path and preparation-time level reads for a clear verdict's resolved Part, and amend BI-022's "Choosing an existing Part" requirement, whose pass 3 does no list reads today.

- **PM-9 — Which effects plan version carries the level effects.** Decided by Mitch on 2026-12-11: a new effects plan version after BI-043's `/5`, under constraints C1–C6, planned by task 3 after BI-043 archives. Why: it doesn't reorder BI-043, which is in delivery.
  - Rejected: folding the level effects into BI-043's `/5`, and claiming `/5` for levels while moving BI-043 to `/6`. Both reorder BI-043.

**Deferred limits.**

- PM-3 and PM-8, if deferred, each become a follow-up OpenSpec brief that owns the limit. The plan PR's body lists them.
- Until the level effects ship, apply doesn't create a missing level and doesn't link new stock to a supplier Part. Task 3 owns this limit, and Review shows it on each lot it affects.
- A maker or supplier known to the lot only by name, with no row of the candidate Part to confirm it, leaves its level `unresolved`: resolving a company pk from a name needs a company read Match doesn't make, and a wrong guess would create a level under the wrong company. It costs nothing while apply creates no level. Task 1 decides whether to add an authoritative company-resolution read (see "`create` needs a company confirmed by its pk"); if it doesn't, task 3 owns this limit, since it matters only once a level can be created.

**Risks.**

- Unverified until implementation: whether strict outcome decoding accepts an optional `levels` (task 1). Whether InvenTree's supplier SKU uniqueness conflicts with shared creates is for task 3.
- The level effects wait on BI-043's archive, which waits on BI-042's. Until then, lots with a missing level are imported without it, and the operator adds it in InvenTree or later.
- This change archives only after the level effects merge. BI-050, which reads only the level and uncoded stock facts, therefore doesn't wait for this change's archive before its own sync (see `notes.md`, Round 2).
