# Implementation and delivery tasks

## Plan context

- **Change:** `bi-043-import-parity-with-cli`, delivering [BI-043](.openspec.yaml). Every branch and every commit or PR subject carries the change name. `.openspec.yaml` owns the item's current metadata.
- **Plan:**
  - [proposal](proposal.md);
  - [design](design.md), decisions D1–D11;
  - delta specs for `capture-records`, `review-records`, `approval-preparation`, `apply-execution`, `inventory-target-protection`, `changes-commit` and `capture-media`.
- **Builds on** BI-042 (`bi-042-write-to-real-inventree`): `/4`, manifest gating, real reply decoders, `pnpm dev`'s mock on a new namespace, where earlier builds fail normal validation (BI-042 D8: no cutover, data wiped) and the local qualification script.
- **Reuse:**
  - the `/3` layering;
  - the research source fetch policy;
  - the media decoder with `qpdf` added (task 6).
- **Before writing code,** read `CODE_GUIDELINES.md`, `intake-server/CODE_GUIDELINES.md` and `frontend/CODE_GUIDELINES.md`. The `media-decoder` follows the shared guidelines. Pass them to any delegated implementer or reviewer.

## Completion and commit ordering

- Check an action only after it is done and verified, and stage the `tasks.md` update in the same commit as its work.
- Review, publication, CI and merge actions stay unchecked until the event happens.
- Record departures, surprises and open decisions in `notes.md` as they happen; create it when implementation starts.
- The final sync-and-archive PR is the only place to check lines whose work was done but left unticked.

## Task map and dependencies

