# Implementation and delivery tasks

## Plan context

- [Proposal](proposal.md), [design assessment](design.md) and the reuse recommendation: the service and repository convention, enforced by a policy test built on the TypeScript compiler API, plus ESLint `no-restricted-imports`. No new dependency.
- Specs: the change declares `skip_specs: true`. It is a behaviour-preserving refactor; there is no behavioural delta.
- Change name: `bi-052-intake-services-and-repositories`. Every delivering branch and every commit and PR subject includes it.
- Linked item: BI-052 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).
- Prerequisites outside this change: BI-041 (`bi-041-test-kinds-and-test-kit`) PR-B and PR-D before PR-A; BI-041 PR-F before PR-C to PR-I. All satisfied: BI-041 is Done, and BI-060 (`bi-060-intake-tests-by-name`) has since moved every intake test next to its code.

## Completion and commit ordering

Check off an action only after it is done and verified, and stage that `tasks.md` update in the commit with the work. Review, publication, CI and merge actions stay unchecked until they happen. The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task                                                           | Type              | Prerequisites               | Acceptance                                                                                                                                                                                        |
| -------------------------------------------------------------- | ----------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Rules, ownership map and check                              | Tooling, docs     | BI-041 PR-B and PR-D merged | Design: three kinds of file; every table has one owner; other modules use the owner's services; joined statements; fragments; carry-overs; the check; behaviour neutrality. Verification rows 1–4 |
| 2. `execution` and `operations`                                | Refactor          | Task 1                      | Design: one PR per table owner; tests move with their code. Verification rows 5–6                                                                                                                 |
| 3. `review` and `operator-review`                              | Refactor          | Task 2; BI-041 PR-F merged  | As task 2                                                                                                                                                                                         |
| 4. `capture`                                                   | Refactor          | Task 3                      | As task 2                                                                                                                                                                                         |
| 5. `media`                                                     | Refactor          | Task 4                      | As task 2                                                                                                                                                                                         |
| 6. `processing` without `match`                                | Refactor          | Task 5                      | As task 2                                                                                                                                                                                         |
| 7. `processing/match`                                          | Refactor          | Task 6                      | As task 2                                                                                                                                                                                         |
| 8. `agents`                                                    | Refactor          | Task 7                      | As task 2                                                                                                                                                                                         |
| 9. `db`, `research`, modules without tables, final enforcement | Refactor, tooling | Task 8                      | As task 2, plus an empty legacy list and ESLint for every module                                                                                                                                  |
| 10. Sync specs and archive                                     | Lifecycle         | Tasks 1–9 merged            | Final task                                                                                                                                                                                        |

