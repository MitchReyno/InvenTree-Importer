# Design assessment

## Context and grounding

The [proposal](proposal.md) gives the measurements. In short: 186 of the intake server's 505 source files touch some of its 175 tables (2026-12-14). Five modules have a `repository.ts` that mixes use cases with SQL, and the rest keep SQL inside logic files. About a quarter of the raw SQL statements join tables of more than one owner. `agents` and `processing` read and write each other's tables in both directions.

The relevant rules already exist, but nothing checks them:

- [`intake-server/ARCHITECTURE.md`](../../../../intake-server/ARCHITECTURE.md) says modules coordinate "rather than query each other's SQL internals", sets one global lock order, and keeps authority SQL (advisory locks, stream heads, grants, the dependency-closure CTE) explicit.
- [`intake-server/CODE_GUIDELINES.md`](../../../../intake-server/CODE_GUIDELINES.md) requires that "transactions should show ordered steps with named results, including authorization, locks, committed intent, send and checkpoint".
- `db/database.ts` gives every query the caller's client, with no nested transaction or retry.

This change and its layer rules cover the intake PostgreSQL data layer only. Two SQLite stores are out of scope and stay untouched: the guest credential store (`agents/shared-vm/claude-credential.ts`), which is guest-facing, and the media dispatcher's process lock (`media/local-dispatcher-main.ts`). PR-E and PR-H confirm they are unchanged.

This change adds no runtime behaviour. Its complexity is in the size of the move, the code it shares with in-flight changes, and proving that nothing changed. The design therefore concentrates on rules simple enough to check by machine, and on delivering the work one table owner at a time.

## Goals and constraints

