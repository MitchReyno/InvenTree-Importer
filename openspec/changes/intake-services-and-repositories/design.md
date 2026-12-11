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

`intake-server/table-ownership.json` names the owner of every table in the `public` schema that the migrations, or the migration runner itself, create and do not later drop. The runner creates `schema_migration` (`operations/migrate.ts`), so `operations` owns it. Objects outside `public`, such as DBOS's `dbos` schema and the `pg_catalog` reads, are not mapped; the check matches only mapped names. An owner is a top-level `src` directory, or a sub-area with its own `schema.ts`. Today the only such sub-area is `processing/match`, which owns the tables its `schema.ts` declares. To every other module, including the rest of `processing`, it is a separate module. Other subfolders, such as `agents/session`, belong to their top-level module. The shared tables (`command`, `outbox`, `idempotency_record`, `ui_stream`, `ui_event`, `target`, `operator` and `target_context`) belong to `db`.

The starting point is where the Drizzle table is declared, then the name prefix. The rule for the final map is: **a table's owner is the module whose code decides what is written to it.** It applies to every table, including the 34 that exist only in migrations and raw SQL. Where the starting point and the rule differ, PR-A decides each case and records the reason in the map. If the owner changes, the Drizzle declaration moves to the owner's `schema.ts` in that owner's PR. The table name never changes, because that would need a migration.

The candidates found on 2026-12-11 are tables that are never written by their declared owner:

| Table | Declared or prefixed owner | Written by | Read by |
| --- | --- | --- | --- |
| `manual_transfer_read_intent`, `manual_transfer_read_result` | execution | review | review |
| `processing_question_basis`, `processing_group_control_cursor` | processing | agents | agents |
| `processing_question_replacement`, `processing_question_figure`, `processing_proposal_image`, `processing_proposal_match` | processing | agents | agents, processing, media, records, review |
| `processing_figure_render`, `processing_figure_blob_release` | processing | media | media, processing |
| `agent_session_lineage` | agents | processing | agents, processing |
| `executor_deployment`, `deployment_designation` | execution | operations | execution, operations, review, dev |
| `processing_match_own_part` (migration `0054` only) | processing, by prefix | `processing/match/choice.ts`, as `INSERT … SELECT` from capture tables | processing/match |

Recommendations for PR-A to confirm:

- **Move** the two `manual_transfer_read_*` tables to `review`, which alone uses them.
- **Keep the `processing_*` tables with `processing`.** They are processing's records of questions and proposals; agents write them as the producer, through processing's services.
- **Move `processing_question_basis` and `processing_group_control_cursor`** only if reading their writers shows they are agent bookkeeping rather than processing records.
- **Keep the deployment tables with `execution`.** `operations/designate.ts` is a trusted command; it calls an execution service.
- **Give `processing_match_own_part` to `processing/match`**, whose choice code alone decides it. Its `INSERT … SELECT` becomes a joined write in a match repository in PR-G.

The map's test fails when a migration adds a table the map does not name, or when the map names a table that neither a migration nor the runner creates. This is the same idea as BI-033's unclassified-object test for grants, applied to ownership.

### Other modules use the owner's services

This is the strict rule. The proposal records it as Mitch's to confirm.