| Task                                                      | Type                          | Prerequisites                                                                           | Acceptance                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Record InvenTree 1.5.0 behaviour for the new kinds     | Investigation, fixtures       | BI-042 task 1 merged                                                                    | Inputs to D3, D4, D5, D10                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2. Stock details in Capture and Review                    | Behaviour, migration, UI      | None                                                                                    | "Capture lot stock details", "Capture stock tags", "Stock details are proposed until confirmed", "Records by type" (stock scenario), "Supported record edits"                                                                                                                                                                                                                                                                          |
| 3. Catalogue drafts in Capture and Review                 | Behaviour, migration, UI      | None                                                                                    | "Capture catalogue drafts", "Records by type" (company scenario), "Unsupported record changes are honest"                                                                                                                                                                                                                                                                                                                              |
| 4. The fake follows InvenTree 1.5.0 for `/5`              | Test support                  | Task 1; BI-042 task 4 merged                                                            | D10                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 5. `bench-effects-plan/5`: stock details and tags         | Behaviour, migration          | Tasks 2, 4; BI-042 PR-D merged                                                          | "Stock details in the plan", "Undecided stock details and too many tags", "New old stock needs its packaging", "Stock text InvenTree would refuse", "Apply stock tags after create", "Stock tags are read before each update", "Target effect capability gating" and "Apply supported capability scope" for `/5` and its stock details, "Stock details on an earlier capability", "Target semantic read allowlist" (tagged stock read) |
| 10. `/5` catalogue creates                                | Behaviour                     | Tasks 3, 5                                                                              | "Catalogue records created before the Parts that use them", "Apply catalogue creates", "Target effect capability gating" for catalogue creation, "Target semantic read allowlist" (category, template search, link and company name list reads)                                                                                                                                                                                        |
| 12. Catalogue creates in Review and Changes               | UI                            | Task 10                                                                                 | "Unsupported record changes are honest" (new category); the preview and result rows of "Catalogue records created before the Parts that use them" and "Apply catalogue creates"                                                                                                                                                                                                                                                        |
| 11. `/5` changes to existing Parts                        | Behaviour, migration          | Tasks 10, 12                                                                            | "Existing-Part changes expect the value Review showed", "Apply expected-state changes on existing Parts", "Supported record edits" (populated parameter; manufacturer or supplier part on an existing Part), "Target effect capability gating" for existing-Part changes, "Target semantic read allowlist" (Part parameter, manufacturer part and supplier part reads)                                                                 |
| 13. Changes to existing Parts in Review and Changes       | UI                            | Task 11                                                                                 | "Supported record edits" (its Records actions for a populated parameter, and a manufacturer or supplier part on an existing Part); the preview and result rows of "Existing-Part changes expect the value Review showed" and "Apply expected-state changes on existing Parts"                                                                                                                                                          |
| 14. Settling a create with no record ID                   | Behaviour, migration, UI      | Task 12                                                                                 | "Apply refused writes", "Apply answers for a lost create", "Apply stock that contradicts an answer", "Apply values InvenTree rewrites", "Apply keeping a changed record", "Apply what a settled create rules out", "Added failures", "Added answers for a lost create"                                                                                                                                                                 |
| 15. Releasing what a settled run never made               | Behaviour, migration          | Task 14                                                                                 | "Claims released by an earlier run", "Changes an earlier round already made", "A create answered as not made is guarded when sent again", "Preparation cumulative contribution history"                                                                                                                                                                                                                                                |
| 16. Showing what can be prepared again                    | UI                            | Task 15                                                                                 | "Preparing again what a round never made"                                                                                                                                                                                                                                                                                                                                                                                              |
| 6. Datasheets: extracts, fetched copies and placement     | Behaviour, dependency, UI     | Task 11                                                                                 | "Datasheet page extracts", "Datasheet copies fetched from a web address", "Datasheets on the Part and its manufacturer part", "A datasheet nobody can get doesn't hold a lot", "Whole documents InvenTree can't take", "Datasheet fills are attachments", "Existing-Part datasheets stay gaps fills", "Target semantic read allowlist" (manufacturer part attachment reads)                                                            |
| 7. Provenance files                                       | Behaviour, migration          | Tasks 11, 15                                                                            | "Provenance in the plan", "Provenance names only known sources", "Apply generated provenance files", "Apply provenance files beside the run", "Target effect capability gating" for provenance files, "Target semantic read allowlist" (newest attachments of one record)                                                                                                                                                              |
| 17. Provenance files in Changes                           | UI                            | Task 7                                                                                  | "Provenance files in Changes"                                                                                                                                                                                                                                                                                                                                                                                                          |
| 8. `/5` provisioning, designation and local qualification | Behaviour, verification, docs | Tasks 6, 7, 13 to 17; BI-042 PR-E, PR-F (task 7, the local media proxy) and PR-G merged | "Designation on the fifth version", "Stock details need the fifth version", "Category create on the first designated version"; the design's real-server row                                                                                                                                                                                                                                                                            |
| 9. Sync specs and archive                                 | Lifecycle                     | Every other bundle merged; BI-022 and BI-042 archived                                   | –                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                 | Task/checklist coverage | Why this boundary is sensible                                                                      | Prerequisites and merge order                         | Base, branch and subject                                                                                                                            | Verification and merge gates                                                                                                                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Recorded behaviour for the new endpoints                                                                                                                                  | Task 1                  | Evidence for the fake and the executor; no product change                                          | BI-042 PR-A                                           | `main`; `test/bi-043-import-parity-with-cli-real-shapes`; `test(bi-043-import-parity-with-cli): record InvenTree 1.5.0 catalogue and stock writes`  | Fixtures validated against the API yaml; review; CI                                                                                                                                             |
| PR-B   | Stock details captured, proposed and confirmed in Review                                                                                                                  | Task 2                  | Operator-visible on its own; nothing is planned yet                                                | None                                                  | `main`; `feat/bi-043-import-parity-with-cli-stock-details`; `feat(bi-043-import-parity-with-cli): capture and review stock details`                 | PG, contract and frontend tests; review; CI                                                                                                                                                     |
| PR-C   | Catalogue drafts captured and offered in Review                                                                                                                           | Task 3                  | Same, for catalogue records                                                                        | None                                                  | `main`; `feat/bi-043-import-parity-with-cli-catalogue-drafts`; `feat(bi-043-import-parity-with-cli): draft categories, templates and manufacturers` | PG, contract and frontend tests; review; CI                                                                                                                                                     |
| PR-D   | `/5` fake                                                                                                                                                                 | Task 4                  | Test support reviewable against recorded behaviour                                                 | PR-A; BI-042 PR-C                                     | `main`; `test/bi-043-import-parity-with-cli-fake`; `test(bi-043-import-parity-with-cli): fake the fifth effects version`                            | Citations per behaviour; existing fake tests unchanged; review; CI                                                                                                                              |
| PR-E   | `/5` plan version, capabilities and deployment migration, with stock details, stock tags and their preparation gates; `/5` unprovisioned                                  | Task 5                  | The version and the stock line are one path from selection to result, small enough to review whole | PR-B, PR-D; BI-042 PR-D                               | `main`; `feat/bi-043-import-parity-with-cli-effects-5-stock`; `feat(bi-043-import-parity-with-cli): plan and apply stock details and tags`          | PG tests per step; seeded sequence test; migration regressions; `/1`–`/4` byte stability; review; CI                                                                                            |
| PR-I   | `/5` creates categories, templates, links and manufacturers in dependency order                                                                                           | Task 10                 | One new kind of record create, with its own ordering, uniqueness reads and blocking                | PR-C, PR-E                                            | `main`; `feat/bi-043-import-parity-with-cli-effects-5-catalogue`; `feat(bi-043-import-parity-with-cli): create catalogue drafts`                    | PG tests per step; sequence test extended; review; CI                                                                                                                                           |
| PR-K   | Changes, preview and results show the catalogue creates, and refusals link to their drafts                                                                                | Task 12                 | Display only, on data PR-I already returns; reviewed with a demo                                   | PR-I                                                  | `main`; `feat/bi-043-import-parity-with-cli-effects-5-catalogue-rows`; `feat(bi-043-import-parity-with-cli): show catalogue creates`                | Frontend tests; review; CI                                                                                                                                                                      |
| PR-J   | `/5` changes populated parameters and adds manufacturer and supplier parts on existing Parts: Capture, preparation, plan, executor and contracts                          | Task 11                 | Expected-state writes share one re-read rule, unlike creates                                       | PR-I, PR-K                                            | `main`; `feat/bi-043-import-parity-with-cli-effects-5-existing-parts`; `feat(bi-043-import-parity-with-cli): change existing Parts`                 | PG tests per step; sequence test extended; `/1`–`/4` byte stability; review; CI                                                                                                                 |
| PR-L   | Review offers and confirms the changes, and Changes shows their preview and results                                                                                       | Task 13                 | Pages on data PR-J already returns; reviewed with a demo                                           | PR-J                                                  | `main`; `feat/bi-043-import-parity-with-cli-effects-5-existing-part-rows`; `feat(bi-043-import-parity-with-cli): show changes to existing Parts`    | Frontend tests; review; CI                                                                                                                                                                      |
| PR-M   | A refused write settles; a lost create takes the operator's answer; pages say what was never made                                                                         | Task 14                 | Everything one run can settle about its own effects; no claim changes                              | PR-J                                                  | `main`; `feat/bi-043-import-parity-with-cli-settle-unknown`; `feat(bi-043-import-parity-with-cli): settle creates with no record ID`                | State and PG tests; sequence test extended; frontend tests; review; CI                                                                                                                          |
| PR-N   | What a settled run never made can be prepared and approved again                                                                                                          | Task 15                 | Changes who may claim a lot, apart from how a run settles                                          | PR-M                                                  | `main`; `feat/bi-043-import-parity-with-cli-release-claims`; `feat(bi-043-import-parity-with-cli): prepare again what a run never made`             | Preparation, approval and identity PG tests; sequence test extended; review; CI                                                                                                                 |
| PR-O   | Pages say what can be prepared again, and which round did what                                                                                                            | Task 16                 | Display only, on facts PR-N adds, with #1482; reviewed with a demo                                 | PR-N                                                  | `main`; `feat/bi-043-import-parity-with-cli-prepare-again`; `feat(bi-043-import-parity-with-cli): show what can be prepared again`                  | Frontend tests; review; CI                                                                                                                                                                      |
| PR-F   | Datasheet extracts, Fetch PDF and placement                                                                                                                               | Task 6                  | Adds a dependency and a fetch path, reviewed apart                                                 | PR-J                                                  | `main`; `feat/bi-043-import-parity-with-cli-datasheets`; `feat(bi-043-import-parity-with-cli): attach datasheets like the CLI`                      | Decoder tests; fetch policy tests; PG tests; frontend tests; review; CI                                                                                                                         |
| PR-G   | Provenance basis, files and their journal, written after a round settles, with the command to try again; no page yet                                                      | Task 7                  | Its own journal and settling rules, which no effect reads                                          | PR-F, PR-N                                            | `main`; `feat/bi-043-import-parity-with-cli-provenance`; `feat(bi-043-import-parity-with-cli): attach provenance files`                             | Renderer unit tests; PG tests for each reply and crash; sequence test extended; `/1`–`/4` byte stability; review; CI                                                                            |
| PR-P   | Ready to add and Added show the files in one line each                                                                                                                    | Task 17                 | Display and one action, on data PR-G returns; reviewed with a demo                                 | PR-G                                                  | `main`; `feat/bi-043-import-parity-with-cli-provenance-rows`; `feat(bi-043-import-parity-with-cli): show provenance files`                          | Frontend tests; review; CI                                                                                                                                                                      |
| PR-H   | `/5` provisioning, designation for `inventree-effects/2`, local qualification and docs                                                                                    | Task 8                  | Turns `/5` on and proves it on the real local server                                               | PR-F, PR-L, PR-O, PR-P; BI-042 PR-E, PR-F, PR-G       | `main`; `feat/bi-043-import-parity-with-cli-effects-5-provision`; `feat(bi-043-import-parity-with-cli): provision effects plan 5`                   | Setup and designation tests; qualification evidence on the PR; review; CI                                                                                                                       |
| PR-Z   | Sync the delta specs and archive the change. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then. | Task 9                  | Closes the change                                                                                  | Every other bundle merged; BI-022 and BI-042 archived | `main`; `docs/bi-043-import-parity-with-cli-archive`; `docs(bi-043-import-parity-with-cli): sync specs and archive`                                 | Overlap check, strict validation, no unchecked box, after this pull request merges into `main`, its worktrees and local branches are removed and the change is fully archived, review, CI green |