The owner tasks run in sequence. Each one's consumers call services that earlier tasks created, and each removes legacy entries the next one relies on being gone. Task 2 touches no code that BI-041's PR-F splits tests for, so it can merge before PR-F; tasks 3–9 cannot. Task 3 waits because BI-041's stage-outputs split imports `operator-review/repository.ts`, which task 3 replaces.

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                                                                                                                                             | Task coverage | Why this boundary                                                                             | Prerequisites and merge order                                                                             | Base, branch and subject                                                                                                                                      | Verification and merge gates                                                                                                                                                                    |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | <ul><li>the map with every table's owner and reasons</li><li>the policy test and its fixtures</li><li>the generated legacy list</li><li>ESLint layer rules (empty module list)</li><li>`entries-shrink.cjs` in the lint workflow</li><li>the fragment inventory</li><li>guideline and architecture sections</li></ul> | 1             | The rules and the check must exist before code moves into them; no production code moves here | BI-041 PR-B and PR-D merged                                                                               | `main`, `refactor/intake-services-and-repositories-rules`, `refactor(intake-services-and-repositories): add table ownership rules and check`                  | Policy test and mutation evidence; `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm test:tooling`; independent review; CI green                                                                |
| PR-B   | `execution` and `operations` repositories and services: execution's tables, `operations`' `history_identity` and `schema_migration`, `operations`' joined reads, and its single-owner writes to execution tables through execution services                                                                           | 2             | Two owners that write each other's tables, and `operations` has no later PR                   | PR-A merged                                                                                               | `main`, `refactor/intake-services-and-repositories-execution`, `refactor(intake-services-and-repositories): split execution into services and repositories`   | [Owner PR gates](#owner-pr-gates)                                                                                                                                                               |
| PR-C   | `review` and `operator-review`                                                                                                                                                                                                                                                                                        | 3             | `operator-review` owns no tables and reads only review's                                      | PR-B and BI-041 PR-F merged, because BI-041's stage-outputs split imports `operator-review/repository.ts` | `main`, `refactor/intake-services-and-repositories-review`, `refactor(intake-services-and-repositories): split review into services and repositories`         | Owner PR gates                                                                                                                                                                                  |
| PR-D   | `capture`, including `capture/repository.ts` split and every other module's single-owner capture SQL                                                                                                                                                                                                                  | 4             | The largest single file; three modules read its tables                                        | PR-C merged                                                                                               | `main`, `refactor/intake-services-and-repositories-capture`, `refactor(intake-services-and-repositories): split capture into services and repositories`       | Owner PR gates                                                                                                                                                                                  |
| PR-E   | `media`, including `media/commands.ts` and `media/repository.ts`                                                                                                                                                                                                                                                      | 5             | One owner                                                                                     | PR-D merged                                                                                               | `main`, `refactor/intake-services-and-repositories-media`, `refactor(intake-services-and-repositories): split media into services and repositories`           | Owner PR gates                                                                                                                                                                                  |
| PR-F   | `processing` outside `match`, including `processing/commands.ts`, `processing/repository.ts`, `currentness.ts`, and `agents`' writes to processing tables                                                                                                                                                             | 6             | The largest owner; `match` is split off to keep review readable                               | PR-E merged                                                                                               | `main`, `refactor/intake-services-and-repositories-processing`, `refactor(intake-services-and-repositories): split processing into services and repositories` | Owner PR gates                                                                                                                                                                                  |
| PR-G   | `processing/match`, including `match/commands.ts`                                                                                                                                                                                                                                                                     | 7             | A cohesive sub-area with its own `schema.ts`                                                  | PR-F merged                                                                                               | `main`, `refactor/intake-services-and-repositories-match`, `refactor(intake-services-and-repositories): split match into services and repositories`           | Owner PR gates                                                                                                                                                                                  |
| PR-H   | `agents`, including `processing`'s single-owner reads and writes of agent tables                                                                                                                                                                                                                                      | 8             | One owner; last because it consumes most others                                               | PR-G merged                                                                                               | `main`, `refactor/intake-services-and-repositories-agents`, `refactor(intake-services-and-repositories): split agents into services and repositories`         | Owner PR gates                                                                                                                                                                                  |
| PR-I   | <ul><li>`db` and `research` repositories</li><li>services and joined-read repositories for every remaining module that reaches the database: `header`, `inbox`, `attention`, `records`, `live`, `workers`, `dev` and `main.ts`</li><li>an empty legacy list, removed</li><li>ESLint for every module</li></ul>        | 9             | Closes enforcement once every owner has moved                                                 | PR-H merged                                                                                               | `main`, `refactor/intake-services-and-repositories-finish`, `refactor(intake-services-and-repositories): enforce table ownership everywhere`                  | Owner PR gates; the legacy list is gone and every retained negative fixture still fails                                                                                                         |
| PR-Z   | Reconcile tasks, remove `entries-shrink.cjs`, archive the change, update the index. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then.                                                                                                      | 10            | Closes the change once its work has merged                                                    | PR-A to PR-I merged                                                                                       | `main`, `docs/intake-services-and-repositories-archive`, `docs(intake-services-and-repositories): sync specs and archive`                                     | Overlap check; strict validation; no unchecked box; after this pull request merges into `main`, its worktrees and local branches are removed and the change is fully archived; review; CI green |

### Owner PR gates

Every owner PR (PR-B to PR-I) merges only when all of these hold on its exact head:

- The diff reads as a move ([behaviour neutrality](design.md#behaviour-neutrality-rests-on-tests-and-review)): every moved line that is not dimmed under `--color-moved` is explained in the PR body. The body also lists moved statements no test reaches, which review reads against the old code.
- The policy test passes with the owner in the map's `migratedModules`, which checks [the owner's legacy conditions](design.md#the-check-a-policy-test-with-statement-fingerprints-plus-eslint): a legacy entry naming the owner's tables remains only as a joined read in a module whose own PR comes later, a joined write to another owner's table that moves later, or a listed fragment producer's statement in a module whose own PR comes later, which keeps its legacy entry until that PR moves it into a repository; and the owner's own files keep only carry-overs in its repositories and joined writes whose written table's owner moves later, each under its legacy entry.
- `entries-shrink.cjs` passes against the PR's base.
- The fast tier, `pnpm typecheck`, `pnpm lint` and `pnpm test:policy` pass locally. So do the PG and process files that cover the owner's module, run file by file.
- In CI, the full PG and process tiers pass. Tests are preserved as [the design](design.md#tests-move-with-their-code-into-the-test-kinds-layout) sets out: per-tier names with outcomes equal the base, every collected file maps through the rename map, and sequence-harness tuples under `TEST_PROFILE=ci` are unchanged. The PG and process comparison uses BI-041's tier-baseline workflow dispatched for the exact base and for the exact head, with every shard manifest the Baseline reports job lists on each side verified to name its SHA. Ordinary PR CI tests the merge ref and stays green as a separate gate. PR-I's expected policy-test difference is the one [the design](design.md#tests-move-with-their-code-into-the-test-kinds-layout) lists; product test names and outcomes stay exactly equal.
- No tracked Markdown outside archives cites a removed path.
- An adversarial pass is recorded in `notes.md`: each service function compared with the code it replaced, covering lock order, transaction bounds and savepoints, the connection or pool each statement runs on, the bindings of every moved statement (including parameter arrays outside the literal), intent, send and checkpoint order, and event publication.
- Independent exact-head review finds no blocking problem the PR introduced.

### Standard owner move

Tasks 2–9 each follow these steps for their owner, `O`. Each task's checklist names the owner-specific work.

1. **Inventory.** Run the check to list `O`'s legacy entries, and dispatch the tier-baseline workflow for the exact base. Group `O`'s tables into aggregates, and list every function that holds `O`'s SQL, wherever it sits.
2. **Repositories.** Move each single-owner statement on `O`'s tables, wherever it sits, into `O/<aggregate>.repository.ts`, unchanged; joined statements follow step 5. Name lock functions for the lock they take. Merge exact duplicates only.
3. **Services.** Move `O`'s use cases, including any transaction control in `O`'s files, into `O/<aggregate or workflow>.service.ts`, keeping the order of every call. Split `O/repository.ts` and `O`'s use-case `commands.ts` into services and repositories, then delete them. Pure logic stays in plain modules.
4. **Callers.** Switch other modules' single-owner reads, locks and writes of `O`'s tables to `O`'s services; their joined statements follow step 5. Every task's "switch … to services" step below means this, adding pass-through service functions where needed.
5. **Joined statements, fragments and carry-overs.** Each joined occurrence has one delivery PR: a write's is its written table's owner's PR, and a read's, locking or not, is its consumer's PR. Move the joined occurrences assigned to this PR into `O`'s repositories, and turn each legacy entry into a `joined` entry with its foreign tables, foreign constants, locks and reason. Move `O`'s fragment producers into `O`'s repositories, keeping their `fragments` entries and listed consumers; a producer's legacy entry is removed, and it gets no `joined` entry, even when it names other owners' tables. Move `O`'s single-owner statements on tables whose owners move later into `O`'s repositories unchanged, as carry-overs. Joined occurrences assigned to a later PR stay where they are under their legacy entries, even when they sit in `O`'s files.
6. **Ownership calls.** Move Drizzle declarations whose owner the map changed into `O/schema.ts`.
7. **Tests.** Update imports. Move colocated tests of every kind named after a split module to follow its source. Change no assertion.
8. **Configuration and docs.** Add `O` to the map's `migratedModules`, which ESLint reads. Update `O`'s architecture file, `intake-server/ARCHITECTURE.md` and every tracked document or active plan that cites a moved path.
9. **Verify.** Run the [owner PR gates](#owner-pr-gates). Record merges, uncovered statements and any aggregate subfolder in `notes.md`.

## 1. Rules, ownership map and check

- PR delivery: PR-A.

- Outcome: The rules are written down; every table has a recorded owner; a policy test enforces ownership with a legacy list that can only shrink; and the shrink check keeps the lists from growing. Behaviour evidence stays with the owner PR gates.

- Scope and approach:
  - `intake-server/table-ownership.json` with `owners`, `migratedModules` (empty), `exempt`, `joined` (empty), `fragments`, `functions` and `legacy`.
  - `intake-server/tests/db/table-ownership.policy.test.ts` with in-memory fixture trees, built on the TypeScript compiler API as [the check](design.md#the-check-a-policy-test-with-statement-fingerprints-plus-eslint) describes.
  - The ESLint layer rules in root `eslint.config.mjs`, with an empty `migratedModules` list.
  - `tooling/data-layer/entries-shrink.cjs` with its tooling tests, in the lint workflow for pull requests.
  - A "Services and repositories" section in `intake-server/CODE_GUIDELINES.md`, and a "Data ownership" section in `intake-server/ARCHITECTURE.md` that replaces the old "do not query sibling SQL" sentences with a pointer to the rules and the map.

- Prerequisites: BI-041 PR-B and PR-D merged, so the policy test lands at its final path and the test kit exists (satisfied).

- Acceptance: design sections on the three kinds of file, owners, services, joined statements, fragments, carry-overs, the check and behaviour neutrality; verification rows 1–4.

- TDD approach: the check is new behaviour. Each failure case gets a fixture that fails first (RED), then the implementation makes it pass (GREEN). Each failing case is then mutated away to show the test notices.

- Verification:
  - the policy test with every fixture case and the mutation results;
  - `pnpm test`, `pnpm lint`, `pnpm typecheck` and `pnpm test:tooling`;
  - the legacy list generated from `main` and reviewed.

- Risks and decisions:
  - The ownership calls in the design's candidates table are decided here, each with a reason in the map.

- [x] 1.1 Confirm BI-041 PR-B and PR-D have merged. Rerun the table inventory on the current `main` and update the proposal's counts in this PR if they moved by more than a few percent.

- [x] 1.2 Write `table-ownership.json` `owners` for every live table. The map's keys are `owners`, `migratedModules`, `legacy`, `joined`, `fragments`, `functions` and `exempt`.
  - [x] 1.2.1 Decide each candidate in the design's ownership table and record the reason.
  - [x] 1.2.2 List the exempt statements (archive's dynamic relation lock and any other DDL-only statement on a mapped relation outside its owner; the runner's `CREATE TABLE IF NOT EXISTS schema_migration` is owner-scoped and needs none), each by file and fingerprint with a reason. Confirm that privilege, ownership and catalogue-reference commands, and command-line arguments, are recognised by rule and need no entries.
  - [x] 1.2.3 Inventory SQL fragment producers (exported functions, private functions and module-scope constants) and their consumers into `fragments`, starting from `media/removal.ts` `versionRemovedSql()`, `media/figure-renders.ts` `VIEW_REFERENCED` and `processing/match/held.ts` `attemptNotHeld()`.
  - [x] 1.2.4 Generate and review the `functions` entries: every stored SQL function the application calls, with the relations it reads and writes, from the migrations.

- [x] 1.3 RED: add fixtures and cases for each failure the design lists, plus the cases that must pass, and see each failing case fail against a stub.
  - [x] 1.3.1 An unmapped table, and a mapped table with no migration.
  - [x] 1.3.2 A foreign read, a foreign write and a foreign value import of a table constant.
  - [x] 1.3.3 A value import of another module's `*.repository.ts`.
  - [x] 1.3.4 Stale legacy, joined-read and exempt entries.
  - [x] 1.3.5 Passing cases: a type-only import, a grant in an exempt file, a listed joined read, and an owner's own repository.
  - [x] 1.3.6 Stored function calls: `SELECT f($1)` naming no table is classified by `f`'s entry; a function that writes makes an outer `SELECT` a write, owned by its write target's PR; a call to another owner's tables makes the statement joined; and a called function with no `functions` entry fails.

- [x] 1.4 GREEN: implement the check. Generate the `legacy` list from `main` and confirm the test passes on the real tree.

- [x] 1.5 Mutate each failing fixture's cause away and confirm the case notices. Record the results for the PR body.

- [x] 1.6 Add the ESLint layer rules and fixture-based tooling tests for them; confirm `pnpm lint:readability` passes on the real tree. ESLint now loads the ownership map, so add the map and any new config helper to BI-041's formatting fixture (`tooling/tests/formatting.test.mjs`), keep a missing map an error in the real checkout, and run `pnpm test:formatting`.

- [x] 1.7 Add `entries-shrink.cjs` with tooling tests for an added legacy or exempt fingerprint, a raised count, a second occurrence under an existing joined fingerprint, a new fragment consumer, an unreadable base (fails), a legacy statement moved to another file (allowed), a relocated fragment consumer (allowed), a fragment edge whose consuming statement moves to another function in the same module or to another module (allowed), a module-scope consumer (allowed), and a moved consumer that leaves a copy behind (fails) and a legacy-to-joined move (allowed); wire it into the lint workflow with the PR's base SHA.

- [x] 1.8 Write the guideline and architecture sections, including where new SQL goes before its owner's PR. Search for documents that state the old rule and update them.

- [x] 1.9 Run `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm test:tooling` and `pnpm test:formatting`, and record the results in the PR body.

## 2. `execution` and `operations`

- PR delivery: PR-B.

- Outcome: `execution`'s 35 tables (the map's count), and `operations`' own tables (`history_identity` and `schema_migration`), are reached only through their owners' repositories and services, apart from joined statements, which follow the design's joined rule (`priorDesignation()` stays an `operations` joined read). `operations/designate.service.ts` writes deployment tables through an execution service, and `operations`' joined reads, such as `priorDesignation()` over `target`, `deployment_designation` and `executor_deployment`, sit in an `operations` repository as unchanged joined reads.

- Scope and approach: the [standard owner move](#standard-owner-move) for both `execution` and `operations`, which has no later PR of its own. Both join `migratedModules` in this PR. Consumers of execution tables: `review` (5 files), `operations` (2), and one file each in `processing`, `media` and `dev`.

- Prerequisites: task 1.

- Acceptance: the owner PR gates, which include the legacy conditions for `execution` and `operations`.

- TDD approach: a behaviour-preserving move. The existing PG and process tests are the characterization; the test preservation comparison, the moved-diff reading and the adversarial pass replace RED and GREEN.

- Verification: the owner PR gates.

- Risks and decisions:
  - The executor's deployment gate is deliberately explicit SQL on a narrow connection port. Its statement moves unchanged, and the port stays as narrow as it is.
  - Keep the dedicated writer-lock connection's code path intact.

- [x] 2.1 Inventory `execution`'s legacy entries and SQL, and group its tables into aggregates (deployments, runs and operations, approvals, target claims, sources and history).

- [x] 2.2 Move the statements into repositories and the use cases into services.

- [x] 2.3 Switch the single-owner statements of `operations/designate.service.ts`, `operations/retained-apply.service.ts`, `review`, `processing`, `media` and `dev` to execution services.

- [x] 2.4 Apply the standard move to `operations`: repositories for `history_identity` and `schema_migration`, its joined reads (including `priorDesignation()`) with `joined` entries, and its foreign single-owner statements on later owners' tables as carry-overs.

- [x] 2.5 Update `tests/support/database.ts`'s test-template digest inputs, which hashed `operations/migrate.ts` and `operations/migration-files.ts` by path, to hash the runner and every file its migration SQL and lock helpers move into, including BI-033's shared lock helper if it has landed; run `migrate.integration.test.ts`. If BI-033 lands later, it adds its helper's file to the digest inputs itself, as its plan's task 2.2 says. Whichever PR changes the input list also updates the list in `intake-server/TESTING.md`. Update tests, the map's `migratedModules` (both modules), `src/execution/ARCHITECTURE.md` and cited paths.

- [x] 2.6 Run the owner PR gates and record the adversarial pass in `notes.md`.

## 3. `review` and `operator-review`

- PR delivery: PR-C.

- Outcome: `review`'s tables, including the `manual_transfer_read_*` tables if task 1 moved them, are reached only through review's repositories and services, apart from joined statements, which follow the design's joined rule. `review/repository.ts`, `review/commands.ts` and `operator-review/repository.ts` are replaced.

- Scope and approach: the standard owner move for `review`. `operator-review` owns no tables. Its statements, including the join of `manual_preparation` and `manual_approval` in `operator-review/impact.service.ts`, read only review's tables, so they move whole into review repositories and are called through review services on the existing client. It gets a repository of its own only if PR-C's inventory finds a statement that spans several owners. The existing `capture-boundaries` audit, which stops `capture` from importing `operator-review`, keeps passing with the new file names.

- Prerequisites: task 2.

- Acceptance: the owner PR gates, which include the legacy conditions for `review`.

- TDD approach: as task 2.

- Verification: the owner PR gates, plus `capture-boundaries.policy.test.ts`.

- Risks and decisions: preparation and approval bind exact bytes and digests. The statements that read and write them move unchanged, and review checks that no projection moved between a read and its digest.

- Limit from PR-B: `review/part-attachments.service.ts`'s `manual_transfer_read_result` insert decides inline whether to keep the response body (64 KiB) or only its digest and size. When it moves into Review's repository, the service passes `journalResponse(responseBytes)` from `execution/journal-response.ts`, as execution's journals now do.

- [x] 3.1 Inventory `review`'s and `operator-review`'s SQL and group review's tables (preparations, approvals, match validation, transfer reads, review facts).

- [x] 3.2 Move the statements into repositories and the use cases into services, replacing `review/repository.ts` and `review/commands.ts`.

- [x] 3.3 Replace `operator-review/repository.ts` with services that call review services, moving its single-owner statements into review repositories.

- [x] 3.4 Switch `header`'s and `processing`'s single-owner reads of review tables to review services.

- [x] 3.5 Update tests, including the files BI-041's PR-F split out of `pg/stage-outputs.test.ts` (now `tests/processing/stage-outputs-*.integration.test.ts`) or their shared helper (`tests/support/stage-outputs.ts`), the map's `migratedModules` and cited paths. `capture-boundaries.policy.test.ts` needs no change here: its operator-review cases match the module name, whatever the file suffix.

- [x] 3.6 Run the owner PR gates and record the adversarial pass in `notes.md`.

## 4. `capture`

- PR delivery: PR-D.

- Outcome: `capture/repository.ts` (1,994 lines, 33 functions) is replaced by capture services and repositories, and the single-owner capture SQL in `processing` (16 files), `agents` (15), `media` (6), `review` (2), `records` (1) and `live` (1) is reached through capture services. Joined reads of capture tables, such as the media worker's claim, move in their consumers' PRs.

- Scope and approach: the standard owner move for `capture`. Likely aggregates are batches, subjects and Parts, lots, observations, selections, and revisions and publications. The caller-facing lock functions (`lockCaptureForEdit`, `lockCaptureForInputs`, `lockCaptureForInputSettlement`, `lockCaptureForAgentWrite`, `lockCaptureForOperatorCommand`) keep their names and become **service** functions, because they do more than lock: `lockCaptureForEdit` checks revisions, validates the edit and returns a scope that calls `appendEvent`. Only their SQL and row-lock primitives move into repositories; the private `lockCaptureSubjectHeads` row-lock query is one of those primitives. Review compares each one's call, refusal and publication order with the old code.

- Prerequisites: task 3; BI-041 PR-F merged.

- Acceptance: the owner PR gates, which include the legacy conditions for `capture`; `capture/repository.ts` is gone.

- TDD approach: as task 2.

- Verification: the owner PR gates. The 32 test files that import `capture/repository.ts` move their imports.

- Risks and decisions:
  - The Examine writer role's database guards depend on which statements run under `agent_writer`. The statements move unchanged, and the role used by each call site stays the same.
  - Revision checks (412 and 409) are service decisions; they must stay before the write they guard.

- [x] 4.1 Inventory capture's SQL across all modules and group its tables into aggregates.

- [x] 4.2 Move the statements and row-lock primitives into repositories, keeping the caller-facing lock functions as services with their names.

- [x] 4.3 Move the 33 functions' use cases into services, and delete `capture/repository.ts`.

- [x] 4.4 Switch the single-owner statements of `processing`, `agents`, `media`, `review`, `records` and `live` to capture services.

- [x] 4.5 Update tests, the map's `migratedModules` and cited paths. Retarget `capture-boundaries.policy.test.ts`, which reads `capture/repository.ts` from disk, to scan every `*.service.ts` and `*.repository.ts` file under `capture/`, recursively, so an aggregate subfolder is included. Assert that the scan covers both the file holding the record-edit dispatch (today the `record` branch of `applyLockedCaptureEdit`) and the file holding its handler (today's `applyRecordEdit`), if the split separates them. Keep its case names and forbidden-import check, and assert both that the file set is nonempty and that the parsed imports are nonempty, so the split does not narrow the audit.

- [x] 4.6 Run the owner PR gates and record the adversarial pass in `notes.md`.

## 5. `media`

- PR delivery: PR-E.

- Outcome: `media`'s 27 tables, including `processing_figure_render` and `processing_figure_blob_release`, which task 1 moved to it, are reached, for single-owner statements, through media repositories and services. `media/commands.ts` is split: its caller-facing functions stay services, because `lockMediaBatch` checks capture authority and refuses archived batches and revision conflicts, while their SQL and lock primitives (the revision lock and advance, and the advisory lock) move into repositories. The revision lock that Review takes (`review/approve-preparation.service.ts`) keeps a thin service entry point. `media/repository.ts` is replaced.

- Scope and approach: the standard owner move for `media`. Consumers: `processing` (8 files), `agents` (7), `review` (5), `capture` (2) and `operations` (1).

- Prerequisites: task 4.

- Acceptance: the owner PR gates, which include the legacy conditions for `media`.

- TDD approach: as task 2.

- Verification: the owner PR gates, including the media PG files that `scripts/run-media-pg.cjs` names.

- Risks and decisions: the media revision and blob-digest locks sit in the middle of the global lock order. Their call order in each service is compared with the old code.

- [x] 5.1 Inventory media's SQL across all modules and group its tables (versions, blobs, previews and renders, image selections, commands).

- [x] 5.2 Move the statements and lock primitives into repositories, keeping `media/commands.ts`'s caller-facing functions as services and comparing their call, refusal and order with the old code.

- [x] 5.3 Move the use cases into services, and delete `media/repository.ts` and `media/commands.ts`.

- [x] 5.4 Switch consumers' single-owner statements to media services.

- [x] 5.5 Update tests, the map's `migratedModules` and cited paths.

- [x] 5.6 Confirm `media/local-dispatcher-main.ts`'s SQLite lock is unchanged, and that `media/figure-render-consumer.ts` stays a channel adapter with its listen, unsubscribe-and-release and discard paths unchanged. The `pg_notify` sent inside `media/figure-renders.ts`'s transaction becomes a repository primitive called at the same point, on the caller's client. Run the owner PR gates and record the adversarial pass in `notes.md`.

## 6. `processing` without `match`

- PR delivery: PR-F.

- Outcome: `processing`'s tables outside `match` are reached, for single-owner statements, through processing repositories and services. `agents`' single-owner writes to processing tables (`handlers.ts`, `question-dedupe.ts`, `lot-delivery.ts`, `group-turn.ts`) go through processing services, and their joined writes to processing tables, such as the `processing_proposal_match` insert that calls `processing_match_binding()`, move into processing repositories in this PR as the written table's owner.

- Scope and approach:
  - The standard owner move for `processing`, outside `processing/match`.
  - Likely aggregates: jobs, attempts, questions, proposals, messages, inputs and currentness.
  - `processing/currentness.ts` (about 53 statements) becomes `currentness.service.ts` over repositories, with its joined reads of capture and agent tables listed.
  - `processing/commands.ts` splits into `jobs.service.ts`, which keeps its decisions and transaction control, and job repositories for its SQL.

- Prerequisites: task 5.

- Acceptance: the owner PR gates, which include the legacy conditions for `processing` outside `match`.

- TDD approach: as task 2.

- Verification:
  - the owner PR gates;
  - the split `synthetic-lead` tests from BI-041 PR-F, which exercise the agent tool writes;
  - the PG stage-outputs tests.

- Risks and decisions:
  - Agent tool writes run under the Examine writer role and its guards. Each service call keeps the role and the statement.
  - If the pass-through functions for agents' writes make up most of a service, record it in `notes.md`.

- [x] 6.1 Inventory processing's SQL outside `match`, across all modules, and group its tables.

- [x] 6.2 Move the statements into repositories.

- [x] 6.3 Move the use cases into services, including `currentness.ts`, `commands.ts` and `repository.ts`, and delete the old files.

- [x] 6.4 Switch the single-owner statements in `agents` (writes and reads) and in `media`, `records`, `review`, `header` and `capture` (reads) to processing services.

- [x] 6.5 List processing's joined reads, with reasons.

- [x] 6.6 Update tests, the map's `migratedModules`, `src/processing/ARCHITECTURE.md` and cited paths.

- [x] 6.7 Run the owner PR gates and record the adversarial pass in `notes.md`.

## 7. `processing/match`

- PR delivery: PR-G.

- Outcome: the `match` tables are reached, for single-owner statements, through match repositories and services under `processing/match`, and `match/commands.ts` is replaced by `match.service.ts` or aggregate services.

- Scope and approach: the standard owner move for the tables declared in `processing/match/schema.ts`. Match's joined reads of capture and agent tables move into match repositories (`local-reads`, `attempt-modes`, `match`, `identity-work`, `outcomes`, `searches` and `stage-work`) and are listed under `joined`. `held.ts` becomes `held.repository.ts`, which holds only fragment producers. The fragment producers keep their `fragments` entries: `held.repository.ts`'s `matchHolds()` and `attemptNotHeld()`, and `MATCH_ITEMS` in `attempt-modes.repository.ts`, whose two consumers sit in the same file. `selectPendingMatchItems` there stays under `legacy` as agents' carry-over until PR-H.

- Prerequisites: task 6.

- Acceptance: the owner PR gates, which include the legacy conditions for `match`.

- TDD approach: as task 2.

- Verification: the owner PR gates. The Match validation journal (intents and results bound into the preparation seal) is covered by the review PG tests.

- Risks and decisions: Match searches run outside locks. Validation reads the lot's standing under its locks, reruns the remote reads between transactions, then rechecks the pins under locks before publication or approval. Those phases must stay exactly where they are.

- [x] 7.1 Inventory match's SQL and group its tables.

- [x] 7.2 Move the statements into repositories, and the use cases into services, deleting `match/commands.ts`.

- [x] 7.3 Switch the single-owner statements of `review`'s match-gate callers and other consumers to match services.

- [x] 7.4 Update tests, the map's `migratedModules` and cited paths.

- [x] 7.5 Run the owner PR gates and record the adversarial pass in `notes.md`.

## 8. `agents`

- PR delivery: PR-H.

- Outcome: `agents`' 20 tables (the map's count) are reached, for single-owner statements, through agent repositories and services, and `processing`'s single-owner reads and writes of agent tables go through agent services. Its joined reads of agent tables moved in PR-F. `agents/tools/handlers.ts` holds no SQL.

- Scope and approach: the standard owner move for `agents`. Consumers: `processing` (16 files, including the `agent_session` writes in `attempts.ts` and `session-attempts.ts`), `header` (2) and one file each in `media`, `capture` and `operations`. The agent model catalogue's `store.ts` is split, not renamed: `observeCatalogGeneration()` opens a transaction and `publishCatalogRead()` locks the row, checks the sign-in fence and decides whether to publish or discard, so those stay in `model-catalog.service.ts`, and only their SQL primitives move into `model-catalog.repository.ts`. PR-H's adversarial pass names the lock-then-fence-then-publish order.

- Prerequisites: task 7.

- Acceptance: the owner PR gates, which include the legacy conditions for `agents`.

- TDD approach: as task 2.

- Verification:
  - the owner PR gates, including the process tier's agent session tests;
  - the real-VM tests are not needed, because no guest-facing code changes.

- Risks and decisions:
  - The supervisor fence and held-capacity writes depend on the order of their locks. Each moved call is compared.
  - Raw output storage has its own bounds from BI-029. Those statements move unchanged.
  - Left by PR-F for this PR: the carry-overs `insertJobSession` and `insertLineageSession` in `processing/attempts.repository.ts` write `'queued'`, so the agents service passes it instead; `session-execution.ts` builds `workerRunsColumn` over `processing_attempt.profile_id` inline, which moves to processing's `attemptProfileIn`/`attemptProfileNotIn` as `queuedAhead` does; and `agents/tools/brief-read.ts` takes the brief-view advisory lock inline, which becomes a named lock function.

- [x] 8.1 Inventory agents' SQL across all modules and group its tables (sessions and lineage, inbox, cursors and acks, outbox, slots and pauses, settings, raw output, failures, model catalogue).

- [x] 8.2 Move the statements into repositories and the use cases into services.

- [x] 8.3 Switch the single-owner statements of `processing`, `header`, `media`, `capture` and `operations` to agent services.

- [x] 8.4 List agents' joined reads, with reasons.

- [x] 8.5 Update tests, the map's `migratedModules`, `src/agents/ARCHITECTURE.md`, `docs/agent-sessions.md` and cited paths.

- [x] 8.6 Confirm `agents/shared-vm/claude-credential.ts`'s SQLite store is unchanged, and that `agents/provider-status-channel.ts` and `agents/credential-command-channel.ts` stay channel adapters, checked as the design's [channel adapter list](design.md#three-kinds-of-file-named-by-suffix) describes for each. Run the owner PR gates and record the adversarial pass in `notes.md`.

## 9. `db`, `research`, modules without tables, final enforcement

- PR delivery: PR-I.

- Outcome:
  - Every table is reached only through its owner's repositories or a permanent exception the design keeps (joined reads and writes, fragment edges, and rule-based exemptions), and no legacy allowance remains.
  - The legacy list is empty and removed from the map format.
  - ESLint covers every module.

- Scope and approach:
  - `db`'s shared tables get `db/*.repository.ts` files: commands, outbox, streams and events, idempotency, targets. `db/authority.ts` keeps its API and calls them.
  - `research` gets a repository for its one table.
  - Every remaining module that reaches the intake PostgreSQL database moves its reads to owners' services or its own joined-read repository, and its transaction control into a service: `header`, `inbox` (whose projections run `SET TRANSACTION` snapshots), `attention`, `records`, `live`, `workers`, `dev` and the root `main.ts`. The list comes from a search for database use and transaction control across `src`, which PR-I reruns; any module it finds that is not owned by an earlier task joins this PR.

- Prerequisites: task 8.

- Acceptance:
  - the owner PR gates;
  - the policy test fails if a `legacy` key reappears;
  - every retained negative fixture still fails as designed, and the retired legacy cases are listed in the PR body.

- TDD approach: as task 2 for the moves. For the map format change, add a fixture with a `legacy` key and see it fail first.

- Verification:
  - the owner PR gates;
  - the map has no `legacy` key, and the guidelines no longer describe legacy allowances. The rejection fixture and `entries-shrink.cjs` still mention it, on purpose.

- Risks and decisions: `db/authority.ts` holds the advisory lock and stream-head allocation, which the architecture keeps as explicit SQL. The SQL stays explicit inside `db` repositories, and the lock order does not change.

- Limit from PR-B: `execution/runs.repository.ts` `insertApplyCommand` is a carry-over on `db`'s `commands`, so its fingerprint is pinned until this PR, and it still derives the workflow ID `stock:${runId}`, which `authority.service.ts` checks too. When `db`'s repository takes the insert, the calling service passes the ID from one helper that both use, and the command's `kind` (`apply`) and `queueName` (`bench-apply`), which the statement also writes as literals.

- Limit from PR-C: `review/dispatches.repository.ts` `insertRecoveryCommand` is the same kind of carry-over: it derives the workflow ID `manual-recovery:${dispatchId}`, which `review/runner.service.ts` checks too. When `db`'s repository takes the insert, `review/run-commands.service.ts` passes the ID in, with the `kind` (`recover`) and `queueName` (`bench-apply`) the statement writes as literals.

- Limit from PR-C: `operations/targets.repository.ts`'s designation update is a carry-over on `db`'s `target` and writes the profile `'designated-inventree'` as a literal. When `db`'s repository takes it, `operations/designate.service.ts` passes the profile.

- Policy check: add the written-values rule to the policy test. Every value a repository writes through `values()`, `set()` or an `INSERT`/`UPDATE` comes from a parameter or a storage mapping of one; literals and arithmetic in written values fail, while the storage shapes the guidelines allow (predicate literals, `NULL` clears, generated row IDs, `now()` timestamps, `coalesce(<parameter>, <column>)` partial updates, an atomic `+ 1` on the row's own version or revision column, `LIMIT 1`) pass; a `+ 1` on any other value, such as PR-C's approval round, fails. This makes PR-C's literal sweep (see `notes.md`, PR-C round 3) a CI check.

- [x] 9.1 Inventory the remaining legacy entries.

- [x] 9.2 Move `db`'s and `research`'s statements into repositories, with `db/authority.ts` calling them.

- [x] 9.3 Move the remaining modules' reads to owner services or listed joined-read repositories, and their transaction control into services, with the snapshot, connection and call order recorded in the adversarial pass. Rerun the search for database use and transaction control and confirm every module is covered. The two SQLite stores the design names are out of scope.

- [x] 9.4 RED: add the `legacy`-key fixture and see it fail. Then GREEN: remove `legacy` from the map and the check, and retire the policy cases that exercise legacy rules, listing each in the PR body.

- [x] 9.5 Turn ESLint on for every module, add its rule restricting other modules' table imports to the files and names that `joined` and `fragments` producer entries give, and update the guideline section to drop the migration-period instructions.

- [x] 9.6 Run the owner PR gates and record the adversarial pass in `notes.md`.

## 10. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every `tasks.md` box is checked, the change is archived, and the index links to the archived path. The change is fully archived only after this pull request has merged into `main` and the worktrees and local branches used by the change have been removed.

- Prerequisites: tasks 1–9 complete and every other PR merged.

- Verification:
  - `pnpm openspec:overlap --change bi-052-intake-services-and-repositories`;
  - strict validation of the change;
  - no unchecked box left in `tasks.md`;
  - after this pull request merges into `main`, the change's worktrees and local branches are removed and the change is fully archived.

- [x] 10.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask Mitch how to handle it.

- [x] 10.2 Remove the transitional `entries-shrink.cjs`, its lint step and its tests. With it gone, share the SQL that PR-H had to repeat because a shared helper counted as a new fragment producer: the lane conditions in `agents/session/group-lanes.repository.ts` (including the not-withdrawn predicate, `deliverableInboxItem`) and the `match`-item filter in `agents/tools/inbox.repository.ts`, and remove their `TODO(task 10.2)` comments. Run `pnpm test:tooling` and the lint workflow's checks. Removing it fixes the extraction-allowance known issues #874, #875 and #876, so PR-Z's body closes them and removes their TODOs with the file.

- [x] 10.3 Run `pnpm openspec:overlap --change bi-052-intake-services-and-repositories`. The change declares `skip_specs: true`, so there is nothing to sync.

- [x] 10.4 Record the final open items in `notes.md`, including the design's follow-ups with the item that owns each. Archive the change and update BI-052's link and status.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Each PR's body records:

- the reviewed head SHA;
- the test preservation comparison per tier, the explained non-dimmed moved lines, statements no test reaches, and the list of merged duplicates;
- the old-to-new function map;
- CI results.

Evidence goes in the PR body, collapsed when there are three or more items, never in the change directory.

BI-052 stays Planned until PR-A merges, In progress while PR-B to PR-I are open, and Done only after PR-I has merged and PR-Z has archived the change.
