# Design assessment

## Context and grounding

The proposal's "Current behavior and evidence" names the code this change extends. Paths are under `intake-server/src` unless noted. In short:

- **Outcomes and staleness.** Match owns its outcomes in `processing_match_outcome`, revisioned by `outcome_revision`. `nextStep` keeps a question or outcome only while its covered fingerprint is unchanged (`processing/match/outcome.ts`).
- **Approval.** Pass 3 runs at preparation. `pinnedValidationRefusal` checks the pins both when a preparation is published and at approval. Preparations are immutable.
- **Apply.** The executor runs only the creates its typed plan bindings name, and recovers lost create responses by create-intent attribution (`execution/effects/*`). Plans `/1`–`/3` are in `main`. `bench-effects-plan/4` belongs to BI-042 (`write-to-real-inventree`, D3; its PR-D builds it), and `bench-effects-plan/5` to BI-043 (`import-parity-with-cli`, D1; PR-E to PR-H build and cut it over), whose D5 already plans a new manufacturer or supplier Part on an existing Part as an expected-state create. Neither has merged its apply code.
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

**A read that is complete for that rule.** InvenTree's `mpn` and `sku` filters are exact. Search makes up for that by asking for each spelling and then running InvenTree's case-insensitive search (`search.ts`, `mpnSpellings`), which is enough to find candidates but can't prove that no row with an equal key exists: a row stored as `rc0603fr-07 10kl` matches none of the spellings asked for. So a level read doesn't filter by MPN or SKU at all. It reads every row of the Part, through `everyRow`, and keeps the rows whose key is equal:

- **Manufacturer Part:** `list_manufacturer_parts {part}`, keeping rows of the lot's manufacturer pk whose `mpnKey(MPN)` equals the lot's.
- **Supplier Part:** `list_supplier_parts {part, supplier}`, keeping rows whose `mpnKey(SKU)` equals the lot's.

A Part has few manufacturer and supplier rows, so the walk is short. A walk that `everyRow` can't prove complete is `unknown`, never absent. Each read gives one of five facts:

| Fact | When | Effect |
| --- | --- | --- |
| `existing(pk)` | One row with an equal key | The lot uses it. |
| `create` | No row with an equal key, in a walk proved complete | Review shows it as to be created and not created by this import yet; the planned level effects create it. |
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

**Display until apply creates levels.** Preparation plans the lot exactly as today: the stock item is created under the existing Part with no supplier Part link, and nothing is created for a level. Preparation doesn't block the lot for a level to be created, so the change regresses no lot that applies today. The preparation tree and the Part record show a `create` level as a gap this import doesn't create yet, following BI-022's "Unsupported record changes are honest" and its `confirmed_unavailable` wording, with the nearest supported choice: add it in InvenTree, or approve without it. An `existing` or `n/a` level shows as it is.

- **Rejected: a separate `stock` question kind.** Without adding to existing stock (PM-3), its options reduce to new stock and already imported, which the candidates question already offers. One answer then settles the Part and stock and keeps its Part pin.
- **Rejected: a level-choice step after the Part.** It doubles the questions for the common case where the codes decide.
- **Rejected: treating a capped stock page as complete.** A first page can hold only coded items while later pages hold uncoded stock.

### Apply is planned after BI-043 merges

Two plan reviews found the same class of problem in this section: an effects contract designed against BI-042's and BI-043's plans, which are still being built, conflicted with their pending requirements in a new way each round. So the apply side is not designed here. Task 3, "Plan the level effects after BI-043 merges", designs it once BI-043 has archived, against the merged BI-042 and BI-043 code and the main specs they leave. Its output is a design addendum in this change, spec deltas against the then-current main specs and new delivery tasks with their PR map, reviewed as a plan PR before any of them is built.

**What the addendum must cover.** These carry over from the earlier plan as inputs, not decisions:

- typed level bindings in an immutable plan: a manufacturer Part create keyed `(part pk, manufacturer pk, mpnKey(MPN))`, a supplier Part create keyed `(part pk, supplier pk, mpnKey(SKU))`, and references from a stock step to its supplier Part and from a supplier create to its manufacturer Part, each either an existing pk or a create in the same plan;
- two lots needing the same create sharing one effect, and two lots that need the same supplier Part linked to different manufacturer Parts blocked as a conflict, with nothing created;
- preconditions that read the Part's rows completely, dispatch that waits for a referenced create, bodies built from resolved references, receipts and recovery;
- how the Review gap from "Display until apply creates levels" turns into a planned create on a deployment that can apply it.

**Constraints the addendum must meet.** Round 2 of this change's plan review (see `notes.md`) found each of these in the earlier design. The addendum states how it meets each one, and the plan PR's review checks them:

- **C1 — Carry every effect of the version it builds on.** A new version that admits every `/5` effect can't be built or provisioned before BI-043's datasheet effects (its PR-F) and provenance and archive effects (its PR-G) exist. The addendum either waits for both or assigns and tests parity with `/5` for each of them before provisioning, and the index records the same dependency.
- **C2 — Amend the inherited capability gates, in order.** After BI-043 syncs, "Apply supported capability scope" enumerates capabilities only through `/5`, and "Target effect capability gating" limits catalogue, stock detail and attachment effects to the `/5` capability pair (BI-043's `apply-execution` and `inventory-target-protection` deltas). An added requirement can't override them. The addendum plans modified blocks of both, copied from the then-current main specs, with tests for each new manifest, the profile kinds that may hold it, and older manifests unchanged.
- **C3 — One absence rule with BI-043.** BI-043's "Existing-Part changes expect the value Review showed" requires the absence of a manufacturer or supplier Part "for that company", while a level is keyed by company and `mpnKey`. The normative text either keeps `/5`'s company-level absence and defines a separate Match-bound expectation for the new version, or keeps the company-level rule for levels too. It never leaves the choice to implementation. Tests cover both versions with the same company and a different code.
- **C4 — An equal key is not proof of a lost create.** A row with an equal key proves the row exists, not that this run created it: another writer may have added it after the precondition read. A designated-server create whose response was lost stays unknown and blocks its dependants, as BI-042's "Apply unknown outcomes block further creates" requires, unless the spec then in force permits run-specific attribution for that kind. Tests include a lost response followed by a matching row created by another writer.
- **C5 — Follow BI-042's cutover.** BI-042's cutover drains write-capable runs before the switch, retires unattributable runs, and allows only read-only verification of earlier runs afterwards. The level effects' cutover does the same: an earlier plan keeps its bytes and behaviour during the drain, and no scenario expects an older writer to run after the switch. Tests cover verify-only access after activation and the refusal of any earlier-version write dispatch.
- **C6 — One key rule.** The precondition and any attribution use `mpnKey` and complete `everyRow` walks, as Match and pass 3 do.

**PM-9** (which version carries the level effects) is decided when task 3 starts; see "Risks and open decisions".

- **Rejected: designing the `/6` contract now.** Rounds 1 and 2 each found it disagreeing with a pending BI-042 or BI-043 requirement in a new way. Patching each case wasn't converging, because the requirements it builds on can still change before they merge.
- **Rejected: dropping the level effects.** Mitch asked to keep all four Match features, so the effects stay in this change as planned work.

**Rejected here: adding the lot's quantity to an existing stock item (PM-3).** The transport has no stock-add operation, and an add is non-idempotent and creates no attributable record, so a retry after an unknown write could add the quantity twice. It needs a tracking-entry marker that recovery can search, which is a change of its own.

## State, authority and failure behavior

| Field | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| Candidate level facts and uncoded stock fact | The Part's manufacturer and supplier Part facts, and `none`/`some(digest)`/`unknown` uncoded stock with a display sample | Search | A newer search | Question, `nextStep` (covered fingerprint); from `match-provisional-answers`, the provisional check | Never derived from a page not proved complete |
| `MatchOutcome.levels` | The target's manufacturer and supplier Part facts | `recordOutcome` for a candidate-backed decision | A newer outcome | Preparation tree and Part record, pass 3, Processing › Match; the planned level effects once delivered | `existing` with a pk read in the deciding search, `create`, `n/a` or `ambiguous`; never `unknown`; absent on other outcomes |

**Authority.** This plan adds no inventory write authority: Match reads InvenTree as it does today, and apply runs as today. The planned level effects add their own state rows and authority in the addendum.

**Failure.**

- An `unknown` level makes the search unavailable; an `unknown` uncoded stock fact keeps it available but never proves absence.
- A level to be created is never shown as if apply will create it.

## Verification strategy

- **Fast tests:**
  - `match-rules` for the level facts and the uncoded stock fact;
  - `match-rules` for the equivalence rule: lower case, inner spaces and NFKC variants equal, other characters not;
  - contract tests for outcome levels.
- **PG tests:**
  - uncoded stock after the first page making the fact `unknown`, and a changed level asking the question again;
  - an existing manufacturer Part and an existing supplier Part stored under an equivalent spelling (lower case, with a space) read as `existing`, not `create`, by Match and by pass 3;
  - pass 3 unchanged for an operator-chosen Part (no list reads) and for a clear verdict resolved to an earlier run's Part (no level reads or findings);
  - a lot with a `create` level prepared and approved: its plan bytes the same as without levels, the stock created as today, nothing created for the level, and the preparation tree naming the level as not created by this import.
- **Frontend:** the level rows and uncoded stock, and the not-created wording in the preparation tree and Part record.
- **Level effects:** planned by task 3.

## Migration, rollout and recovery

- **Migrations.** PR-A: none if `levels` is an optional outcome field; otherwise the outcome contract moves to `/2`, and a migration only if its storage needs one. It takes the next free number when the PR is cut.
- **Apply.** Unchanged by PR-A. Plans, versions and capabilities stay as they are.
- **Rollout.** PR-A ships Match levels and the Review gap on every deployment at once; there is nothing to provision. The level effects' rollout and cutover are planned by task 3 under constraint C5.

## Risks and open decisions

**Decisions for Mitch.** The plan is written to each recommendation until Mitch decides.

- **PM-3 — More of the same stock.**
  - **Recommended:** defer to a follow-up change. There is no stock question: the candidate shows the Part's stock without a code, and the operator chooses new stock or already imported.
  - **Alternative:** build stock add here, with a tracking-entry marker that recovery can search, so a retry after an unknown write can't add the quantity twice.
- **PM-8 — Levels for operator-chosen Parts and clear outcomes.**
  - **Recommended:** defer. Only a decision on a candidate the question showed settles levels. A Part the operator chose by pk, and a clear verdict on an earlier run's Part, plan as today, with no creates under the existing Part.
  - **Alternative:** add level reads to the chosen-Part path and preparation-time level reads for a clear verdict's resolved Part, and amend BI-022's "Choosing an existing Part" requirement, whose pass 3 does no list reads today.

- **PM-9 — Which effects plan version carries the level effects.** Open; decided when task 3 starts.
  - **Option:** a new version after BI-043's `/5`, under constraints C1–C6.
  - **Option:** fold the level effects into BI-043's `/5`, so one version and one cutover carry both. This changes BI-043's plan and makes its cutover wait on the level effects. It is open only while BI-043's cutover (its PR-H) hasn't merged: if Mitch chooses it, task 3 starts before BI-043's archive, against BI-043's merged PR-E code, and the change is made in BI-043's plan.
  - Claiming `/5` for levels and moving BI-043 to `/6` is no longer offered: BI-043 is in delivery.

**Deferred limits.**

- PM-3 and PM-8, if deferred, each become a follow-up item in the functionality index that owns the limit. The plan PR's body lists them.
- Until the level effects ship, apply doesn't create a missing level and doesn't link new stock to a supplier Part. Task 3 owns this limit, and Review shows it on each lot it affects.

**Risks.**

- Unverified until implementation: whether strict outcome decoding accepts an optional `levels` (task 1). Whether InvenTree's supplier SKU uniqueness conflicts with shared creates is for task 3.
- The level effects wait on BI-043's archive, which waits on BI-042's. Until then, lots with a missing level are imported without it, and the operator adds it in InvenTree or later.
- This change archives only after the level effects merge. BI-050, which reads only the level and uncoded stock facts, therefore doesn't wait for this change's archive before its own sync (see `notes.md`, Round 2).