PR-B, PR-C and PR-A can proceed in parallel. PR-E, PR-I, PR-K and PR-J merge in that order, and PR-F and PR-L can proceed in parallel after PR-J. PR-G comes after PR-F and PR-N, whose migrations and claims it follows, then PR-P. Tasks 10 to 12 were split from task 5, and task 12 from task 10, so they come before task 6; tasks 6 to 9 keep their numbers. Task 13 was split from task 11 and must merge before task 8. PR-M, PR-N and PR-O add tasks 14, 15 and 16. They come after PR-J, which adds kinds to the same records, and before PR-H, in that order. Task 16 was split from task 15.

## 1. Record InvenTree 1.5.0 behaviour for the new kinds

- PR delivery: PR-A.

- Outcome: Recorded requests and replies for every endpoint `/5` adds, as fixtures with source notes.

- Scope and approach: record with a throwaway script, as BI-042 did (it committed none), on the shared local stack without reseeding it, naming every record `bi043-recording-<run>`. Record:

  - category create (top-level, child, duplicate name under one parent);
  - parameter template create (units valid and invalid, choices, checkbox);
  - category-parameter template create;
  - manufacturer company create;
  - stock `PATCH` and read with `?tags=true`;
  - stock `PATCH` of `notes`, `batch`, `packaging`, `status`, `purchase_price`, `purchase_price_currency`;
  - parameter value update;
  - manufacturer part and supplier part attachments via `/api/attachment/`;
  - manufacturer part and supplier part list pagination for one Part.

  Commit trimmed fixtures under `intake-server/tests/fixtures/inventree-1.5.0/`.

- Prerequisites: BI-042 task 1 merged (the fixture folder and recordings test). Writes only to the repository's own disposable InvenTree.

- Acceptance: inputs to D3, D4, D5 and D10.

- TDD approach: investigation, so there is no RED step. A fixture test checks that each request is an API yaml operation with a declared success status, lists status deviations, and pins the reply facts the design uses; reply bodies are not validated against the yaml.

- Verification: the fixture test; source-note check.

- Risks and decisions: if stock create needs `?tags=true` for tags to stick even after `PATCH`, or the status codes differ, update the design and specs before PR-E.

- [x] 1.1 Record every case above on the shared local stack (not reseeded; records named `bi043-recording-<run>`) with a throwaway script, and commit the trimmed fixtures.

- [x] 1.2 Add the fixture validation test and list deviations.

- [x] 1.3 Confirm the status codes for the five conditions and the duplicate-name error wording; update D4 and D10 if they differ.

- [x] 1.4 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 2. Stock details in Capture and Review

- PR delivery: PR-B.

- Outcome: An operator can set, inherit and confirm each stock detail on a lot. Review shows Examine's and context's proposals with their sources, and Confirm all keeps the operator's own values. Nothing is planned yet.

- Scope and approach:
  - **Data:** a migration with selection storage and batch defaults (D2); capture edits and validation in `capture/` (NSN normalisation, currency required, price precision, packaging length).
  - **Records:** the records read and proposed values in `records/` and `contracts/src/records-proposed.ts`, with the condition keyword table.
  - **Frontend:** the Review stock record fields and Batch settings defaults, following the existing field components.

- Prerequisites: None.

- Acceptance: listed in the task map.

- TDD approach: RED with PG tests for selection history, defaults, tag merge, NSN refusal, currency refusal and price precision refusal, records read tests for proposals and Confirm all, and frontend tests for the stock record. They fail because no fields exist. GREEN once implemented.

- Verification:
  - the individual PG test files;
  - `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`;
  - `pnpm lint:readability`.

- Risks and decisions: the "D/C" label in `frontend/src/operator/part-facts.ts` reads a Part parameter. Keep it, and label the stock batch distinctly so the two aren't confused.

- [x] 2.1 Baseline: run the capture and records tests the change touches.

- [x] 2.2 RED: add the capture, records and frontend tests above; confirm each fails for the intended reason.

- [x] 2.3 GREEN: implement storage, edits, proposals, Confirm all and the UI.
  - [x] 2.3.1 Migration and capture edits with validation.
  - [x] 2.3.2 Records read proposals with sources, and the condition mapping.
  - [x] 2.3.3 Review stock record and Batch settings defaults.

- [x] 2.4 Refactor; verify existing capture selection and settings tests unchanged.

- [x] 2.5 Update `frontend/ARCHITECTURE.md` or `intake-server/ARCHITECTURE.md` where ownership moves.

- [x] 2.6 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 3. Catalogue drafts in Capture and Review

- PR delivery: PR-C.

- Outcome: Category, template, category-template link and manufacturer drafts exist, and Review edits, retires and chooses them. Review's "create as draft" offers are built but stay hidden until a deployment admits `catalogue_create`, which `/5` provisioning (PR-H, task 8) does; until then "Not supported yet" says the deployment can't create them until `/5` is provisioned. Tests, and a local run against the owned test fake with `INTAKE_TEST_CATALOGUE_CREATION=owned_test`, show the offers.

- Scope and approach:
  - **Data:** a migration with the draft tables (D4); capture commands following `capture/locations.service.ts` and `capture/catalogue.ts`.
  - **Records:** the records read, `contracts/src/catalogue-assessment.ts` choices, and the capability-aware unsupported text.
  - **Frontend:** the draft editors in Review.

- Prerequisites: None.

- Acceptance: listed in the task map.

- TDD approach: RED with PG tests for draft creation, parent by draft identity, cycle refusal, units on a checkbox template and revision conflicts, records tests for capability-aware texts, and frontend tests for the draft editor. They fail before implementation. GREEN once implemented.

- Verification: the PG test files; frontend checks as in task 2; `pnpm lint:readability`.

- Risks and decisions: the BI-022 text for "Unsupported record changes are honest" may change before this merges. Rebase the wording then, and note it in `notes.md`.

- [x] 3.1 Baseline: run the catalogue assessment and records tests.

- [x] 3.2 RED: add the draft, cycle, conflict and capability-text tests.

- [x] 3.3 GREEN: implement drafts, records choices and the editors.

- [x] 3.4 Refactor; verify location and supplier draft tests unchanged.

- [x] 3.5 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 4. The fake follows InvenTree 1.5.0 for `/5`

- PR delivery: PR-D.

- Outcome: The owned fake in `/5` mode behaves like the recorded server for every endpoint `/5` uses, each behaviour citing its source.

- Scope and approach: extend `tests/fixtures/inventory-fake.ts` and `effects-fake.ts` with the D10 behaviours. Add faults for lost replies on each new kind, a changed parameter value between reads, and a tags read showing a partial set. Add a `/5` provisioning option to `tests/support/manual.ts`.

- Prerequisites: task 1; BI-042 task 4 merged.

