# Design assessment

## Context and grounding

The [proposal](proposal.md) gives the measurements. In short: 180 of the intake server's 466 source files touch some of its 170 tables. Five modules have a `repository.ts` that mixes use cases with SQL, and the rest keep SQL inside logic files. About a quarter of the raw SQL statements join tables of more than one owner. `agents` and `processing` read and write each other's tables in both directions.

The relevant rules already exist, but nothing checks them:

- [`intake-server/ARCHITECTURE.md`](../../../intake-server/ARCHITECTURE.md) says modules coordinate "rather than query each other's SQL internals", sets one global lock order, and keeps authority SQL (advisory locks, stream heads, grants, the dependency-closure CTE) explicit.
- [`intake-server/CODE_GUIDELINES.md`](../../../intake-server/CODE_GUIDELINES.md) requires that "transactions should show ordered steps with named results, including authorization, locks, committed intent, send and checkpoint".
- `db/database.ts` gives every query the caller's client, with no nested transaction or retry.

This change adds no runtime behaviour. Its complexity is in the size of the move, the code it shares with in-flight changes, and proving that nothing changed. The design therefore concentrates on rules simple enough to check by machine, and on delivering the work one table owner at a time.

## Goals and constraints

- Every statement on a table lives in its owner's `*.repository.ts` files, or in a listed exception. A policy test enforces this.
- Use cases live in `*.service.ts` files, and other modules reach an owner's data only through those services.
- **Behaviour neutrality.** Statement text, results, locks, transaction boundaries and statement order are unchanged. The [non-goals](proposal.md#scope-and-non-goals) list what is out.
- The lock order and the "intent, send, checkpoint" sequence stay readable in the service that runs them.
- Tests move once, into the [test-kinds layout](../test-kinds-and-test-kit/design.md#intake-server-layout-kind-then-tier-then-source-area), and every tier keeps the same tests.
- Each PR is reviewable as a mechanical move, and conflicts with in-flight work stay short.

## Decisions and alternatives

### Three kinds of file, named by suffix

| File | May | May not | Named |
| --- | --- | --- | --- |
| `<aggregate>.repository.ts` | Run statements on its own module's tables, as functions that take the caller's `client` and return rows. Lock rows, but only in a function named for the lock it takes (`lockBatch`, `lockLotsInOrder`). Map rows to row types, with bigint revisions as decimal strings where they are today. | Open or end a transaction. Call `appendEvent`, idempotency or other `db/authority.ts` functions. Validate input, make domain decisions or build contract DTOs. Import any service or route. | After the aggregate root whose tables it holds: `lots.repository.ts` holds `capture_lot`, `capture_lot_retirement` and `capture_lot_lineage` |
| `<aggregate or workflow>.service.ts` | Run a use case: open the transaction or take the caller's, call repository functions in a visible order, validate, decide, publish events, return DTOs. Call other modules' services. | Contain SQL text or import Drizzle table values. | After its aggregate (`lots.service.ts`), or after its workflow where the use case spans aggregates (`currentness.service.ts`, `examine-trigger.service.ts`) |
| Plain module | Pure logic: planners, projections, policy, parsing, constants. | Touch the database. | As today (`stock-details.ts`, `policy.ts`) |

`routes.ts`, workers' `*-main.ts` and the HTTP and channel modules keep their names and call services.

Repositories are modules of functions, not classes. Callers pass the client, as `db/database.ts` requires, so the transaction a statement runs in stays visible at the call site.

**One aggregate per repository.** Tables that change together share a file: `processing_question` and its basis, replacement and figure tables go in `questions.repository.ts`. The guideline is 5–15 functions a file. A file over about 20 functions or 400 lines splits by sub-aggregate, for example `jobs.repository.ts` and `attempts.repository.ts`. This is a reading aid, not a checked limit.

**Exact duplicates merge; near-duplicates do not.** Two statements merge into one repository function only when their text and parameter order are identical after whitespace is normalised. Every merge is listed in the PR body. Statements that differ in any clause stay separate, even when they look interchangeable, and are listed in `notes.md` as candidates for a later change.

Rejected:

- **Keeping `repository.ts` as the use-case file, with data access in `queries/` folders.** It keeps a name that means the opposite of its common use. Mitch chose the full convention on 2026-12-11.
- **Repository classes with injected clients.** These add construction and dependency-injection code for no gain over functions that take the client, and they hide which transaction a call uses.
- **One repository per table.** This splits tables that always change together and multiplies files.

### Every table has one owner, recorded in a map

`intake-server/table-ownership.json` names the owner of every table the migrations create and do not later drop. An owner is a top-level `src` directory, or a sub-area with its own `schema.ts`. Today the only such sub-area is `processing/match`, which owns the tables its `schema.ts` declares. To every other module, including the rest of `processing`, it is a separate module. Other subfolders, such as `agents/session`, belong to their top-level module. The shared tables (`command`, `outbox`, `idempotency_record`, `ui_stream`, `ui_event`, `target`, `operator` and `target_context`) belong to `db`.

The starting point is where the Drizzle table is declared, then the name prefix. The rule for the final map is: **a table's owner is the module whose code decides what is written to it.** Where those differ today, PR-A decides each case and records the reason in the map. If the owner changes, the Drizzle declaration moves to the owner's `schema.ts` in that owner's PR. The table name never changes, because that would need a migration.

The candidates found on 2026-12-11 are tables that are never written by their declared owner:

| Table | Declared or prefixed owner | Written by | Read by |
| --- | --- | --- | --- |
| `manual_transfer_read_intent`, `manual_transfer_read_result` | execution | review | review |
| `processing_question_basis`, `processing_group_control_cursor` | processing | agents | agents |
| `processing_question_replacement`, `processing_question_figure`, `processing_proposal_image`, `processing_proposal_match` | processing | agents | agents, processing, media, records, review |
| `processing_figure_render`, `processing_figure_blob_release` | processing | media | media, processing |
| `agent_session_lineage` | agents | processing | agents, processing |
| `executor_deployment`, `deployment_designation` | execution | operations | execution, operations, review, dev |

Recommendations for PR-A to confirm:

- **Move** the two `manual_transfer_read_*` tables to `review`, which alone uses them.
- **Keep the `processing_*` tables with `processing`.** They are processing's records of questions and proposals; agents write them as the producer, through processing's services.
- **Move `processing_question_basis` and `processing_group_control_cursor`** only if reading their writers shows they are agent bookkeeping rather than processing records.
- **Keep the deployment tables with `execution`.** `operations/designate.ts` is a trusted command; it calls an execution service.

The map's test fails when a migration adds a table the map does not name, or when the map names a table no migration creates. This is the same idea as BI-033's unclassified-object test for grants, applied to ownership.

### Other modules use the owner's services

This is the strict rule. The proposal records it as Mitch's to confirm.

- A module imports another module's `*.service.ts` files, never its `*.repository.ts` files, and never a Drizzle table value from its `schema.ts`. Type-only imports of row types are allowed.
- A read that another module needs becomes a service function on the owner, even when it only passes the call to a repository function. A lock another module must take, such as `processing` taking capture's input locks, becomes a service function named for the lock, so the caller's lock order stays visible.
- Every write goes through the owner's services. `agents/tools/handlers.ts` calls processing service functions to record attempts, messages, proposals and questions; it no longer inserts into `processing_*` tables itself.
- **Exception 1: `db` repositories are shared.** Its tables are infrastructure every module uses (commands, outbox, events, idempotency), and `db/authority.ts` already acts as their service. Any module may import `#/db/*.repository.ts` and `#/db/authority.ts`.
- **Exception 2: joined reads** (next section).

Rejected: **letting other modules call an owner's read-only repository functions.** It avoids thin pass-through services, but a repository file holds reads, writes and locks together, so an import rule cannot tell an allowed read from a forbidden write. Splitting each repository into read and write files would double the file count to keep that option. If Mitch prefers it, the change is local to this section and to the check's import rule.

### Joined statements stay whole, in the consumer's repository

A statement that names tables of several owners cannot be split without changing what it reads together and what it locks. So:

- A **read** that joins several owners' tables goes in a repository of the module that runs it (the consumer), and is listed in the map's `joinedReads` with its file, its foreign tables and a one-line reason. The owner of every foreign table is named, so a schema change to one of those tables can find every joined read that uses it.
- A **write** goes in the written table's owner's repository. If its `SELECT` part reads another owner's tables, as in `INSERT … SELECT`, it is listed in `joinedReads` under the writer's repository. There are 6 such statements today.
- A module with no tables of its own (`header`, `records`, `live`, `operator-review`, `workers`) may have a repository holding only listed joined reads.

Rejected:

- **Publishing read-only views per owner.** This changes what the database runs, needs migrations, and is a design change, not a refactor.
- **Putting a joined read in the repository of whichever table appears first.** That spreads one module's query across another module's file and makes the owner responsible for a consumer's query.

### The check: a policy test with a shrinking legacy list, plus ESLint

The check is a policy test, `tests/policy/local/db/table-ownership.test.ts`, which `test:policy` and the fast tier run. It reads the map and the migrations, and parses every non-test file in `intake-server/src` with the TypeScript compiler API, as `capture-boundaries.test.ts` does. It finds:

- **Drizzle use.** A value import of a table constant from any `schema.ts` resolves to that table. Type-only imports are ignored.
- **SQL text.** Every string and template literal is scanned for an uppercase SQL keyword (`FROM`, `JOIN`, `INTO`, `UPDATE`, `DELETE FROM`, `INSERT INTO`, `TABLE`, `LOCK TABLE`) followed by a mapped table name, with or without `public.`. A further `public.<table>` anywhere in a literal also counts, so grants and casts are seen. `INSERT`, `UPDATE`, `DELETE` and `LOCK` count as writes; everything else counts as reads.

The test **fails** when:

- a migration creates a table the map does not name, or the map names one no migration creates;
- a reference sits outside the owner's `*.repository.ts` and `schema.ts` files, and matches no joined read, legacy entry or exempt path;
- a value import of another module's `*.repository.ts` file, or of a Drizzle table value from another module's `schema.ts`, sits outside that module;
- **a legacy, joined-read or exempt entry matches nothing.** So the lists stay exact and can only shrink.

The test **passes** when every reference falls into one of those categories. Each failure names the file, the table, its owner and whether the access is a read or a write.

**The legacy list** is generated in PR-A from today's code: one entry per file, table and access, marked `joined` when the statement names tables of more than one owner. After owner `O`'s PR:

- no legacy entry names one of `O`'s tables, except a `joined` entry in a module whose own PR comes later;
- no legacy entry names a file in `O`, except a single-owner read of a table whose owner's PR comes later.

The test checks both conditions for every module in ESLint's `migratedModules` list, so a PR cannot claim a module it has not finished. The last delivery PR checks that the list is empty and then removes it. New code cannot add legacy entries. A branch that adds SQL for a table before its owner's PR puts the statement in a `*.repository.ts` file of the owner, creating it if needed; the guidelines say so.

**Exempt paths** are files whose job is to name tables without querying them: the per-area `grants.ts` files, BI-033's grant matrix module once it exists, the development setup scripts that grant, the migration runner, and the archive and restore tooling. PR-A lists each with a reason. An exempt file may still not hold queries for another owner's data: an exempt entry covers grant and DDL statements only, and the test checks the matched keyword.

**Known gaps:**

- The scan covers `intake-server/src`. Tests and the standalone `scripts/*.cjs` setup tools may name any table: tests set up and inspect state, and the scripts provision grants.
- SQL built from fragments, or a table name held in a variable or passed to `sql.identifier`, is not seen.
- A literal that only mentions a table in prose with an uppercase keyword before it would be a false positive. It is fixed by rewording or by an exempt entry with a reason.

Reviewers check the gaps; the test documents them in its header.

**ESLint** (root `eslint.config.mjs`, run by `pnpm lint:readability`) gives editor feedback for the import rules. It uses `@typescript-eslint/no-restricted-imports` with `allowTypeImports`:

- Files matching `src/**/*.repository.ts` may not import `transaction` from `#/db/database.ts`, anything from `#/db/authority.ts` apart from its types, any `*.service.ts` file, or any `routes.ts`.
- For each module in a `migratedModules` list, files outside that module may not import its `*.repository.ts` files. Within that module, only `*.repository.ts` files may import table values from its `schema.ts`. Flat config replaces a rule's options rather than merging them, so the config builds one rule entry per module from the list.

The list grows by one module per owner PR, so ESLint never fails code that has not moved yet. The policy test is the gate; ESLint is feedback only.

Rejected:

- **A report-only check until the end.** Months of in-flight work would add new violations that the last PR would have to chase.
- **ESLint alone.** It cannot see SQL text.
- **dependency-cruiser.** This is covered in the proposal's reuse assessment.

### SQL is moved, not rewritten, and a script proves it

`tooling/data-layer/sql-inventory.cjs` lists, for `intake-server/src` at a given commit:

- every raw SQL literal, with whitespace collapsed and each interpolation replaced by a placeholder, with its count;
- the count of Drizzle builder calls per table constant (`insert`, `update`, `delete`, `from` and the joins).

Each owner PR runs it on its exact base and head. The PR body shows that both lists are equal, apart from the listed exact-duplicate merges. Reviewers read the moves with `git diff --color-moved=dimmed-zebra`. The script is transitional: the last delivery PR deletes it, as BI-041 deletes its move script.

Statement order inside a transaction cannot be proved by a script. Each owner PR's adversarial pass and review compare every service function with the code it replaced, checking:

- the lock calls and their order;
- where the transaction opens and closes;
- the order of intent, send and checkpoint;
- where events are published.

### One PR per table owner, in dependency order

Each owner PR moves **every** statement on that owner's tables, wherever it sits today. It creates the owner's repositories and services, splits or removes its `repository.ts` and `commands.ts`, and switches every caller in other modules to its services. It also moves the joined reads that this module runs into its own repositories. This way, each table's SQL is gathered in one PR, and the legacy entries for that owner reach zero in that PR.

The alternative, one PR per consuming module, would touch each table's SQL in several PRs and leave owners half-migrated between them.

Order (the [tasks](tasks.md) give the PR map):

1. **Rules, map and check** (PR-A).
2. **`execution` with `operations`' writes to it, and `operations`' own table** (PR-B). No `agents` code reads or writes these tables.
3. **`review` and `operator-review`** (PR-C). No `agents` code involved.
4. After BI-041 PR-F has merged, which splits the `agents` and stage-output tests:
   - **`capture`** (PR-D). It is the largest single file, and `processing`, `agents` and `media` read its tables.
   - **`media`** (PR-E).
   - **`processing`**, meaning every file outside `processing/match` (PR-F).
   - **`processing/match`**, a separate owner (PR-G).
   - **`agents`** (PR-H).
5. **`db`, `research`, the modules without tables, ESLint for every module, and an empty legacy list** (PR-I).

Each PR runs after its predecessors because consumers call services that earlier PRs created. Where two owners read each other's tables, as `agents` and `processing` do, the first of them to move calls the other's existing functions until the other's PR replaces them.

### Tests move with their code, into the test-kinds layout

The change adds no product tests and changes no assertion.

- A unit test named after a module that is split or renamed moves to follow its source. For example, a test of `capture/repository.ts` validation that becomes `capture/lots.service.ts` goes to `tests/unit/local/capture/lots.service.test.ts`.
- Integration and functional tests are named after a seam or feature, so they keep their names and change only imports.
- A test that calls a function now split across a service and a repository calls the service, which does what the old function did.
- The placement check from BI-041 rejects any test file placed under the wrong kind.

BI-041's rule that every SQL seam has a real integration test is met by the existing PG tests that call the services. No test per repository function is added. Where a moved statement has no test that reaches it, the PR's notes list it.

## State, authority and failure behavior

No persisted state, contract, migration, grant or runtime effect changes, so no state table is needed.

The invariants the refactor must keep:

| Invariant | Owner today | How the change keeps it |
| --- | --- | --- |
| The global lock order in `ARCHITECTURE.md` | Each transaction's code | Lock statements become named repository functions. The service calls them in the same order. Review compares orders. |
| One transaction per use case; callers pass the client | `db/database.ts`, the use-case functions | Services open or receive the same transaction. Repositories cannot import `transaction` (ESLint) and take the client as an argument. |
| Commit-ordered events and payload-bound idempotency | `db/authority.ts` | Unchanged. Services call it; repositories may not. |
| Statement text and parameters | Each statement | Moved byte for byte apart from indentation. `sql-inventory.cjs` compares the lists. |
| Restricted roles and grants | Per-area `grants.ts`, later BI-033's matrix | Not touched. Grant code is exempt from the check. |

One new failure mode is a runtime import cycle between services: for example `processing` services importing `agents` services, which import `processing` services. ES module cycles between modules that only export functions work. A cycle breaks only when a module runs code at import time that uses the other side. The guidelines already forbid imports that start work. Each PR runs the fast tier and starts the server in the process tier, which loads every module.

## Verification strategy

| Outcome or risk | Check | What it establishes |
| --- | --- | --- |
| Every table has one owner | The policy test's map-versus-migrations case | A new table cannot land without an owner |
| SQL only in owners' repositories | The policy test, with fixture files for each failure case: a foreign read, a foreign write, an unmapped table, a stale legacy entry, a stale joined-read entry, a type-only import (passes) and a grant in an exempt file (passes). Each failing case is checked by a mutation that removes it and sees the test pass. | The check fails for the cases it claims, and only those |
| Layer import rules | ESLint on fixtures in the tooling tests, plus `pnpm lint:readability` on the real tree | Editor feedback matches the gate |
| Behaviour unchanged | `sql-inventory.cjs` on base and head; the fast tier, `pnpm typecheck` and `pnpm lint` locally; the PG and process files that cover the moved module locally; the full PG and process tiers in CI. Per-tier test-name lists match the base, with the PG and process lists taken from BI-041's tier-baseline workflow run on the exact base. | The same statements run and the same tests pass. The tiers exercise the real transactions. |
| Lock and transaction order | The adversarial pass and independent review of each owner PR, comparing each service function with the code it replaced | Reviewed equivalence; no machine proof |
| Docs match the code | A search for every moved path across tracked Markdown, outside archives, with no stale match | No document points at a removed file |

Limits:

- The check is a static scan with the gaps listed above.
- Process tiers prove that the server starts and runs its workers, not that every service's ordering is unchanged.
- No real-VM or real-inventory run is needed: the change moves no code on those boundaries apart from imports.

## Migration, rollout and recovery

There are no runtime effects, migrations or deployment steps.

- **Rollout.** PRs merge in the order above. Each can be reverted on its own until a later PR builds on its services.
- **In-flight work.** From PR-A on, new SQL goes in the owner's `*.repository.ts`. Each owner PR's body maps every old function to its new file and name, so other branches can follow on their next merge from `main`. Owner PRs should merge on the day they are green.
- **BI-041.** No delivery PR starts before BI-041's PR-B and PR-D merge. PR-D to PR-I of this change wait for BI-041's PR-F. If BI-041's plan changes those PRs, this plan's prerequisites are updated to match.
- **BI-033.** If BI-033 lands first, its matrix module is added to the exempt paths. If this change lands first, BI-033 adds it when it creates the module.

## Risks and open decisions

- **Open (Mitch): the strict services rule.** The design follows the strict rule: other modules use the owner's services, and the exceptions are joined reads and `db`. The alternative and its cost are under [other modules use the owner's services](#other-modules-use-the-owners-services).
- **Conflict load.** About 180 files move, and most active changes touch `processing` or `agents`. Mitigations:
  - owner-sized PRs;
  - a merge on the day each is green;
  - an old-to-new map in each PR body;
  - the check telling in-flight branches where new SQL goes.
- **Ownership calls.** Some tables' owners are judgement calls (see the candidates table). A wrong call costs a later declaration move, not a behaviour change.
- **Hidden ordering changes.** Moving a statement into a service could reorder it relative to another statement. Review compares each function. The full tiers run every PR.
- **Pass-through service functions.** The strict rule adds thin functions. If they make up most of a service file, the PR records it in `notes.md`, so the rule can be revisited with evidence.
- **Follow-ups this change does not do:**
  - a schema-drift test comparing each `schema.ts` with the migrated database;
  - merging near-duplicate queries;
  - narrowing database grants by owner on top of BI-033's matrix.

  The PR-Z notes list each with the item that owns it.