- Every statement on a table lives in its owner's `*.repository.ts` files, or in a listed exception. A policy test enforces this.
- Use cases live in `*.service.ts` files, and other modules reach an owner's data only through those services, apart from the listed exceptions.
- **Behaviour neutrality.** Statement text, results, locks, transaction boundaries and statement order are unchanged. The [non-goals](proposal.md#scope-and-non-goals) list what is out.
- The lock order and the "intent, send, checkpoint" sequence stay readable in the service that runs them.
- Tests move with their code under the [intake tests-by-name layout](../2026-12-13-bi-060-intake-tests-by-name/design.md#location-rules), and every tier keeps the same tests.
- Each PR is reviewable as a mechanical move, and conflicts with in-flight work stay short.

## Decisions and alternatives

### Three kinds of file, named by suffix

| File                                 | May                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | May not                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Named                                                                                                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<aggregate>.repository.ts`          | Run statements on its own module's tables, as functions that take the caller's existing query port and return rows. The port is whatever the statement ran on before: a checked-out client, or a pool where the original passed one (`media/store-identity.ts` takes either, because startup and restore pass a pool and backup passes its snapshot client). A move never adds a checkout or a transaction. Lock rows, but only in a function named for the lock it takes (`lockBatch`, `lockLotsInOrder`). Map rows to row types, with bigint revisions as decimal strings where they are today. | Open or end a transaction, or run transaction control (`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `SET TRANSACTION`). Call `appendEvent`, idempotency or other `db/authority.ts` functions. Validate input, make domain decisions or build contract DTOs. Import any service or route.                                                                                                                                                                                                                 | After the aggregate root whose tables it holds: `lots.repository.ts` holds `capture_lot`, `capture_lot_retirement` and `capture_lot_lineage`                                                                              |
| `<aggregate or workflow>.service.ts` | Run a use case: open the transaction or take the caller's, call repository functions in a visible order, validate, decide, publish events, return DTOs. Call other modules' services.                                                                                                                                                                                                                                                                                                                                                                                                             | Contain SQL text other than transaction control, or import Drizzle table values. A service owns its transaction, so it runs `BEGIN`, isolation settings, savepoints and `COMMIT` or `ROLLBACK` itself, or through `db/database.ts`'s `transaction`, in the order the use case needs. Archive backup's repeatable-read snapshot (`operations/archive.service.ts`) and Operator Review's preview savepoint (`operator-review/operator-review.service.ts`) become service code this way, in PR-B and PR-C. | After its aggregate (`lots.service.ts`), or after its workflow where the use case spans aggregates (`currentness.service.ts`, `examine-trigger.service.ts`)                                                               |
| Channel adapter                      | Run PostgreSQL notification commands (`LISTEN`, `UNLISTEN`, `NOTIFY`, `pg_notify`) on a connection it owns or is given, and keep that connection's subscribe, send and cleanup order. Call services for anything else.                                                                                                                                                                                                                                                                                                                                                                            | Query or lock tables, or run transaction control.                                                                                                                                                                                                                                                                                                                                                                                                                                                       | As today (`media/figure-render-consumer.ts`, `agents/provider-status-channel.ts`, `agents/credential-command-channel.ts`)                                                                                                 |
| Plain module                         | Pure logic: planners, projections, policy, parsing, constants.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Touch the intake PostgreSQL database.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | As today (`processing/policy.ts`, `capture/part-spec.ts`). A mixed file whose pure helpers serve only its own use case moves whole into the service: PR-D moved `capture/stock-details.ts` to `stock-details.service.ts`. |

`routes.ts`, workers' `*-main.ts`, the HTTP modules and the channel adapters keep their names and call services. A notification **sent inside a use case's transaction**, such as `media/figure-renders.ts`'s `pg_notify` for the figure-render channel, is different: its delivery is tied to that transaction's commit, so it is a repository primitive named for the channel and called by the service in the same place. A channel adapter keeps its notification commands, connections and cleanup exactly as they are. PR-E and PR-H, which own the three today, check each against its own behaviour:

- `agents/provider-status-channel.ts`: the status requester subscribes before it sends and cleans up within its deadline; `notifyBefore()` keeps sending on its separate, non-listening checkout; and the worker's subscribe-and-relisten loop keeps subscribing to its extra channels, calling each handler to catch up, and discarding the checkout before it retries.
- `agents/credential-command-channel.ts`: its `LISTEN` connection and relisten loop are unchanged.
- `media/figure-render-consumer.ts`: it only listens, and keeps its existing unsubscribe-and-release or discard paths.

The transactional figure-render notification stays on the caller's client at its current call point.

Repositories are modules of functions, not classes. Callers pass their pool or client, as `db/database.ts` requires, so the connection and transaction a statement runs in stay visible at the call site.

**One aggregate per repository.** Tables that change together share a file: `processing_question` and its basis, replacement and figure tables go in `questions.repository.ts`. The guideline is 5–15 functions a file. A file over about 20 functions or 400 lines splits by sub-aggregate, for example `jobs.repository.ts` and `attempts.repository.ts`. This is a reading aid, not a checked limit.

**Exact duplicates merge; near-duplicates do not.** Two statements merge into one repository function only when their text and parameter order are identical, byte for byte, as sent to PostgreSQL. Every merge is listed in the PR body. Statements that differ in any clause stay separate, even when they look interchangeable, and are listed in `notes.md` as candidates for a later change.

Rejected:

- **Keeping `repository.ts` as the use-case file, with data access in `queries/` folders.** It keeps a name that means the opposite of its common use. Mitch chose the full convention on 2026-12-11.
- **Repository classes with injected clients.** These add construction and dependency-injection code for no gain over functions that take the caller's connection, and they hide which transaction a call uses.
- **One repository per table.** This splits tables that always change together and multiplies files.

### Every table has one owner, recorded in a map

`intake-server/table-ownership.json` names the owner of every relation in the `public` schema that the migrations, or the migration runner itself, create and do not later drop: tables and views. The one live view today is `processing_lot_work` (migration `0062`, declared with `pgView` in `processing/schema.ts`); `processing` owns it, and `agents` and Match read it. No view is created or changed. The runner creates `schema_migration` (`operations/migrate.service.ts`), so `operations` owns it. Objects outside `public`, such as DBOS's `dbos` schema and the `pg_catalog` reads, are not mapped; the check matches only mapped names. An owner is a top-level `src` directory, or a sub-area with its own `schema.ts`. Today the only such sub-area is `processing/match`, which owns the tables its `schema.ts` declares. To every other module, including the rest of `processing`, it is a separate module. Other subfolders, such as `agents/session`, belong to their top-level module. The shared tables (`command`, `outbox`, `idempotency_record`, `ui_stream`, `ui_event`, `target`, `operator` and `target_context`) belong to `db`.

The starting point is where the Drizzle table is declared, then the name prefix. The rule for the final map is: **a table's owner is the module whose code decides what is written to it.** It applies to every table, including the 34 that exist only in migrations and raw SQL. Where the starting point and the rule differ, PR-A decides each case and records the reason in the map. If the owner changes, the Drizzle declaration moves to the owner's `schema.ts` in that owner's PR. The table name never changes, because that would need a migration.

The candidates found on 2026-12-11 are tables that are never written by their declared owner:

| Table                                                                                                                     | Declared or prefixed owner | Written by                                                             | Read by                                    |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------- | ------------------------------------------ |
| `manual_transfer_read_intent`, `manual_transfer_read_result`                                                              | execution                  | review                                                                 | review                                     |
| `processing_question_basis`, `processing_group_control_cursor`                                                            | processing                 | agents                                                                 | agents                                     |
| `processing_question_replacement`, `processing_question_figure`, `processing_proposal_image`, `processing_proposal_match` | processing                 | agents                                                                 | agents, processing, media, records, review |
| `processing_figure_render`, `processing_figure_blob_release`                                                              | processing                 | media                                                                  | media, processing                          |
| `agent_session_lineage`                                                                                                   | agents                     | processing                                                             | agents, processing                         |
| `executor_deployment`, `deployment_designation`                                                                           | execution                  | operations                                                             | execution, operations, review, dev         |
| `processing_match_own_part` (migration `0054` only)                                                                       | processing, by prefix      | `processing/match/choice.ts`, as `INSERT … SELECT` from capture tables | processing/match                           |

Recommendations for PR-A to confirm:

- **Move** the two `manual_transfer_read_*` tables to `review`, which alone uses them.
- **Keep the `processing_*` tables with `processing`.** They are processing's records of questions and proposals; agents write them as the producer, through processing's services. A joined write among them, such as the `processing_proposal_match` insert that calls `processing_match_binding()`, follows the joined rule: it moves into processing's repository in processing's PR, and agents reach it through a processing service.
- **Move `processing_question_basis` and `processing_group_control_cursor`** only if reading their writers shows they are agent bookkeeping rather than processing records.
- **Move `processing_figure_render` and `processing_figure_blob_release` to `media`.** `media/figure-renders.ts` owns the render queue and alone writes both; processing only reads render state.
- **Keep the deployment tables with `execution`.** `operations/designate.service.ts` is a trusted command; it calls an execution service.
- **Give `processing_match_own_part` to `processing/match`**, whose choice code alone decides it. Its `INSERT … SELECT` becomes a joined write in a match repository in PR-G.

The map's test fails when a migration adds a table the map does not name, or when the map names a table that neither a migration nor the runner creates. This is the same idea as BI-033's unclassified-object test for grants, applied to ownership.

### Other modules use the owner's services

This is the strict rule, decided on 2026-12-11 (see the proposal's decisions).

- A module imports another module's `*.service.ts` files, never its `*.repository.ts` files, and never a Drizzle table value from its `schema.ts`. Type-only imports of row types are allowed.
- A read that another module needs becomes a service function on the owner, even when it only passes the call to a repository function. A lock another module must take, such as `processing` taking capture's input locks, becomes a service function named for the lock, so the caller's lock order stays visible.
- Every write goes through the owner's services. `agents/tools/handlers.ts` calls processing service functions to record attempts, messages, proposals and questions; it no longer inserts into `processing_*` tables itself.
- **Exception 1: `db` repositories are shared.** Its tables are infrastructure every module uses (commands, outbox, events, idempotency), and `db/authority.ts` already acts as their service. Any module may import `#/db/*.repository.ts` and `#/db/authority.ts`.
- **Exception 2: joined statements and fragments** (next two sections), listed one at a time in the map.
- **Exception 3: carry-overs** during the migration ([below](#statements-on-tables-whose-owner-moves-later)), which the last delivery PR removes.

Rejected: **letting other modules call an owner's read-only repository functions.** It avoids thin pass-through services, but a repository file holds reads, writes and locks together, so an import rule cannot tell an allowed read from a forbidden write. Splitting each repository into read and write files would double the file count to keep that option.

### Joined statements stay whole: reads with the consumer, writes with the written table's owner

A statement that names tables of several owners, directly or through a stored function, is a **joined statement**; any other is a **single-owner statement**. A joined statement cannot be split without changing what it reads together and what it locks. This section is the one rule for which PR moves it; every summary of an owner PR's scope elsewhere means single-owner statements, plus the joined ones this rule assigns to it:

- A **read** that joins several owners' tables, locking or not, goes in a repository of the module that runs it (the consumer), and moves in that module's PR.
- A **write** goes in the written table's owner's repository, and moves in **that owner's PR**, whichever module holds it today. If its `SELECT` or `USING` part reads another owner's tables, as in `INSERT … SELECT` or the media sweep's `DELETE … USING` (`media/figure-renders.ts`), it is a joined statement of that repository. Until the written table's owner moves, it keeps its legacy entry where it is, even if the module holding it has moved. PR-A counts these joined writes by their actual write target; a locking `SELECT` is a joined read, not a write.
- A module with no tables of its own (`header`, `records`, `live`, `inbox`, `attention`, `operator-review`, `workers`) may have a repository holding only listed joined statements.

Each joined statement is listed **one statement at a time** in the map's `joined` entries. An entry records:

- the repository file and the statement's fingerprint (see [the check](#the-check-a-policy-test-with-statement-fingerprints-plus-eslint));
- its foreign tables and their owners, so a schema change to one of them finds every joined statement that uses it;
- the foreign Drizzle table constants it imports, if any. The media worker's claim imports `captureBatches` for its join while it locks only `mediaDecodeCommands` (`media/worker.ts`), and Review's cutover joins `executorRuns` (`selectLatestTargetDispatches` in `review/dispatches.repository.ts`);
- its row locks: the `FOR UPDATE` or `FOR SHARE` clause and its `OF` targets, or the Drizzle `.for()` options such as `skipLocked`;
- a one-line reason.

A foreign import is allowed only in the listed file, and only for the constants its entries name. Moving a joined statement must keep its fingerprint, so its locks cannot change unnoticed.

### Fragments composed into another module's statement

Some functions return a piece of SQL that another module splices into its own statement. Examples are `versionRemovedSql()` in `media/removal.ts` (a correlated subquery used in the figure-render claim) and `attemptNotHeld()` in `processing/match/held.ts` (a predicate tied to the caller's outer query). Turning such a fragment into a service call would change the statement.

So a fragment producer stays a fragment:

- It lives in its owner's repository. A producer may be an exported function, a private function or a module-scope constant, such as `VIEW_REFERENCED` in `media/figure-renders.ts`. A private producer that gains a consumer in another module becomes an export of its owner's repository, unchanged.
- The map's `fragments` entries list each producer, every consumer allowed to splice it, and the foreign Drizzle table values the producer itself uses. `attemptNotHeld()` in Match uses processing's `processingAttempts` and `processingJobs` directly in the fragment it returns. Those values may be imported only in the producer's file, by both the policy test and PR-I's ESLint rule. A fixture checks that `attemptNotHeld()` passes after PR-G and after the legacy list is gone, and that an extra foreign constant imported there fails.
- A consumer repository may import a listed producer from another module's repository. Until a consumer's assigned PR, the file that holds a listed edge's consuming statement may import the producer too. The allowance comes from the `fragments` edge itself, so it also covers a consumer with no legacy entry of its own: `replacedNoteSql()`'s caller in `agents/tools/handlers.ts` names only `unnest`, yet keeps importing its producer from processing's repository between PR-F and PR-H. The agent wake scan in `agents/session/session-execution.ts` does the same with `attemptNotHeld()` between PR-G and PR-H. The allowance belongs to the edge's consuming fingerprint and moves with it. Fixtures check both intermediate states, and that a second, unlisted consumer fails. Apart from the shared `db` repositories, these are the only imports of another module's repository that the rules allow.

Fragments nest: `attemptNotHeld()` itself splices `sql.raw(groupMemberPinFailuresSql())`, `matchHolds(db)` and Drizzle subqueries, and a consumer's outer statement may name no mapped table at all, as `replacedNoteSql()` in `agents/tools/handlers.ts` does. So PR-A inventories the edges, not just the producers. An edge's identity is the producer's owner and the fingerprint of the fragment it returns or holds, and the consuming statement's fingerprint, raw or Drizzle, direct or through another producer. A consumer at module scope, such as `REQUEUE_CANDIDATES` in `media/figure-renders.ts`, is a statement like any other. File paths and the enclosing function are recorded but are not part of the identity, so extracting a consuming statement into a repository function, in the same module or another, keeps its edge. The same holds for a producer: its fingerprint, not its name, file or export, identifies it. For example, if `processing` keeps `processing_figure_render`, the media sweep's `DELETE … USING` moves to a processing repository while `REQUEUE_CANDIDATES` stays in media. Both keep their edges to `VIEW_REFERENCED`, which becomes an export of the media repository. A fixture covers this split, and a copy of `VIEW_REFERENCED` left in the processing repository fails as a new producer. The ownership check holds imports to the listed edges. The `fragments` list is complete after PR-A: a later PR may remove an edge or relocate one, but a new consumer is a new edge and fails. Whether an assembled statement is unchanged is covered by the tests and review, as [behaviour neutrality](#behaviour-neutrality-rests-on-tests-and-review) describes.

### Statements on tables whose owner moves later

An owner's use case often writes a table whose owner has not moved yet. `review/run-commands.service.ts` calls the inserts into `db`'s `command` and `outbox`, held in `review/dispatches.repository.ts`, before Review's own dispatch rows, and `operations/designate.service.ts` updates `target` before its execution writes.

When owner `O`'s PR moves such a use case:

1. Each foreign single-owner statement in the use case moves unchanged into one of `O`'s repositories, next to the statements it runs with.
2. That single-owner statement keeps a legacy entry, as a carry-over.
3. The later owner `P`'s PR moves the carried-over statement into `P`'s repository and replaces the call with `P`'s service. That PR's legacy conditions require it.

Single-owner reads and writes are carried over the same way, so the PR order constrains no single-owner statement. Joined statements in the use case do not move as carry-overs: they follow the [joined rule](#joined-statements-stay-whole-reads-with-the-consumer-writes-with-the-written-tables-owner). A joined write whose written table's owner moves later stays where it is under its legacy entry, so a use case holding one can be split across PRs: if processing keeps `processing_figure_render`, the media sweep's other statements move in PR-E and its joined `DELETE … USING` in PR-F.

Rejected:

- **Publishing read-only views per owner.** This changes what the database runs, needs migrations, and is a design change, not a refactor.
- **Putting a joined read in the repository of whichever table appears first.** That spreads one module's query across another module's file and makes the owner responsible for a consumer's query.

### The check: a policy test with statement fingerprints, plus ESLint

The check is a best-effort guard against the common ways SQL ends up in the wrong module. It is not a completeness proof: its known gaps are listed below and reviewers cover them. It is a policy test, `tests/db/table-ownership.policy.test.ts`, which `test:policy` and the fast tier run. It is a cross-area test, so it sits in `tests/<area>/` by BI-060's location rules, and its fixtures are in-memory trees built inside the test. It reads the map and the migrations, and parses every non-test file in `intake-server/src` with the TypeScript compiler API, as `capture-boundaries.policy.test.ts` does.

**Statements.** The test works on statements, not files:

- A literal that is a command-line argument, starting with an option such as `--exclude-table-data=public.agent_session_raw_output` in `operations/pg-tools.ts`, is not SQL and is not classified. A fixture checks that the argument passes while a query on the same table in the same file still fails.
- A **raw statement** is one SQL command within a string or template literal: a literal is split into commands at top-level semicolons, so a data statement appended after a grant is classified on its own. A command counts when it contains an uppercase SQL keyword (`FROM`, `JOIN`, `INTO`, `UPDATE`, `DELETE FROM`, `INSERT INTO`, `TABLE`, `TABLE IF NOT EXISTS`, `LOCK TABLE`) followed by a mapped relation name, with or without `public.`. So the runner's `CREATE TABLE IF NOT EXISTS schema_migration` is owner-scoped DDL on `schema_migration`: a fixture with that spelling passes in an `operations` repository and fails elsewhere without an allowance. Before any command is dropped for naming no mapped relation, it is matched against the `exempt` entries by file, fingerprint and count, so an exemption for a dynamic command such as archive's `LOCK TABLE ${…} IN SHARE MODE` is found; a fixture checks that it matches once and that a stale or duplicate entry fails. A `public.<relation>` anywhere in a command also counts, so grants and casts are seen.
- A **Drizzle statement** is the outermost call chain that uses a value import of a table or view constant (`pgTable` or `pgView`) from a `schema.ts`. Type-only imports are ignored.
- A call to a **stored SQL function** that reads or writes tables counts as access to those tables. The map's `functions` entries, which PR-A generates from the migrations and reviews, list each function the application calls with the relations it reads and writes. For example, `agents/tools/handlers.ts` inserts into `processing_proposal_match` while calling `processing_match_binding()`, which reads capture tables and `processing_match_own_part` (migration `0054`). So that statement is a joined write, not a single-owner one. Known function calls are resolved before a command is filtered out for naming no relation, so `SELECT processing_match_binding($1)` in `processing/match/state.ts` counts as a read of capture and match tables. The function's read and write sets merge into the enclosing statement's, and its write targets decide the access and the owning PR: `SELECT request_model_catalog_refresh(…)` in `agents/model-catalog/store.ts` is a write of `agent_model_catalog`, despite its outer `SELECT`. Function calls stay inline in their statements, so each statement keeps its snapshot. A migration that adds or changes an application-called function must update its entry; the test fails when a called function has none.
- Classification runs in one order: resolve function calls, merge their read and write sets with the outer statement's, then decide access and the owning PR. A nonempty write set makes the statement a write whatever its outer verb.
- Otherwise, a statement's **access** is write for `INSERT`, `UPDATE`, `DELETE`, `LOCK` and the Drizzle `insert`, `update` and `delete`. It is lock when it has `FOR UPDATE`, `FOR SHARE` or `.for()`. Everything else is read.
- A statement's **fingerprint** is a hash of its shape, so it survives a move that renames variables. For a raw statement, the shape is its literal text with whitespace collapsed and each interpolation replaced by a placeholder. For a Drizzle statement, it is the chain's method names, table constants, column properties, literal arguments and lock options. Free identifiers such as a parameter name are left out. So statements that differ in a predicate, a column, a clause or `skipLocked` have different fingerprints. A swapped binding does not change the fingerprint; review catches it, as the next section describes.

The test **fails** when:

- a migration or the migration runner creates a `public` table the map does not name, or the map names one that nothing creates;
- a statement on a table sits outside the owner's `*.repository.ts` files and matches no `joined`, `fragments`, `legacy` or `exempt` entry by file, fingerprint and count. A `schema.ts` file is allowed only its declarations (`pgTable`, `pgView` and the expressions inside their definitions); a fixture checks that a declaration passes and a literal runtime query in the same file fails;
- a file imports another module's `*.repository.ts`, other than `db`'s repositories or a listed fragment edge, or imports a Drizzle table value from another module's `schema.ts` that no `joined` entry, `fragments` producer entry or matching legacy statement for that file names. A legacy entry records the foreign constants its statement uses, so the media worker's unchanged `captureBatches` join and Review's carried `command` and `outbox` inserts pass, and the allowance ends when the statement's entry does;
- **an entry matches nothing, or matches fewer or more statements than its count.** So the lists stay exact, and a second copy of a legacy statement fails even in the same file.

Each failure names the file, the line, the table, its owner and the access.

**The legacy list** is generated in PR-A from today's code. It has one entry per file and fingerprint, with its tables, access and count, marked `joined` when the statement names tables of more than one owner. After owner `O`'s PR:

- no legacy entry names one of `O`'s tables, except a `joined` read in a module whose own PR comes later, a `joined` write to another owner's table that moves later, or a statement of a listed [fragment producer](#fragments-composed-into-another-modules-statement) in a module whose own PR comes later;
- every legacy entry for a file in `O` is waiting for a later PR: a [carry-over](#statements-on-tables-whose-owner-moves-later) in one of `O`'s repositories that writes, or reads only, tables whose owners move later, or a `joined` write whose written table's owner moves later. `O`'s own fragment producers move into its repositories and lose their legacy entries.

A policy test replays the owner PRs in their planned order on the real tree and checks that each legacy entry first fails at the PR these conditions assign it to.

The test checks both conditions for every module in the map's `migratedModules` list, so a PR cannot claim a module it has not finished. The last delivery PR checks that the list is empty and then removes it.

**The lists can only shrink.** `tooling/data-layer/entries-shrink.cjs <base-ref>` compares the map with its version at the PR's base:

- It fetches the exact base commit itself and fails closed if it cannot read it. A base that is readable and has no map passes; that is only PR-A's own base. The lint job's shallow checkout is not relied on.
- It compares entries by fingerprint and count, not file, so moving a statement to another file is allowed.
- It fails when a fingerprint's total count in `legacy` or `exempt` rises, or a fingerprint appears there that the base lacked.
- It treats `joined` as transfers. Every added `joined` occurrence must match one removed legacy occurrence in the same PR, one for one by count: one with the same fingerprint, or else one with the same access and tables, which is the same statement changed as it moved. So a second occurrence under an existing fingerprint, or a joined statement on other tables, is a new exception and fails.
- It compares each `fragments` producer's total consumer count, keyed by the producer's owner and fingerprint. A consumer may be removed, changed, or moved to another function, file or module: the media sweep's `DELETE … USING` moving to a processing repository with its `versionRemovedSql()` splice keeps its count. A raised total fails, so a new consumer, or a move that leaves a copy of the consumer behind, is caught. A changed producer replaces a removed one with the same owner and name; a copy in another module is a new producer and fails. A legacy statement extracted unchanged as a new producer, not one the base lists or one replacing a removed producer, with the fingerprint the analyser gives a one-statement producer of it, is a move too when the producer sits in one of its owner's `*.repository.ts` files and that owner owns every table the statement names in both base and head: each removed legacy occurrence covers one consumer, and is then no longer free to back a `joined` entry.

PR-A adds this script to the lint workflow for pull requests, with the PR's base SHA. A base without the map, which is PR-A's own base, passes. The script is transitional: PR-Z removes it once the legacy list is gone.

New code never adds legacy entries. A branch that adds SQL for a table before its owner's PR puts the statement in a `*.repository.ts` file of the owner, creating it if needed; the guidelines say so.

**Privilege and ownership commands** are exempt by keyword wherever they are: `GRANT`, `REVOKE`, `ALTER DEFAULT PRIVILEGES`, `ALTER … OWNER TO` and `COMMENT ON`. They name relations without touching data. The test classifies each command of a literal separately, so a data statement in the same literal is still checked. BI-033's restore step also changes ownership and writes a database comment, which these keywords cover; any other command it adds that names a mapped relation is classified like any other statement, not exempted by module.

**Catalogue references** are exempt by rule too: a mapped relation name that appears only inside a string argument to a catalogue function (`to_regclass`, `has_table_privilege`, `has_schema_privilege`, `pg_relation_size` and similar), as in `review/grants.ts`, names the relation without reading its data. Each command is still classified on its own, so a data command in the same literal is checked. BI-033's provisioning check falls under this rule and needs no entries.

**Exempt entries** cover the few other statements that name tables without querying their data on an owner's behalf. Each is listed by file and fingerprint with a reason:

- the archive tooling's lock over a list of relations it builds at run time (`operations/archive.service.ts`). The list is not a literal, so the test cannot see the tables;
- any other DDL-only statement PR-A finds, each with its reason.

The migration runner's statements on `schema_migration` need no entry: `operations` owns that table, so they move into an `operations` repository in PR-B like any other owner's statements.

Archive's other statements are not exempt. It pages through `media_blob`, which moves to a media service in PR-E. Its update of `history_identity` is `operations`' own table, which moves in PR-B. BI-033's planned post-restore step is covered by the command-level exemptions for its ownership and comment commands, and by the [rollout paragraph](#migration-rollout-and-recovery) for its two data reads.

**Known gaps:**

- The scan covers `intake-server/src`. Tests and the standalone `scripts/*.cjs` setup tools may name any table: tests set up and inspect state, and the scripts provision grants.
- A table name held in a variable or passed to `sql.identifier` is not seen, nor is SQL assembled at run time.
- Fragments are seen where they are written, as statements of their producer. A consumer command whose relations all come from a spliced fragment is not classified itself: for example the `FOR UPDATE OF r SKIP LOCKED` claim in `media/figure-renders.ts`, whose tables come from `REQUEUE_CANDIDATES`. The `fragments` edges hold its imports; review checks where it lives.
- Access made by triggers is not seen. For example, the inbox insert in `agents/tools/inbox.ts` names only an agents table, but the trigger attached in migration `0030` reads capture's `capture_instruction` (body as of migration `0062`). Migrations and triggers stay unchanged; each owner PR's adversarial pass checks that every moved statement on a table with triggers keeps its operation, bindings and transaction.
- Table-free database effects are not seen. By the layer rules, advisory locks (`media/commands.ts`) are repository work, named for the lock, and transaction control is service work. Each owner PR's adversarial pass checks where they moved.
- A literal that only mentions a table in prose with an uppercase keyword before it would be a false positive. It is fixed by rewording or by an exempt entry with a reason.

Reviewers check the gaps; the test documents them in its header.

**ESLint** (root `eslint.config.mjs`, run by `pnpm lint:readability`) gives editor feedback for the import rules. It uses `@typescript-eslint/no-restricted-imports` with `allowTypeImports`, and reads `migratedModules`, `joined` and `fragments` from the map:

- Files matching `src/**/*.repository.ts` may not import `transaction` from `#/db/database.ts`, anything from `#/db/authority.ts` apart from its types, or any `*.service.ts` or `routes.ts` file, not even for types. A type both a repository and a service use lives in the repository or in a plain module.
- For each migrated module, files outside it may not import its `*.repository.ts` files, apart from `db`'s repositories and listed fragment producers.
- Within a migrated module, only `*.repository.ts` files may import table values from its own `schema.ts`. The one exception is `db/database.ts`, which imports `./schema.ts` as a namespace (`import * as schema`) to register the tables with Drizzle, and owns the `transaction` helper; it runs no queries on them. `@typescript-eslint/no-restricted-imports` cannot allow a namespace import while refusing named ones, so ESLint leaves that one file out of this rule. The policy test checks it instead: that file may import from `./schema.ts` only as that namespace. Side-by-side fixtures check that the namespace import passes and a named table import there fails.
- Imports of **another** module's table values are left to the policy test until PR-I. Their allowances come from `joined` entries and from legacy statements that stay in place between owner PRs, such as the media worker's claim importing `captureBatches` after PR-D and before PR-E. ESLint cannot follow per-statement allowances. PR-I, with the legacy list gone, adds that rule to ESLint, allowing each foreign value only in the files and for the names that `joined` entries and `fragments` producer entries give.
- Flat config replaces a rule's options rather than merging them, so the config builds one rule entry per module.

The list grows by one module per owner PR, so ESLint never fails code that has not moved yet. The policy test is the gate; ESLint is feedback only.

Rejected:

- **A report-only check until the end.** Months of in-flight work would add new violations that the last PR would have to chase.
- **Legacy entries keyed by file, table and access.** A new statement of the same kind in the same file would slip through, and two statements in one file that need different treatment could not be told apart.
- **ESLint alone.** It cannot see SQL text.
- **dependency-cruiser.** This is covered in the proposal's reuse assessment.

### Behaviour neutrality rests on tests and review

Mitch chose this approach on 2026-12-11, after three plan review rounds showed that a machine proof would be a tooling project of its own. A static comparison could not see bindings outside the literal, assembled fragments or table-free transaction control. A runtime SQL trace needed a preload in the base checkout, normalisation of fixture SQL, propagation through workers launched with clean environments, and stable value encoding.

The rule the refactor keeps is: **every statement runs unchanged, with the same bindings, on the same connection, in the same order within its transaction.** Each owner PR supports it with three kinds of evidence. None is a proof on its own.

1. **The tests run the same and pass.** Every test runs with the same outcome on the exact base and the exact head, in every tier. The PostgreSQL and process tiers run the real transactions, locks and workers, as [tests move with their code](#tests-move-with-their-code-into-the-test-kinds-layout) sets out.
2. **The diff reads as a move.** The SQL text sent to PostgreSQL moves byte for byte, including the whitespace inside a multiline literal; only the TypeScript around it may be re-indented. Reviewers read them with `git diff --color-moved=dimmed-zebra`. Any moved line that is not dimmed is a change, and the PR body explains it. The expected explanations are an exact-duplicate merge, a renamed parameter, or a changed import.
   Where moving a statement unchanged would break the [written-values rule](../../../../intake-server/CODE_GUIDELINES.md), the rule wins. A literal or SQL-computed value the statement wrote or limited a read by becomes a bound parameter that the service passes, equal to the old value. Each such text change is listed in `notes.md` and the PR body, with the old and new text and why the bound value is the same.
3. **An adversarial pass compares each service function with the code it replaced.** It is recorded in `notes.md` and checks:
   - the lock calls and their order;
   - where the transaction opens and closes, including savepoints;
   - the connection or pool each statement runs on;
   - the order of intent, send and checkpoint;
   - where events are published;
   - the bindings of every moved statement, including any parameter array outside the literal.

**Optional evidence: a PostgreSQL-tier SQL trace.** A PR may attach the SQL its PostgreSQL tests run, on base and head, as extra evidence for a risky module. It is not a gate, and its known limits are stated wherever it is used:

- it covers only statements the tests reach;
- fixture SQL with random names differs between runs;
- workers launched with an allowlisted environment are not traced.

PR-A does not build it. A PR that wants it adds a small test-only preload and removes it before merge, or records it in `notes.md` if it is worth keeping.

Rejected:

- **A static comparison of statement texts and builder chains.** It cannot see bindings outside the literal, assembled fragments or table-free transaction control.
- **A gating runtime trace.** It would be sound only after solving four problems: a preload pinned outside the tested checkout, normalisation of fixture identities, explicit propagation to every child launcher, and value encoding that shows swaps. That is a tooling project larger than PR-A; option A in the round 3 decision.

### One PR per table owner, in dependency order

Each owner PR moves every single-owner statement on that owner's tables, wherever it sits today. It creates the owner's repositories and services, splits or removes its `repository.ts` and `commands.ts`, and switches other modules' single-owner statements on its tables to its services. Joined statements move in the PR the [legacy conditions](#the-check-a-policy-test-with-statement-fingerprints-plus-eslint) assign them: a joined read in its consumer's PR, and a joined write in its written table's owner's PR. The PR also moves its own module's foreign single-owner statements into its repositories as carry-overs. This way, each table's single-owner SQL is gathered in its owner's PR, and that PR's legacy conditions hold.

The alternative, one PR per consuming module, would touch each table's SQL in several PRs and leave owners half-migrated between them.

Order (the [tasks](tasks.md) give the PR map):

1. **Rules, map and check** (PR-A).
2. **`execution` and `operations`** (PR-B). No `agents` code reads or writes these tables, and BI-041's PR-F split does not touch them.
3. After BI-041 PR-F has merged, which splits the `agents` and stage-output tests, and imports `operator-review/repository.ts`:
   - **`review` and `operator-review`** (PR-C).
   - **`capture`** (PR-D). It is the largest single file, and `processing`, `agents` and `media` read its tables.
   - **`media`** (PR-E).
   - **`processing`**, meaning every file outside `processing/match` (PR-F).
   - **`processing/match`**, a separate owner (PR-G).
   - **`agents`** (PR-H).
4. **`db`, `research`, every remaining module that reaches the database, ESLint for every module, and an empty legacy list** (PR-I).

Each PR runs after its predecessors because consumers call services that earlier PRs created. Where two owners read each other's tables, as `agents` and `processing` do, the first of them to move calls the other's existing functions until the other's PR replaces them.

### Tests move with their code, into the test-kinds layout

The change adds no product tests and changes no assertion.

- A colocated test of any kind named after a module that is split or renamed moves to follow its source. For example, a test of `capture/repository.ts` validation that becomes `capture/lots.service.ts` goes to `src/capture/lots.service.test.ts`, beside its source.
- Integration and functional tests are named after a seam or feature, so they keep their names and change only imports.
- A test that calls a function now split across a service and a repository calls the service, which does what the old function did.
- The placement checks from BI-041 and BI-060 reject a test whose suffix does not match what it needs to run.

Each owner PR shows that the same tests ran with the same results, using the evidence BI-041's move PRs use:

- **Names and outcomes.** For each tier, the multiset of test names with their outcomes (pass, skip, todo) equals the base. A test that still exists but now skips is a difference. The fast tier is compared locally. The PG and process tiers are compared from BI-041's tier-baseline workflow, dispatched for the exact base and for the exact head, each with every shard manifest its Baseline reports job lists verified to name its SHA. Ordinary PR CI tests the merge ref, not the head, so it is kept green as a separate gate and is not used as the comparison.
- **Collected files.** Every test file collected on the base maps to a file collected on the head, through the PR's rename map, and no file is collected twice or dropped.
- **Sequence tests.** For each seeded sequence harness in a moved or edited test file, the executed case tuples under `TEST_PROFILE=ci` equal the base, as BI-041's kit records them.

Two PRs have expected differences, which their bodies list by name; everything else, including every other case and collected file, must be equal:

- **PR-A** adds the new policy test and tooling tests.
- **PR-I** adds the policy case for a reintroduced `legacy` key and retires the policy cases that exercise legacy rules (relocation, counts, stale legacy entries). Every retained negative case must still fail as designed. `entries-shrink.cjs`'s tooling tests stay until PR-Z.

BI-041's rule that every SQL seam has a real integration test is met by the existing PG tests that call the services. No test per repository function is added. Where a moved statement has no test that reaches it, the PR's notes list it.

## State, authority and failure behavior

No persisted state, contract, migration, grant or runtime effect changes, so no state table is needed.

The invariants the refactor must keep:

| Invariant                                                   | Owner today                                 | How the change keeps it                                                                                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The global lock order in `ARCHITECTURE.md`                  | Each transaction's code                     | Lock statements become named repository functions. The service calls them in the same order. Review compares orders.                                                                       |
| One transaction per use case; callers pass their connection | `db/database.ts`, the use-case functions    | Services open or receive the same transaction. Repositories cannot import `transaction` (ESLint) and take the caller's pool or client as an argument, as the statement used before.        |
| Commit-ordered events and payload-bound idempotency         | `db/authority.ts`                           | Unchanged. Services call it; repositories may not.                                                                                                                                         |
| Statement text, bindings, order and connection              | Each statement                              | SQL text moved byte for byte, whitespace inside literals included, read as a moved diff. The adversarial pass compares bindings, connections and order. The full tiers run the moved code. |
| Restricted roles and grants                                 | Per-area `grants.ts`, later BI-033's matrix | Not touched. Privilege and ownership commands are exempt from the check command by command; no file or directory is exempt as a whole.                                                     |

One new failure mode is a runtime import cycle between services: for example `processing` services importing `agents` services, which import `processing` services. ES module cycles between modules that only export functions work. A cycle breaks only when a module runs code at import time that uses the other side. The guidelines already forbid imports that start work. Each PR runs the fast tier and starts the server in the process tier, which loads every module.

## Verification strategy

| Outcome or risk                  | Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | What it establishes                                                                                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every table has one owner        | The policy test's map-versus-migrations case                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | A new table cannot land without an owner                                                                                                                                 |
| SQL only in owners' repositories | The policy test, with fixture files for each failure case: a foreign read, a foreign write, an unmapped table, a stale entry of each kind, a second copy of a legacy statement in the same file, a changed predicate or lock option under an existing fingerprint, a foreign constant a `joined` entry does not name, and an import of another module's repository, other than a shared `db` repository, that is not a listed fragment. Passing cases: a type-only import, an import of a shared `db` repository, a privilege statement in any file, a listed joined statement, a listed fragment, an owner's own repository, and a legacy statement moved to another file with its variables renamed. Each failing case is checked by a mutation that removes its cause and sees the test pass. Further failing cases: a data command appended to a grant literal, a foreign view read, and a foreign constant import after its legacy statement is gone. `entries-shrink.cjs` has its own tooling tests for an added entry, a raised count, a second consumer under an existing fingerprint, an unreadable base (fails), a legacy statement moved to another file (allowed) and a legacy-to-joined move (allowed). | The check fails for the cases it claims, and only those                                                                                                                  |
| Fragments stay listed            | `entries-shrink.cjs` tooling tests: a relocated consumer passes, a new consumer of an existing producer fails                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | A fragment cannot gain a consumer unnoticed                                                                                                                              |
| Layer import rules               | ESLint on fixtures in the tooling tests, plus `pnpm lint:readability` on the real tree                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Editor feedback matches the gate                                                                                                                                         |
| Behaviour unchanged              | The moved diff and the recorded adversarial pass; the fast tier, `pnpm typecheck` and `pnpm lint` locally; the PG and process files that cover the moved module locally; the full PG and process tiers in CI. Test preservation as [tests move with their code](#tests-move-with-their-code-into-the-test-kinds-layout) describes, against the exact base.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | The same tests run with the same outcomes, and the tiers exercise the real transactions. Review, not a machine check, establishes that bindings and order are unchanged. |
| Lock and transaction order       | The adversarial pass and independent review of each owner PR, comparing each service function with the code it replaced                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Reviewed equivalence; no machine proof                                                                                                                                   |
| Docs match the code              | A search for every moved path across tracked Markdown, outside archives, with no stale match                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | No document points at a removed file                                                                                                                                     |

Limits:

- The check is a static scan with the gaps listed above.
- Process tiers prove that the server starts and runs its workers, not that every service's ordering is unchanged.
- No real-VM or real-inventory run is needed: the change moves no code on those boundaries apart from imports.

## Migration, rollout and recovery

There are no runtime effects, migrations or deployment steps.

- **Rollout.** PRs merge in the order above. Each can be reverted on its own until a later PR builds on its services.
- **In-flight work.** From PR-A on, new SQL goes in the owner's `*.repository.ts`. Each owner PR's body maps every old function to its new file and name, so other branches can follow on their next merge from `main`. Owner PRs should merge on the day they are green.
- **BI-041 and BI-060.** No delivery PR starts before BI-041's PR-B and PR-D merge. PR-C to PR-I of this change wait for BI-041's PR-F. All three merged, and BI-060 then moved every intake test next to its code, before PR-A started.
- **BI-033.** No path is exempted for it. Its privilege and ownership commands, and its catalogue reads, fall under the command-level rules. It has two data reads. The first is the migration ledger, `schema_migration`, which it reads after taking the migration lock (`bi-033-provision-grants-once` tasks), with the same query as `operations/compatibility.service.ts`'s `compatibleSchema()`. BI-033 runs it on its own client, which already holds the migration lock; existing callers such as startup keep their current connection and locking. `operations` owns that table, and BI-033's code sits in `operations` too, so no exemption is needed. The read goes through an `operations` ledger function on the caller's already-locked connection:

  - **BI-033 merges before PR-A.** The read is generated into the legacy list, and PR-B moves it into `operations/schema-migration.repository.ts`.
  - **BI-033 merges between PR-A and PR-B.** It puts the read in `operations/schema-migration.repository.ts` itself, as the rule for new SQL says, and PR-B builds on that file.
  - **BI-033 merges after PR-B.** It calls the ledger function PR-B created.

  The second is the post-restore check of the retained media store ID, which reads `media_store_identity` through `readMediaStoreIdentity()` (`media/store-identity.ts`), as `operations/archive.service.ts` does today. That table is `media`'s. Before PR-E, BI-033 calls that existing function; PR-E replaces it with a media service and switches every caller, BI-033's included. Either way the read runs on the connection BI-033 supplies, and there is no exemption.

## Risks and open decisions

- **Decided: the strict services rule.** Other modules use the owner's services; the exceptions are joined statements, fragment edges, carry-overs and `db`. Mitch left the choice to the plan's author on 2026-12-11, who kept the strict rule because it can be enforced by import path. The alternative and its cost are under [other modules use the owner's services](#other-modules-use-the-owners-services).
- **Conflict load.** About 186 files move, and most active changes touch `processing` or `agents`. Mitigations:
  - owner-sized PRs;
  - a merge on the day each is green;
  - an old-to-new map in each PR body;
  - the check telling in-flight branches where new SQL goes.
- **Ownership calls.** Some tables' owners are judgement calls (see the candidates table). A wrong call costs a later declaration move, not a behaviour change.
- **Evidence, not proof.** Moving a statement into a service could reorder it, rebind it or run it on another connection, and a change that no test observes could pass. The mitigations are the moved-diff reading, the adversarial pass's checklist, the full tiers on every PR and, where a module is risky, the optional PostgreSQL-tier trace. Mitch accepted this trade on 2026-12-11.
- **Pass-through service functions.** The strict rule adds thin functions. If they make up most of a service file, the PR records it in `notes.md`, so the rule can be revisited with evidence.
- **Follow-ups this change does not do:**

  - a schema-drift test comparing each `schema.ts` with the migrated database;
  - merging near-duplicate queries;
  - narrowing database grants by owner on top of BI-033's matrix.
  - module public surfaces: other modules importing only a module's services and named type or contract files, not just its repositories and table constants. Mitch approved this as a separate item to follow this change.

  The PR-Z notes list each with the item that owns it.