- Acceptance: D10.

- TDD approach: RED with the replay contract test extended to task 1's fixtures. GREEN when the fake matches.

- Verification: the fake contract test file; existing fake tests unchanged.

- Risks and decisions: keep `/5` behaviour behind its provisioning flag.

- [x] 4.1 Baseline: run the fake contract tests from BI-042.

- [x] 4.2 RED: extend the replay test to the new fixtures.

- [x] 4.3 GREEN: implement the behaviours with citations, and the new faults.

- [x] 4.4 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 5. `bench-effects-plan/5`: stock details and tags

- PR delivery: PR-E.

- Outcome: Preparation encodes `/5` plans for a `/5` deployment, and the executor applies stock details in the stock create and tags after the barcode link. `/5` stays unprovisioned outside tests.

- Scope and approach:
  - **Plan:** `execution/effects/effects-plan.ts` (`/5` version, decoder, `stock_tags` operation kind, per-version effect limit, D9); `effects-capability.ts` (manifests for `owned-fake-effects/5` and `inventree-effects/2`). Each manifest names only what `/5` applies so far; tasks 10 and 11 add theirs.
  - **Executor:** `effects-body.service.ts` (stock details in the create); the tags step with its recovery.
  - **Preparation:** `review/model.ts` (stock details bound into review facts), `effects-plan.service.ts` and `preparation-tree.ts` (NOS gate, tag limit). Until tasks 10 and 11 land, a `/5` deployment refuses catalogue drafts and existing-Part changes as `/4` does, never leaving one out silently.
  - **Contracts:** preview and result rows.
  - **Records:** the records reader passes `stockDetails` to the projection, and Batch settings read the same, once the deployment's capability applies stock details, in place of the build constant `STOCK_DETAILS_APPLIED`, so stock records and stock defaults stop saying they are not applied by this deployment yet.
  - **Migration:** the operation kind, conflict reason and recovery kind of the tags step, and the `/5` deployment migration (design, "Migrations"): `executor_deployment_capability_check` admits `owned-fake-effects/5` and `inventree-effects/2`, each bound to `bench-effects/5`, and `0069`'s `deployment_designation_bound()`, `executor_deployment_designated` trigger and `executor_deployment_origin_target()` treat `inventree-effects/2` as designated.
  - **From task 2:** default tags merged with a lot's own past 32 block preparation, naming the lot and the tags over the limit. A detail left `unknown` doesn't block; it is written as nothing and previewed as not set (design, "Risks and open decisions").
  - **From task 4:** replace `manualFixture`'s `fifthFake` option with a real `/5` deployment, on the fake's `inventree-1.5.0-fifth` behaviour. A zero unit price is stored and read back as `0` in the fake, from 1.5.0's source and not a recording: include a zero-priced lot in task 8's local qualification, since nobody has seen the live reply. The fake refuses `hold_*` faults under `/5`, since a held request would block the queue, so a `/5` test of a slow or cancelled request needs another way to delay the reply. Its tests must seed the templates and Parts their writes name, and give images real PNG or JPEG bytes.

- Prerequisites: tasks 2 and 4; BI-042 PR-D merged.

- Acceptance: listed in the task map.

- TDD approach:
  - RED:

    - preparation tests for the NOS gate, the tag limit, stock details on an earlier capability, and the refusal of what `/5` can't apply yet;
    - executor PG tests against the `/5` fake for the create's details and the tags step's confirmation, lost reply and conflict;
    - migration PG regressions: an `owned-fake-effects/5` deployment on `bench-effects/5` and an `inventree-effects/2` one with its designation commit; either on another build is refused; `inventree-effects/2` without a designation (`designated_deployment_without_designation`), on a non-designated target (`deployment_target_profile_mismatch`) or with a non-canonical origin is refused; a designation naming an owned `/5` deployment is refused (`designation_deployment_mismatch`); `/4` deployments behave as before;
    - a seeded sequence test with events (crash, cancel, recovery choice, fake faults, Review edits to the batch) injected between create, link and tags, and between any two calls within a step. It checks that no record is created twice, tags are set only on confirmed and linked stock, and a step is confirmed only by its own read.

    All fail because `/5` doesn't exist.
  - GREEN: implement until they pass. Print the seed and sequence on failure.

- Verification:
  - the touched PG test files, the migration regressions and the sequence test;
  - `/1`–`/4` byte-stability tests;
  - contract regeneration;
  - `pnpm lint:readability`;
  - typecheck.

- Risks and decisions: measure a 20-lot fixture batch's effect count and plan bytes, record them in `notes.md`, and adjust the `/5` limit (D9) before merging if needed.

- [x] 5.1 Baseline: run the supported-effects, stage-effects and preparation PG tests.

- [x] 5.2 RED: add the preparation, executor and sequence tests above. If `bi-071-decide-fields-from-confidence` PR-B has landed, include an agent-accepted date code: it must block on a deployment that cannot apply stock details, as the operator's does, and a newer agent date code must void the lot's review.

- [x] 5.3 GREEN: implement the version, manifests, migration, preparation and steps.
  - [x] 5.3.1 `/5` plan encoder and decoder, operation kind and per-version limit.
  - [x] 5.3.2 Stock details in the create body and the tags step with read-back.
  - [x] 5.3.3 Preparation gates; review fact binding.
  - [x] 5.3.4 Transport read for tagged stock, with its allowlist test.
  - [x] 5.3.5 Records and Batch settings follow the capability.

- [x] 5.4 Preview and result rows for the new step; contracts regenerated; frontend Changes rows.

- [x] 5.5 Measure the fixture batch and record the result in `notes.md`.

- [x] 5.6 Refactor; verify `/1`–`/4` unchanged.

- [x] 5.7 Update `intake-server/src/execution/ARCHITECTURE.md` with the `/5` section.

- [x] 5.8 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 10. `/5` catalogue creates

- PR delivery: PR-I.

- Outcome: A `/5` plan creates the drafted categories, templates, links and manufacturers its selected lots use, in dependency order, and the Parts that name them.

- Scope and approach:
  - **Plan:** the `catalogue_create` operations in the `/5` encoder and decoder, ordered as a dependency graph (D4), and `catalogue_create` in both `/5` manifests, which also shows Review's "create as draft".
  - **Executor:** the four creates under the record-create rules, blocking dependants of an unknown create.
  - **Preparation:** plan only drafts a selected lot uses, and block one InvenTree would refuse (`catalogue_record_exists`), offering that record. `catalogue_draft_unplanned` stays for earlier capabilities.
  - **Contracts:** preview and result rows, and the data a refusal needs to name the value and link to its draft. Task 12 shows it.
  - **Migration:** operation kinds and result codes.
  - **Transport:** category, template search, link and company name lists, with their allowlist tests.
  - **From task 4, refused lists:** InvenTree answers 400 to a category list whose `parent` it doesn't have, so a refused list is unknown, never absence. A link list for a deleted category isn't refused: it holds every category's links, so keep only rows of the category asked for, and don't read a link's absence from it unless the category still exists. The fake answers both.
  - **Case-only twins:** a note on the draft's preview row, never a block (design D4).