- A module imports another module's `*.service.ts` files, never its `*.repository.ts` files, and never a Drizzle table value from its `schema.ts`. Type-only imports of row types are allowed.
- A read that another module needs becomes a service function on the owner, even when it only passes the call to a repository function. A lock another module must take, such as `processing` taking capture's input locks, becomes a service function named for the lock, so the caller's lock order stays visible.
- Every write goes through the owner's services. `agents/tools/handlers.ts` calls processing service functions to record attempts, messages, proposals and questions; it no longer inserts into `processing_*` tables itself.
- **Exception 1: `db` repositories are shared.** Its tables are infrastructure every module uses (commands, outbox, events, idempotency), and `db/authority.ts` already acts as their service. Any module may import `#/db/*.repository.ts` and `#/db/authority.ts`.
- **Exception 2: joined statements and fragments** (next two sections), listed one at a time in the map.
- **Exception 3: carry-overs** during the migration ([below](#statements-on-tables-whose-owner-moves-later)), which the last delivery PR removes.

Rejected: **letting other modules call an owner's read-only repository functions.** It avoids thin pass-through services, but a repository file holds reads, writes and locks together, so an import rule cannot tell an allowed read from a forbidden write. Splitting each repository into read and write files would double the file count to keep that option. If Mitch prefers it, the change is local to this section and to the check's import rule.

### Joined statements stay whole, in the consumer's repository

A statement that names tables of several owners cannot be split without changing what it reads together and what it locks. So:

- A **read** that joins several owners' tables goes in a repository of the module that runs it (the consumer).
- A **write** goes in the written table's owner's repository. If its `SELECT` part reads another owner's tables, as in `INSERT … SELECT`, it is a joined statement of that repository. There are 6 such statements today.
- A module with no tables of its own (`header`, `records`, `live`, `operator-review`, `workers`) may have a repository holding only listed joined statements.

Each joined statement is listed **one statement at a time** in the map's `joined` entries. An entry records:

- the repository file and the statement's fingerprint (see [the check](#the-check-a-policy-test-with-statement-fingerprints-plus-eslint));
- its foreign tables and their owners, so a schema change to one of them finds every joined statement that uses it;
- the foreign Drizzle table constants it imports, if any. The media worker's claim imports `captureBatches` for its join while it locks only `mediaDecodeCommands` (`media/worker.ts`), and Review's cutover joins `executorRuns` (`review/cutover.ts`);
- its row locks: the `FOR UPDATE` or `FOR SHARE` clause and its `OF` targets, or the Drizzle `.for()` options such as `skipLocked`;
- a one-line reason.

A foreign import is allowed only in the listed file, and only for the constants its entries name. Moving a joined statement must keep its fingerprint, so its locks cannot change unnoticed.

### Fragments composed into another module's statement

Some functions return a piece of SQL that another module splices into its own statement. Examples are `versionRemovedSql()` in `media/removal.ts` (a correlated subquery used in the figure-render claim) and `attemptNotHeld()` in `processing/match/held.ts` (a predicate tied to the caller's outer query). Turning such a fragment into a service call would change the statement.

So a fragment producer stays a fragment:

- It lives in its owner's repository.
- The map's `fragments` entries list each producer and every consumer repository allowed to import it.
- A consumer repository may import a listed producer from another module's repository. This is the only import of another module's repository that the rules allow.

PR-A inventories the producers by finding functions whose return value is an SQL fragment or string spliced into another literal. Each consumer's PR checks the assembled statement through the comparison below.

### Statements on tables whose owner moves later

An owner's use case often writes a table whose owner has not moved yet. `review/commands.ts` inserts into `db`'s `command` and `outbox` before Review's own dispatch rows, and `operations/designate.ts` updates `target` before its execution writes.

When owner `O`'s PR moves such a use case:

1. The foreign statement moves unchanged into one of `O`'s repositories, next to the statements it runs with.
2. It keeps a legacy entry, as a carry-over.
3. The later owner `P`'s PR moves it into `P`'s repository and replaces the call with `P`'s service. That PR's legacy conditions require it.

Reads and writes are carried over the same way. So the PR order constrains no statement, and no use case is split across PRs.

Rejected:

- **Publishing read-only views per owner.** This changes what the database runs, needs migrations, and is a design change, not a refactor.
- **Putting a joined read in the repository of whichever table appears first.** That spreads one module's query across another module's file and makes the owner responsible for a consumer's query.

### The check: a policy test with statement fingerprints, plus ESLint

The check is a policy test, `tests/policy/local/db/table-ownership.test.ts`, which `test:policy` and the fast tier run. It reads the map and the migrations, and parses every non-test file in `intake-server/src` with the TypeScript compiler API, as `capture-boundaries.test.ts` does.

**Statements.** The test works on statements, not files:

- A **raw statement** is a string or template literal that contains an uppercase SQL keyword (`FROM`, `JOIN`, `INTO`, `UPDATE`, `DELETE FROM`, `INSERT INTO`, `TABLE`, `LOCK TABLE`) followed by a mapped table name, with or without `public.`. A `public.<table>` anywhere in a literal also counts, so grants and casts are seen.
- A **Drizzle statement** is the outermost call chain that uses a value import of a table constant from a `schema.ts`. Type-only imports are ignored.
- A statement's **access** is write for `INSERT`, `UPDATE`, `DELETE`, `LOCK` and the Drizzle `insert`, `update` and `delete`. It is lock when it has `FOR UPDATE`, `FOR SHARE` or `.for()`. Everything else is read.
- A statement's **fingerprint** is a hash of its shape, so it survives a move that renames variables. For a raw statement, the shape is its literal text with whitespace collapsed and each interpolation replaced by a placeholder. For a Drizzle statement, it is the chain's method names, table constants, column properties, literal arguments and lock options. Free identifiers such as a parameter name are left out. So statements that differ in a predicate, a column, a clause or `skipLocked` have different fingerprints. A swapped binding is caught by the full-text comparison in the next section.

The test **fails** when:

- a migration or the migration runner creates a `public` table the map does not name, or the map names one that nothing creates;
- a statement on a table sits outside the owner's `*.repository.ts` and `schema.ts` files, and matches no `joined`, `fragments`, `legacy` or `exempt` entry by file, fingerprint and count;
- a file imports another module's `*.repository.ts`, other than a listed fragment producer, or imports a Drizzle table value from another module's `schema.ts` without a `joined` entry naming that constant;
- **an entry matches nothing, or matches fewer or more statements than its count.** So the lists stay exact, and a second copy of a legacy statement fails even in the same file.

Each failure names the file, the line, the table, its owner and the access.

**The legacy list** is generated in PR-A from today's code. It has one entry per file and fingerprint, with its tables, access and count, marked `joined` when the statement names tables of more than one owner. After owner `O`'s PR:

- no legacy entry names one of `O`'s tables, except a `joined` entry in a module whose own PR comes later;
- every legacy entry for a file in `O` is a [carry-over](#statements-on-tables-whose-owner-moves-later): a statement whose tables' owners move later.

The test checks both conditions for every module in the map's `migratedModules` list, so a PR cannot claim a module it has not finished. The last delivery PR checks that the list is empty and then removes it.

**The lists can only shrink.** `tooling/data-layer/entries-shrink.cjs <base-ref>` compares the map with its version at the PR's base:

- It compares entries by fingerprint, not file, so moving a statement to another file is allowed.
- It fails when a fingerprint appears in `legacy` or `exempt` that the base did not have there, or when a fingerprint's total count rises.
- A new `joined` or `fragments` fingerprint is allowed only when the same fingerprint leaves `legacy` in the same PR. That is a move, not a new exception.

PR-A adds this script to the lint workflow for pull requests, with the PR's base SHA. A base without the map, which is PR-A's own base, passes.

New code never adds legacy entries. A branch that adds SQL for a table before its owner's PR puts the statement in a `*.repository.ts` file of the owner, creating it if needed; the guidelines say so.

**Privilege statements** (`GRANT`, `REVOKE` and `ALTER DEFAULT PRIVILEGES`) are exempt by keyword wherever they are. They name tables without touching data, and BI-033 will move them into its matrix. The test recognises them by their leading keyword, so they need no entries.

**Exempt entries** cover the few other statements that name tables without querying their data on an owner's behalf. Each is listed by file and fingerprint with a reason:

- the archive tooling's lock over a list of relations it builds at run time (`operations/archive.ts`). The list is not a literal, so the test cannot see the tables;
- any statement PR-A finds that names tables only as DDL or catalogue input, each with its reason.

The migration runner's statements on `schema_migration` need no entry: `operations` owns that table, so they move into an `operations` repository in PR-B like any other owner's statements.

Archive's other statements are not exempt. It pages through `media_blob`, which moves to a media service in PR-E. Its update of `history_identity` is `operations`' own table, which moves in PR-B. BI-033's planned post-restore step adds grant statements only, which fall under the first exemption.

**Known gaps:**

- The scan covers `intake-server/src`. Tests and the standalone `scripts/*.cjs` setup tools may name any table: tests set up and inspect state, and the scripts provision grants.
- A table name held in a variable or passed to `sql.identifier` is not seen. Fragments are seen where they are written, as statements of their producer, and their splicing is checked by the comparison below.
- A literal that only mentions a table in prose with an uppercase keyword before it would be a false positive. It is fixed by rewording or by an exempt entry with a reason.

Reviewers check the gaps; the test documents them in its header.

**ESLint** (root `eslint.config.mjs`, run by `pnpm lint:readability`) gives editor feedback for the import rules. It uses `@typescript-eslint/no-restricted-imports` with `allowTypeImports`, and reads `migratedModules`, `joined` and `fragments` from the map:

- Files matching `src/**/*.repository.ts` may not import `transaction` from `#/db/database.ts`, anything from `#/db/authority.ts` apart from its types, any `*.service.ts` file, or any `routes.ts`.
- For each migrated module, files outside it may not import its `*.repository.ts` files, apart from listed fragment producers. Within it, only `*.repository.ts` files may import table values from its `schema.ts`.
- A file named in a `joined` entry may import the foreign table constants that entry names. ESLint cannot check per-constant limits, so the policy test does.
- Flat config replaces a rule's options rather than merging them, so the config builds one rule entry per module.

The list grows by one module per owner PR, so ESLint never fails code that has not moved yet. The policy test is the gate; ESLint is feedback only.

Rejected:

- **A report-only check until the end.** Months of in-flight work would add new violations that the last PR would have to chase.
- **Legacy entries keyed by file, table and access.** A new statement of the same kind in the same file would slip through, and two statements in one file that need different treatment could not be told apart.
- **ESLint alone.** It cannot see SQL text.
- **dependency-cruiser.** This is covered in the proposal's reuse assessment.

### SQL is moved, not rewritten, and a script proves it

`tooling/data-layer/sql-inventory.cjs` records every statement occurrence in `intake-server/src` at a given commit. It uses the same statement rules as the check. For each occurrence it records:

- the fingerprint and the full normalised source text;
- the connection expression it runs on: the receiver of `.query()`, or the argument to `queryDatabase()`;
- for a fragment, every literal it is spliced into.

The comparison mode matches base and head occurrences by fingerprint, and lists every unmatched occurrence on either side. Each owner PR runs it on its exact base and head, and its body explains every unmatched pair. Expected pairs are:

- an exact-duplicate merge;
- a parameter renamed to fit its new function, shown as the two texts side by side.

Any other difference is a finding. Where an occurrence moved but its connection expression changed, the PR body shows that the new expression is the same client or pool. Reviewers read the moves with `git diff --color-moved=dimmed-zebra`.

The script and `entries-shrink.cjs` are transitional. They stay until PR-Z deletes them, so PR-I's own head can still be compared with its base.

Statement order inside a transaction cannot be proved by a script. Each owner PR's adversarial pass and review compare every service function with the code it replaced, checking:

- the lock calls and their order;
- where the transaction opens and closes;
- the order of intent, send and checkpoint;
- where events are published.

### One PR per table owner, in dependency order

Each owner PR moves **every** statement on that owner's tables, wherever it sits today. It creates the owner's repositories and services, splits or removes its `repository.ts` and `commands.ts`, and switches every caller in other modules to its services. It also moves the joined statements that this module runs into its own repositories, and its foreign statements into its repositories as carry-overs. This way, each table's SQL is gathered in one PR, and that PR's legacy conditions hold.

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

Each owner PR shows that the same tests ran with the same results, using the evidence BI-041's move PRs use:

- **Names and outcomes.** For each tier, the multiset of test names with their outcomes (pass, skip, todo) equals the base. A test that still exists but now skips is a difference. The fast tier is compared locally. The PG and process tiers are compared from all seven CI reports, against BI-041's tier-baseline workflow dispatched for the PR's exact base.
- **Collected files.** Every test file collected on the base maps to a file collected on the head, through the PR's rename map, and no file is collected twice or dropped.
- **Sequence tests.** For each seeded sequence harness in a moved or edited test file, the executed case tuples under `TEST_PROFILE=ci` equal the base, as BI-041's kit records them.

PR-A is the exception: its expected difference is the new policy test and the new tooling tests, which its body lists by name.

BI-041's rule that every SQL seam has a real integration test is met by the existing PG tests that call the services. No test per repository function is added. Where a moved statement has no test that reaches it, the PR's notes list it.

## State, authority and failure behavior

No persisted state, contract, migration, grant or runtime effect changes, so no state table is needed.

The invariants the refactor must keep:

| Invariant | Owner today | How the change keeps it |
| --- | --- | --- |
| The global lock order in `ARCHITECTURE.md` | Each transaction's code | Lock statements become named repository functions. The service calls them in the same order. Review compares orders. |
| One transaction per use case; callers pass the client | `db/database.ts`, the use-case functions | Services open or receive the same transaction. Repositories cannot import `transaction` (ESLint) and take the client as an argument. |
| Commit-ordered events and payload-bound idempotency | `db/authority.ts` | Unchanged. Services call it; repositories may not. |
| Statement text, bindings and lock options | Each statement | Moved byte for byte apart from indentation. `sql-inventory.cjs` compares every occurrence by fingerprint, and the PR body explains each unmatched pair. |
| Restricted roles and grants | Per-area `grants.ts`, later BI-033's matrix | Not touched. Grant code is exempt from the check. |

One new failure mode is a runtime import cycle between services: for example `processing` services importing `agents` services, which import `processing` services. ES module cycles between modules that only export functions work. A cycle breaks only when a module runs code at import time that uses the other side. The guidelines already forbid imports that start work. Each PR runs the fast tier and starts the server in the process tier, which loads every module.

## Verification strategy

| Outcome or risk | Check | What it establishes |
| --- | --- | --- |
| Every table has one owner | The policy test's map-versus-migrations case | A new table cannot land without an owner |
| SQL only in owners' repositories | The policy test, with fixture files for each failure case: a foreign read, a foreign write, an unmapped table, a stale entry of each kind, a second copy of a legacy statement in the same file, a changed predicate or lock option under an existing fingerprint, a foreign constant a `joined` entry does not name, and a foreign repository import that is not a listed fragment. Passing cases: a type-only import, a privilege statement in any file, a listed joined statement, a listed fragment, an owner's own repository, and a legacy statement moved to another file with its variables renamed. Each failing case is checked by a mutation that removes its cause and sees the test pass. `entries-shrink.cjs` has its own tooling tests for an added entry, a raised count, a legacy statement moved to another file (allowed) and a legacy-to-joined move (allowed). | The check fails for the cases it claims, and only those |
| Layer import rules | ESLint on fixtures in the tooling tests, plus `pnpm lint:readability` on the real tree | Editor feedback matches the gate |
| Behaviour unchanged | `sql-inventory.cjs` on base and head; the fast tier, `pnpm typecheck` and `pnpm lint` locally; the PG and process files that cover the moved module locally; the full PG and process tiers in CI. Test preservation as [tests move with their code](#tests-move-with-their-code-into-the-test-kinds-layout) describes, against the exact base. | The same statements run, and the same tests run with the same outcomes. The tiers exercise the real transactions. |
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
  - module public surfaces: other modules importing only a module's services and named type or contract files, not just its repositories and table constants. Mitch approved this as a separate item to follow this change.

  The PR-Z notes list each with the item that owns it.
