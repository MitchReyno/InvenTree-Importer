# Intake server code guidelines

Read this file and the [shared guidelines](../CODE_GUIDELINES.md) before writing, changing or reviewing intake-server code, and follow the [implemented architecture](ARCHITECTURE.md) and [testing tiers](TESTING.md), which build on the [root testing guide](../TESTING.md). These rules cover server TypeScript/tests; they grant no inventory authority or new capability.

## Make decisions and effects visible

Keep validation, domain decisions, persistence and transport in their owning modules. Transactions should show ordered steps with named results, including authorization, locks, committed intent, send and checkpoint. Do not hide this order in compressed callbacks or generic retry helpers.

Write one statement/declaration per line and use branch braces. Name compound certainty/ownership checks; avoid nested ternaries and boolean chains whose refusal conditions cannot be explained locally. Named predicates retain explicit inputs.

Extract meaningful operations such as authority reads, prior-attempt validation or snapshot building. Keep cohesive invariants together; no size quotas or framework replacement for explicit sequencing.

The shared [patterns to avoid](../CODE_GUIDELINES.md#patterns-to-avoid) are explicit server review checks. In particular, use named request/domain types, distinguish integrity checks from runtime shape validation, keep authorization/storage/HTTP responsibilities separate, and classify unexpected infrastructure failures honestly.

Leave blank lines between functions and methods. Split mixed responsibilities at named domain boundaries while preserving transaction, lock, intent/send/checkpoint and publication order.

## Services and repositories

Code that reaches the intake PostgreSQL database is one of three kinds of file. [Data ownership](ARCHITECTURE.md#data-ownership) says which module owns each table.

- **`<aggregate>.repository.ts`** runs statements on its own module's tables. Each function takes the caller's pool or client and returns rows. A function that locks rows is named for the lock, such as `lockBatch`. Advisory locks are repository functions too, named for the lock. So is a notification sent inside a use case's transaction, such as the figure-render `pg_notify`: delivery is tied to that commit, so the service calls it on its own client, at the point the notification was sent before. A repository never opens or ends a transaction, calls `db/authority.ts`, validates input, makes domain decisions, builds contract DTOs or imports a service or route. Every value it writes or limits a read by comes from a parameter, or a storage mapping of one such as a digest of bytes it stores or a `BigInt` or hex conversion. The service computes states, codes, kinds, counts, defaults and page sizes and passes them in. Storage shape stays in the repository: literals in predicates (`WHERE state = 'running'`), `NULL` to clear a column, a generated row ID, the transaction's time (`now()`) as a write timestamp, or the statement's own time (`clock_timestamp()`) where writes must order by when they ran, not when their transactions began, such as a write made after a serialising lock, `coalesce(<parameter>, <column>)` to keep a column the caller leaves out, an atomic `<counter> + 1` or `<counter> - 1` on the row's own version, revision or attempt counter when the service calls it, a delay computed in the same statement from the row's own attempt counter, with the growth factor and cap passed in, a `CASE` on the row's own column that picks between parameters, and `LIMIT 1` on a read that wants one row.
- **`<aggregate or workflow>.service.ts`** runs a use case. It opens the transaction or takes the caller's, calls repository functions in a visible order, validates, decides, publishes events and returns DTOs. It holds no SQL apart from transaction control and reads that name no table: privilege and catalogue reads such as `has_table_privilege`, which the ownership map exempts. It imports no Drizzle table values.
- **A channel adapter** runs `LISTEN`, `UNLISTEN`, `NOTIFY` and `pg_notify` on a connection it owns or is given, keeps that connection's subscribe, send and cleanup order, and calls services for anything else.
- Every other file is plain logic and does not touch the database.

Reach another module's tables through its services, never its repositories or table constants. Type-only imports of its row types are fine. `db`'s repositories and `db/authority.ts` are shared by every module. A statement that names several owners' tables is a joined statement: a read goes in a repository of the module that runs it, and a write in a repository of the written table's owner. A function that returns SQL another module splices into its own statement stays in its owner's repository. The map lists each joined statement and fragment.

Name a repository after the aggregate whose tables it holds, and keep tables that change together in one file of about 5–15 functions. Merge two statements into one function only when their text and parameters are identical.

Modules move to this layout one owner at a time. Until a module is in the map's `migratedModules`, its existing SQL is listed under `legacy`. Never add a `legacy` or `exempt` entry: CI refuses any growth in them, and in the `joined` and `fragments` lists. Changing a legacy statement changes its fingerprint, so it counts as new SQL. Put new or changed SQL where the rules above place it, even before its module has moved:

- A statement on one owner's tables goes in a `*.repository.ts` file of that owner, created if needed. It needs no entry.
- A joined read goes in a repository of the module that runs it. A joined write goes in a repository of the written table's owner. List it under `joined`. CI accepts the entry only as a replacement for a removed legacy statement with the same access and tables, so a changed joined statement moves as you change it, and a new one is a design change.
- A fragment producer moves to its owner's repository and keeps its `fragments` entry. Its legacy entry goes, and it needs no `joined` entry, even when it names other owners' tables. A statement that splices a fragment keeps its `fragments` edge. A changed consumer or producer replaces the old edge. A new consumer fails CI.

`tests/db/table-ownership.policy.test.ts` enforces the ownership rules, and `pnpm lint:readability` reports the layer import rules in the editor. `node tooling/data-layer/ownership.cjs check` lists the ownership failures, `report <module>` lists the legacy entries in the module or naming its tables, including some that wait for later PRs: a joined read waits for its consumer's PR, a joined write for its written table's owner's, a fragment producer for its own module's, and a carry-over in a repository for its table owner's, and `generate` rewrites the map's generated lists after a move.

## Read queries and formatted code

Separate awaited query results from selection/projection when combining them obscures behavior. Use descriptive row/operation names across substantial scopes.

Format SQL templates with visible clauses and parameter arrays easy to compare with placeholders. Preserve immutable migration bytes.

An event API that ignores its listener's result (`createServer`, `process.on`, `request`) must not receive an async function, because a rejection the function does not catch ends the process. Wrap it with `settled` from `src/events/settled.ts` and say what an escaped failure means there, such as destroying the request or failing the worker.

Run `pnpm lint:readability` for the shared runtime TypeScript check, which also applies typescript-eslint's recommended and type-aware rules to `src`, then `pnpm format` and inspect the result. The readability autofix splits variable declarations and adds branch braces; Prettier expands blocks/types/arguments. Authors still explain predicates, separate responsibilities and lay out SQL strings. Tests should distinguish setup, action and independently expected effects.

## Verify changes

Behavior changes require the applicable typecheck, fast/contract and PG/process tiers in [TESTING.md](TESTING.md). Formatting-only edits need stability, generated-byte checks, types and affected tests; selected hosted CI remains merge evidence.

Preserve protected-target guards, retained identities/bytes and no-retry behavior during conflict resolution. Apply shared Markdown readability rules to server documentation, keeping observed evidence distinct from proposed capability.