- Prerequisites: tasks 3 and 5.

- Acceptance: listed in the task map.

- TDD approach: RED with preparation tests for catalogue ordering, `catalogue_record_exists` and a refused list; executor PG tests against the `/5` fake for each create's confirmation, lost reply and refusal; and the sequence test extended with each catalogue create, checking that no record is created twice and dependants of an unknown create are never sent. GREEN once implemented.

- Verification: the touched PG test files and the sequence test; `/1`–`/4` byte-stability tests; contract regeneration; `pnpm lint:readability`; typecheck.

- [x] 10.1 Baseline: run the record-creation and `/5` stock tests.

- [x] 10.2 RED: add the preparation, executor and sequence tests above.

- [x] 10.3 GREEN: implement the plan operations, creates, preparation and transport reads.

- [x] 10.4 Preview and result rows' data; contracts regenerated.

- [x] 10.5 Refactor; verify `/1`–`/4` unchanged; update `intake-server/src/execution/ARCHITECTURE.md`.

- [x] 10.6 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 12. Catalogue creates in Review and Changes

- PR delivery: PR-K.

- Outcome: The operator sees what a `/5` preparation will create, what each create did, and which draft to change when InvenTree refuses one.

- Scope and approach:
  - **Changes and Ready to add:** rows for the four creates, with their parents, units, choices and what each link joins, and the case-only note.
  - **Refusals:** `catalogue_record_exists`, `catalogue_draft_refused`, `catalogue_value_refused`, `refused_fields`, and an earlier run's record that can't be used (`prior_record_unconfirmed`, `prior_record_spec_changed`) name the draft and link to it.
  - **Added:** results for the four creates and what an unknown one holds back.
  - **Review:** "create as draft" is offered where the capability admits `catalogue_create`, and an earlier capability still says why it can't.

- Prerequisites: task 10.

- Acceptance: listed in the task map.

- TDD approach: RED with component tests on replies the server can produce. GREEN once implemented.

- Verification: frontend typecheck, lint, tests and build; a demo on the PR.

- [x] 12.1 Baseline: run the Changes, Added and records tests.

- [x] 12.2 RED: add the component tests above.

- [x] 12.3 GREEN: implement the rows, notes, refusals and messages.

- [x] 12.4 Refactor; update the frontend docs its rows change.

- [x] 12.5 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 11. `/5` changes to existing Parts

- PR delivery: PR-J.

- Outcome: A `/5` plan changes a populated parameter and adds a manufacturer or supplier part on an existing Part, each against the state Review showed. The pages that offer it are task 13.

- Scope and approach:
  - **Capture:** a confirmed value names the parameter row and value it replaces; a chosen company part has its own table (D5).
  - **Plan:** `parameter_change`, `add_manufacturer_part` and `add_supplier_part`, all admitted as `existing_part_change`, each with its expected state, in the `/5` encoder, decoder and manifests.
  - **Executor:** re-read the expected state immediately before the write (D5); a mismatch settles as a conflict with no send and no recovery.
  - **Preparation:** read each expectation, with the executor's own rules, and bind the choice into review facts.
  - **Records:** the read lists what each lot changes only when the capability admits it, and says "Not supported yet" otherwise. A read on request gives what the Part holds now.
  - **Contracts:** the Capture edits, records, preview, tree and result fields.
  - **Migration:** operation kinds, conflict reasons and Capture's columns and table.
  - **Transport:** the parameter update, and Part parameter, manufacturer part and supplier part reads checked against the Part and company asked for.
  - **From task 4, refused lists:** D5 proves absence by a complete list, but InvenTree answers 400 to a list whose `part`, `manufacturer` or `supplier` it doesn't have as a choice, such as a deleted Part or a company without the role. Preparation and the executor must treat a refused list as unknown, never as absence. The fake answers so.

- Prerequisites: tasks 10 and 12, since a new manufacturer part can name a drafted manufacturer.

- Acceptance: listed in the task map.

- TDD approach: RED with preparation tests for `existing_value_changed`, `absence_unproved` and a refused list; executor PG tests against the `/5` fake for each change's confirmation, lost reply and conflict; records tests; and a sequence test with changes to the Part between the re-read and the write. GREEN once implemented.

- Verification: the touched PG test files and the sequence test; `/1`–`/4` byte-stability tests; contract regeneration; frontend checks for the regenerated contracts; `pnpm lint:readability`; typecheck.

- [x] 11.1 Baseline: run the gaps fill, records and `/5` tests.
  - Not run locally before the code. The baseline is CI on #1384, the bundle before this one, where every suite passed.

- [x] 11.2 RED: add the preparation, executor, records and sequence tests above.

- [x] 11.3 GREEN: implement the Capture edits, plan operations, re-read, preparation, records and transport.

- [x] 11.4 Preview, tree and result fields; contracts regenerated.

- [x] 11.5 Refactor; verify `/1`–`/4` unchanged; update `intake-server/src/execution/ARCHITECTURE.md` and `effects.md`.

- [x] 11.6 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 13. Changes to existing Parts in Review and Changes

- PR delivery: PR-L.

- Outcome: An operator confirms a new value, or a manufacturer or supplier part, for an existing Part in Review, and Changes shows each in Ready to add and Added.

- Scope and approach:
  - **Records actions:** compare the chosen value with the read of what the Part holds, send that row and value as `expected`, and pick a company the batch has observed or drafted. A list that is null or incomplete offers nothing and says why. A Part that isn't purchaseable has null company lists, and the read doesn't say so yet.
  - **Ready to add:** rows for the three kinds, and the blocking issues PR-J adds.
  - **Added:** rows and texts for the seven new conflicts and `existing_record`, each naming the record to blame. Task 14 has the text for a company part ruled out with the one it is of.
  - **From task 11:** the preparation tree names a parameter only when the batch has observed its template, so the page observes the template when it confirms a change to one.

- Prerequisites: task 11.

- Acceptance: listed in the task map.

- TDD approach: RED with frontend tests for each action, row and result text. GREEN once implemented.

- Verification: `pnpm test:frontend`; frontend typecheck, lint and build; a demo recording on the PR.

- [x] 13.1 Baseline: run the Records and Changes frontend tests.

- [x] 13.2 RED: add the action, row and result tests above.

- [x] 13.3 GREEN: implement the Records actions, and the Ready to add and Added rows.

- [x] 13.4 Refactor; update the frontend docs its rows change.

- [x] 13.5 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 14. Settling a create with no record ID

- PR delivery: PR-M.

- Outcome: A create or update InvenTree refused settles by itself (#1244, #1417). A lost create, or a refused upload, settles on the operator's answer. The run goes on and frees its source, and no page calls a settled or ruled-out step waiting (design D11).

- Scope and approach:
  - **One derivation.** `supportedStates` works out refusals, answers, the named record and what is ruled out, and every reader of certainty or of a create's record uses it. That includes the two that read stored rows now: the prior-Part check and Match's lot approvals.
  - **By kind.** One typed record over every supported effect kind says what a 400 means for it. Tasks 11, 6 and 7 add kinds, and none compiles without an entry.
  - **Migration `0099`:** three recovery kinds, two conflict reasons, and the named and ruled-out IDs on the recovery row.
  - **Transport:** one Part's stock, newest first, with its allowlist test.
  - **Command, runner and contracts:** the fifth form of `recover`, the offer check, and result fields under a new read level.
  - **Pages:** the refused, lost, differing, contradicted, settled and ruled-out texts, for effects, uploads and stock lines.
  - **Not here:** sending a corrected value again (task 15).

- Prerequisites: tasks 11 and 12. Task 11's three kinds follow the same rules, and close #1417.

- Acceptance: listed in the task map.

- TDD approach: RED with state-rule tests for each kind and reply, PG tests for each answer against the fakes, and frontend tests on replies the server can produce. The catalogue sequence test gains the events and invariants in D11, injected between any two calls. GREEN once implemented. Remove each key guard once and see a test fail.

- Verification: the touched PG test files and the sequence tests; `/1`–`/5` byte-stability and review fingerprint tests; contract regeneration; frontend typecheck, lint, tests and build; a demo on the PR.

- Risks: a create can still land after "Nothing was made" (design risks).

- [x] 14.1 Baseline: run the effect state, recovery, sequence, runner and Added tests.

- [x] 14.2 RED then GREEN: refusals by kind, and what a settled create rules out on every plan version.

- [x] 14.3 RED then GREEN: migration `0099`, the three answers, the stock read and the proof of age.

- [x] 14.4 RED then GREEN: the command, runner offer, result fields and read level; contracts regenerated.

- [x] 14.5 RED then GREEN: the pages.

- [x] 14.6 Extend the sequence test and run one wide seed search. Prove each key guard by removing it.

- [x] 14.7 Refactor; update `intake-server/src/execution/ARCHITECTURE.md`, `effects.md` and the docs its rows change.

- [x] 14.8 RED then GREEN: the same rule for updates, links and tags (#1417), with their page text, the refusals in the fakes and the invariant in every effect sequence test.

- [x] 14.9 Task 11's kinds: one rule for what is ruled out, answers in its sequence test, and a truthful title for a run with nothing to recover.

- [x] 14.10 Review round 1: a deleted Part, a lot with no location, the time an answer opens and undated stock, with every write checked for what InvenTree changes (`notes.md`).

- [x] 14.11 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 15. Releasing what a settled run never made

- PR delivery: PR-N.

- Outcome: A lot, Part, draft or upload that a run can no longer make can be prepared and approved again, with a corrected value, without typing the lot again (design D12). The pages show it in task 16.

- Scope and approach:
  - **One helper** (`execution/claims.service.ts`) says which claim is live, from the run's own settled steps. Every reader in D12's table asks it. Nothing about a release is stored.
  - **Migration `released_claims`:** the claims' unique keys include the run, and `replaces_run_id` chains each claim to the one it follows, so the database still refuses two claims racing for one key. It also adds the reason `earlier_stock_found`.
  - **Reservation** checks for a live claim under the target and source locks.
  - **"Nothing was made":** a new Part or record keeps its name, parent or pair (`claim_name_changed`), and a new stock create is looked for first (`earlier_stock_found`), with the answer's own reads and rules.
  - **A partly made round on an existing Part:** a change, fill or added part it made counts as done, and one undone in InvenTree since asks to be confirmed again (`made_change_undone`).
  - **Uploads:** `attachmentDifferences` allows the suffix InvenTree gives a name already taken.
  - **The contracts** gain every fact task 16 shows, listed in D12.
  - **Page texts:** only those that would become untrue, such as "make a new draft for a new lot".

- Prerequisites: task 14.

- Acceptance: listed in the task map.

- TDD approach: RED with PG tests for each cell of D12's tables: prepare and approve again where a claim is released, and refuse it where one is kept. The sequence test gains a second preparation racing a settle, and checks that at most one claim is live. GREEN once implemented.

- Verification: preparation, approval, identity, Match and sequence PG tests; contract regeneration; tests of the texts changed.

- Risks: a released upload can be sent again to a Part or manufacturer part that already has its file, if the operator's answer was wrong. It then has the file twice.
  A reader left on the old rows would refuse a released lot, or allow a claimed one. The search for claim readers is recorded in `notes.md`.

- [x] 15.1 Baseline: run the preparation, approval, identity and Match tests.

- [x] 15.2 RED: add the preparation, approval and sequence tests above.

- [x] 15.3 GREEN: the helper, migration `released_claims` and the reservation check, then every server reader in D12's table.

- [x] 15.4 The guards for "Nothing was made": the kept name, and the look before a new stock create.

- [x] 15.5 What an earlier round of the lot already changed on its existing Part.

- [x] 15.6 The suffix of an upload's name.

- [x] 15.7 The contract facts, and the page texts that would become untrue.

- [x] 15.8 Search again for claim readers, and update the package docs.

- [x] 15.9 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 16. Showing what can be prepared again

- PR delivery: PR-O.

- Outcome: Every page gives the same way on for something a round didn't make, and names the round (design D12, [what the operator sees](design.md#what-the-operator-sees-task-16)).

- Scope and approach:
  - **Added:** a way on for every step never made, not only a refused one, or the later round that took it.
  - **Records:** the pill and sentence of each change, fill and added part, from what a round did with it.
  - **Lot page and Ready to add:** the round that claimed the lot, what became of it, and the "Not added in round 2" mark with its reason.
  - **A datasheet left alone for another** (`datasheet_present`): it is sent only once the other one is gone, and so is the whole document it rules out. The step has `may_prepare_again`, so the page says that condition with it.
  - **Match:** one text. The Part the lot's own round made needs no visit there.
  - **An undone value** can be confirmed again without clearing it first, and `made_change_undone` says so.
  - **A running round** reads as running everywhere ([#1482](https://github.com/MitchReyno/InvenTree-Importer/issues/1482)), in words true for a check too ([#1211](https://github.com/MitchReyno/InvenTree-Importer/issues/1211)).
  - **Records while reading:** a neutral state while InvenTree is read, and no green "Confirmed" when the page's read failed.
  - It uses the facts task 15 added. The server changes are display only: the state a run reports, attention's filter and one message.

- Prerequisites: task 15.

- Acceptance: listed in the task map.

- TDD approach: RED with a unit test of the words module for each row of D12's tables, a component test for each page, unit tests of `reportedRunState` and attention, and a PG test that an undone value confirmed again unchanged is sent again, then GREEN.

- Verification: frontend tests, typecheck, lint and build; a demo recording.

- Risks: two pages could word one state differently. One module gives the words for all of them.

- [x] 16.1 A running round reads as running: server state, attention, header and Added.

- [x] 16.2 The words module, then Added.

- [x] 16.3 Records' states, while reading and after a failed read too, and confirming an undone value again.

- [x] 16.4 The lot page, Ready to add and Match.

- [x] 16.5 Demo recording, spec deltas and docs, and independent review of the exact head until clear; CI green; merge with Mitch's authorization.

## 6. Datasheets: extracts, fetched copies and placement

- PR delivery: PR-F.

- Outcome: An operator can cut a page range from a retained PDF and fetch a Research datasheet URL as a retained PDF. `/5` plans attach datasheets to the Part and its manufacturer part as the CLI does.

- Scope and approach:
  - **Decoder:** confirm `pdf-lib`'s license, latest release and maintenance, and its behaviour on encrypted and malformed PDFs, and record the outcome in `notes.md`. Add a `media-extract/1` operation to `media-decoder/` that copies pages with `qpdf` and checks the result with `pdfjs-dist`.
  - **Media:** the derivation kind for extracts.
  - **Fetch:** a Fetch PDF command on the research source policy and fetch, restored from before #1052.
  - **Plan:** placement in preparation and the plan (D6), with a way past a datasheet nobody can get and past a book InvenTree can't take.
  - **Frontend:** the page range field and the Fetch PDF action on the Part record.

- Prerequisites: task 11.

- Acceptance: listed in the task map.

- TDD approach: RED with decoder tests (multi-page, encrypted, malformed, out-of-range), fetch tests (PDF, HTML, protected origin, redirect beyond limit), preparation tests for placement, and frontend tests. GREEN once implemented.

- Verification: `pnpm --filter @invimport/media-decoder test`; the PG test files; frontend checks; `pnpm lint:readability`.

- Risks and decisions: if `pdf-lib` fails the checks, use `qpdf` in the decoder image (design D6), and record the change in `notes.md` and the PR body.

- [x] 6.1 Check `pdf-lib` as described and record the outcome.

- [x] 6.2 Baseline: run the decoder, media derivation and research fetch tests.

- [x] 6.3 RED: add the decoder, fetch, placement and frontend tests.

- [x] 6.4 GREEN: implement the extract, Fetch PDF, placement and UI.

- [x] 6.5 Refactor; verify crop derivation and research fetch tests unchanged.

- [x] 6.6 Update `media-decoder/README.md` and the capture media docs.

- [x] 6.7 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 7. Provenance files

- PR delivery: PR-G.

- Outcome: after a `/5` round settles, each record it wrote to gets a JSON file saying what was written, who gave each value and what wasn't written. A file that fails holds nothing up and can be tried again.

- Scope and approach (D7):
  - **Contracts:** the plan's `recordFiles` section, the preview's count by kind, `ManualRun.record_files` with why queued files wait, the attach command and the next read level.
  - **Basis:** `review/record-basis.ts` builds it from the material, the accepted outputs' sources and the current proposals. Preparation stores it. Approval checks its digest and that its files are still there.
  - **Plan:** `/5` only. `recordFileTargets(plan)` derives which step belongs to which record. No effect is added.
  - **Renderer:** `execution/record-files/document.ts`, a pure function of the basis and the outcomes, with a list of allowed fields.
  - **Journal and apply:** the `record_files` migration and `execution/record-files/`, run in an apply child of its own. The apply role's grants, the manifests, transport, multipart builder and named list read gain JSON files and all five models. `selectWitnessedCreate` and `selectSentCreates` read the new intents.
  - **Runner:** the runner's loop sends files in their own apply child while no dispatch is queued or running, and stops that child for the next dispatch (D7 "Files give way").
  - **Commands:** one that sends a round's files again, and one that stops them. Neither touches the run, its source or its effects.
  - **#1353:** a claimed dispatch found again after a crash settles as finished when its run has nothing left to resume.
  - **Fake:** the newest-first attachment list for all five models, with the source line for each behaviour.

- Prerequisites: tasks 11 and 15. Task 15 changes the claims, and its migration comes first.

- Acceptance: listed in the task map.

- TDD approach: RED, then GREEN, in the order of the steps below.

- Verification: the unit and PG test files named below; the extended sequence tests; `pnpm lint:readability`. The full tiers run in CI.

- Risks and decisions: a new write that the witness check doesn't know stops every later write, so 7.5 tests it first. The settled run's state must be the same with and without files.

- [x] 7.1 Baseline: run the preparation, approval, attachment, stock-journal and fifth-effects sequence test files.
  - The attachment, stock-journal and sequence files weren't run locally before the code. Their baseline is CI on #1485, the bundle before this one, where every suite passed.

- [x] 7.2 Renderer. Unit tests: each outcome; an agent's accepted value; an operator's value that a current proposal, only a stale one, or none also holds; more than eight sources; a signed URL; a fetched copy; a designated deployment's basis with no token, path, address or operator ID; the same bytes for the same input; a file under 256 KiB with the most values and longest sources, by leaving sources out and saying how many.

- [x] 7.3 Targets. Unit tests: every `/5` effect kind belongs to one record or none, checked by type, and the outcomes digest changes with the record's own steps only.

- [x] 7.4 Basis and plan. Unit tests: a removed photo; evidence removed between preparing and approving. PG test: approval reads the kept basis and builds no other, so an output replaced since or a new proposal that agrees can't block it; `/1`–`/4` golden bytes unchanged; the effect count unchanged.

- [x] 7.5 Journal and apply. PG tests: a second round's gate accepts the first round's file witnesses; each reply (201, 400, 401, 403, 404, 500, a redirect, a lost reply before and after InvenTree kept the file); a crash before the bytes are stored, after them, after the intent, and after the reply; a deleted record; a name InvenTree changed with its suffix; a batch name with HTML in it; a run cancelled before its files; a run answered with "I found it", "Nothing was made" and "Keep it as it is"; a run resumed later.

- [x] 7.6 Commands and runner. Tests: files due and none due; the same command twice, and a second one while files are sent; a stale run revision; Stop before and while files are sent, on a complete and an incomplete round; a round cancelled; a dispatch queued before, between and during files, with the wait measured; a runner stopped, and one killed; a changed capability and a changed target; a read-only runner; and #1353.

- [x] 7.7 Add a sequence test of two rounds of the same source, with file replies, crashes and **Try again** between any two calls. Check that every file sent is true of the journal at that time, its bytes never change, no file is sent twice without a list between, and the effects, source and claims are as they are with no files. An approval can land while files are being sent.

- [x] 7.8 Measure, and record in `notes.md`: requests and time for ten new-Part lots against the fake; the health check with 2,000 and 10,000 witnesses; and how long the next round waits for files being sent.

- [x] 7.9 Update `execution/ARCHITECTURE.md`, `execution/effects.md` and the intake-server architecture, and add `execution/record-files.md`.

- [x] 7.10 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 17. Provenance files in Changes

- PR delivery: PR-P.

- Outcome: Ready to add says the files will be attached and what they hold. Added says how many were, why any wasn't, and tries them again.

- Scope and approach: one line and one disclosure in each place, from PR-G's counts (D7 "Pages"). Files that wait for the runner's check say why, in a waiting round's words. Only the round whose files are next has a reason; the others say they are queued (D7). No row in the tree or among a lot's steps, and no change to the strip.

- Prerequisites: task 7.

- Acceptance: listed in the task map.

- TDD approach: RED with component tests, then GREEN.

- Verification: frontend typecheck, lint, tests and build.

- Risks and decisions: a complete round must still read as complete when a file isn't attached.

- [x] 17.1 RED: component tests for a preparation with and without files; a round with all, some and none attached; each reason; files being sent; a run cancelled first; plans before `/5`; and that the strip, the round's state and "needs you" don't change.

- [x] 17.2 GREEN: implement both lines and the action.

- [x] 17.3 Update the frontend guides, and record a demo for the PR.

- [x] 17.4 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 8. `/5` provisioning, designation and local qualification

- PR delivery: PR-H.

- Outcome:
  - `pnpm dev`'s mock is provisioned on `owned-fake-effects/5` in a new namespace, and designation grants `inventree-effects/2`.
  - A local qualification on InvenTree 1.7.8, the version BI-085 moved the local stack to, shows every new kind applied, read back, and a round whose provenance files a crash cut short, completed by **Try again**.
  - Documentation states what is qualified.

- Scope and approach (no cutover and no compatibility path, as BI-042's D8 decides: development data is wiped, not migrated):
  - `src/dev/setup.ts` and `src/dev/state.ts` provision the mock on `/5` in a fresh namespace, so an older mock namespace, `/4` included, fails normal validation with `invalid_dev_profile`.
  - `pnpm apply:designate` provisions `inventree-effects/2` for a target with no designation. A target designated on `/4` is refused with `designation_exists` and is not moved; the local stack is designated afresh after BI-085's task 4 wipes it.
  - No `/4`→`/5` switch is built, so BI-042's limit on `earlierRunFinding` (a `resend_link` offer isn't counted as a pending write) stays unreachable. A later change that does switch a target from `/4` must count it.
  - Before `/5` is switched on, either give `catalogue`, `catalogue_notes`, `choices`, `refused_fields`, `existing_record`, and the `/5` effect kinds and conflicts a level in `intake-server/src/api/read-level.ts`, or say that open tabs must be reloaded at the switch.
  - The qualification script extended with the `/5` kinds, with evidence attached to the PR.
  - `docs/development.md`, `backend/README.md` (where the app now matches the CLI), `ARCHITECTURE.md` and `intake-server/src/execution/ARCHITECTURE.md`.

- Prerequisites: tasks 6, 7, 13, 14, 15 and 17; BI-042 PR-E, PR-F and PR-G merged; BI-085's task 4, whose PR-D moves the local stack to InvenTree 1.7.8 and wipes it. BI-042 PR-F builds the local media proxy (BI-042 task 7), which BI-042 PR-C adds to BI-042's plan; attachment confirmation can't be qualified locally without it. Tasks 14 and 15 fix #1244 before `/5` is provisioned: a stock create InvenTree refuses, such as one with a currency it doesn't offer, otherwise leaves the run waiting with no way to settle it. #1363 is fixed (#1371). Creating a category or a category link needs `part_category.add` in InvenTree, so the PR that designates `/5` adds it to `WRITE_ROLES` (`intake-server/src/access/manifest.ts`) and raises `MANIFEST_VERSION`.

- Acceptance: listed in the task map.

- TDD approach: RED with a setup test that lands a new namespace on `/5`, a dev state test that fails a `/4` capability, and designation tests for a new target on `inventree-effects/2` and a `/4` target refused with `designation_exists`. GREEN once implemented. The qualification is a manual run on a real server, whose evidence is the recorded run.

- Verification: dev setup and designation tests; qualification evidence on the PR; `pnpm lint:markdown`.

- Risks and decisions: an external designated server reaches `/5` only by wiping the intake database that holds its designation and designating it again, with Mitch's go-ahead, outside this change's tasks.

- [x] 8.1 RED: add the `/5` setup and earlier-capability validation tests, and the designation tests for a new target and a target already on `/4`.

- [x] 8.2 GREEN: provision the mock and designation on `/5`, then designate the local stack, which BI-085's task 4 has wiped, on `/5`.
  - `pnpm dev` designated the local stack on its first writable start.

- [x] 8.3 Run the local qualification with every new kind and the crash case; read back in InvenTree; attach the evidence.
  - Run on 2026-12-29 with `pnpm dev:qualify`, described in `intake-server/src/dev/qualification/README.md`: 109 checks made and passed. Not every kind is in it: the execution guide lists what isn't qualified.
  - Stock notes (BI-085): a line with notes ends with one note titled `Import notes` on its item, holding the approved text.
  - A run waits with nothing sent, saying why, while the server answers with a version `/5` doesn't support, and starts by itself once the version is right again (BI-085).
  - No template is created. A drafted parameter template is blocked before approval (`template_needs_staff`), since the writer isn't staff; the qualification uses templates the seed made (BI-085).
  - On InvenTree 1.7, as a writer that may not view one record type: its attachment list must answer empty with a 200 while the record's own read is a 403. Check it for a Part, a manufacturer part, a stock item and a company, since `send` relies on the record's read to trust an empty list (D7).
  - On InvenTree 1.7, what provenance files rely on and nobody recorded there: a file on each of the five models found again in its list ordered by `-upload_date`, a JSON file downloaded with the bytes that were sent, a second file under a taken name on a manufacturer part with a long ID, and the 404 of a deleted manufacturer part and supplier part.

- [x] 8.4 Update the documents listed above, keeping qualified and unqualified behaviour distinct.
  - `intake-server/src/execution/ARCHITECTURE.md` holds 8.3's result and what isn't qualified on 1.7.

- [x] 8.5 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 9. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: The delta specs are merged into the main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after this pull request has merged into `main` and the worktrees and local branches used by the change have been removed.

- Prerequisites: Every other task is complete and every other PR bundle has merged. BI-022 and BI-042 have synced and archived, because this change's MODIFIED blocks start from their text ("Unsupported record changes are honest", "Apply supported capability scope", "Target effect capability gating", "Target semantic read allowlist").

- Verification: `pnpm openspec:overlap --change bi-043-import-parity-with-cli`, strict validation of the change and the main specs, and no unchecked box left in `tasks.md`. After this pull request has merged into `main`, the change's worktrees and local branches are removed, and only then is the change fully archived.

- [x] 9.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.

- [x] 9.2 Rebase the MODIFIED blocks onto the current main specs, run the overlap check, then sync the delta specs.

- [x] 9.3 Record the final open items in `notes.md`, archive the change and repair active links to the archive.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

- For each bundle, record the reviewed commit, check results and merged state in its PR description after they exist.
- Attach evidence to the PR description, in a collapsed section when there are three or more items.
- Update BI-043 in `.openspec.yaml`:
  - In progress when the first PR starts.
  - Done only after PR-H's local qualification is accepted and merged.
- The deferred limits (automatic IPN numbering, cross-tool duplicates, no import archive until BI-005 (design D8), what a confirmed value came from (design D7), descriptions until BI-015) are listed in each delivery PR body and `notes.md`. IPN numbering gets its own backlog item when the plan PR merges.
