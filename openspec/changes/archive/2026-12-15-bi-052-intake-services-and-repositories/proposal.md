# Change proposal

## Problem and intended outcome

The intake server's SQL is spread through its logic files, and modules query each other's tables directly. The [architecture](../../../../intake-server/ARCHITECTURE.md) says modules "must coordinate … rather than query each other's SQL internals" and that "consumers do not query sibling catalogue SQL", but nothing checks it and the code has drifted:

- A schema change to one module's table can need edits in several other modules, and a reviewer cannot find every statement that touches a table without searching the whole server.
- Rules sit inside SQL-heavy files, so they can only be tested through PostgreSQL. That works against the [test kinds](../2026-12-12-bi-041-test-kinds-and-test-kit/) rule of testing each rule at the lowest kind that can observe it.
- The file named `repository.ts` holds use cases (validation, revision checks, locks, events), not data access, which is the opposite of what the name means in most TypeScript projects.

The outcome sought is the common service and repository convention, with table ownership enforced by a check:

- Each module keeps the SQL for its own tables in `*.repository.ts` files, one per aggregate.
- Its use cases (transactions, ordering, validation, events and DTOs) are in `*.service.ts` files.
- Other modules reach its data only through its services, apart from the exceptions the design lists (joined statements, fragment edges, carry-overs and the shared `db` repositories).
- A policy test fails when SQL for a table appears outside its owner's repositories, apart from reviewed exceptions. It is a best-effort guard with documented gaps, not a completeness proof.

Product behaviour does not change. The SQL text of every statement is kept, so this is a move and rename of code. Each PR shows that every test still runs with the same outcome, and review reads the diff as a move; Mitch chose tests and review over a machine proof on 2026-12-11.

## Change identity and linked items

- Change name: `bi-052-intake-services-and-repositories`. Branches and subjects use it, for example `refactor/intake-services-and-repositories-capture` and `refactor(intake-services-and-repositories): split capture into services and repositories`.
- Linked item: BI-052 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).
- Known issues: none fixed. The change finds and moves code; it does not fix a defect.

## Current behavior and evidence

Measured on `main` at `6257fce3` (2026-12-11) with a script that reads every migration and every non-test file under `intake-server/src`. It counts raw SQL by uppercase keywords followed by a known table name, and Drizzle use by imports of table constants from a `schema.ts`. Counts are approximate: SQL built from fragments, or a table named in a variable, is not seen.

- **Tables and owners.** The migrations create 175 tables that still exist, and one view. 135 of the tables, and the view, are declared with Drizzle in a module's `schema.ts`, which gives their owner; 40 more are owned by name prefix (`capture_`, `processing_`, `media_`, `agent_`, `executor_`, `manual_`, `research_`). Of the last three, `history_identity` belongs to `operations`, and `operator` and `target_context` to the shared `db` module.

  | Owner | Tables | Files touching any table | Table references | Files reading or writing another owner's tables |
  | --- | --- | --- | --- | --- |
  | processing | 37 | 51 | 538 | 30 |
  | agents | 17 | 34 | 375 | 28 |
  | media | 25 | 18 | 172 | 9 |
  | execution | 37 | 27 | 171 | 5 |
  | review | 17 | 21 | 89 | 13 |
  | capture | 27 | 11 | 87 | 5 |
  | db (shared) | 8 | 1 | 5 | 0 |
  | research | 1 | 1 | 2 | 0 |
  | operations | 1 | 6 | 20 | 6 |
  | header, records, live, operator-review, workers, dev | 0 | 10 | 35 | 10 |

  The `processing` row includes `processing/match`, which has its own `schema.ts`; the design treats it as a separate owner. 186 of the server's 505 source files touch a table (counted on 2026-12-14; first counted on 2026-12-11 as 180 of 466, with 170 tables).
- **Access across owners.** The largest flows:
  - `agents` reads 20 `processing` tables from 24 files, 7 `capture` tables from 15 files and 7 `media` tables from 7 files.
  - `processing` reads 12 `capture` tables from 16 files, 10 `agents` tables from 16 files and 9 `media` tables from 8 files.
  - `agents` **writes** 11 `processing` tables from four files: `agents/tools/handlers.ts` (attempts, messages, proposals, questions and their figures, images and matches), `agents/tools/question-dedupe.ts`, `agents/session/lot-delivery.ts` and `agents/session/group-turn.ts`.
  - Other writes across owners: `processing/attempts.ts` and `processing/session-attempts.ts` write `agent_session` and `agent_session_lineage`; `media/figure-renders.ts` writes two `processing_figure_*` tables; `review/part-attachments.service.ts` writes two `manual_transfer_read_*` tables that `execution` declares; `operations/designate.service.ts` writes three `execution` tables.
- **Joined statements.** 81 of the 348 raw SQL templates (in 47 files) name tables of more than one owner. Three of them write; the other matches of a write keyword were locking reads (`FOR UPDATE`). PR-A recounts the joined writes by their actual write target once owners are settled. `processing` has 36 of them, `agents` 25 and `media` 12. A behaviour-neutral refactor cannot split these joins, because one statement reads one snapshot and holds its locks together.
- **Two styles.** `capture`, `review`, `operator-review`, `media` and `processing` have a `repository.ts` (1,994, 392, 297, 117 and 55 lines). `capture/repository.ts` holds 33 functions, including validation (`applyRecordEdit`, `confirmFill`), lock functions (`lockCaptureForEdit`, `lockCaptureForInputs`) and snapshot reads. It is imported by 52 source files and 32 test files. The other modules write SQL inside their logic files; `processing/currentness.ts` has about 53 statements in 1,014 lines and `agents/tools/handlers.ts` 53 query calls in 3,489 lines.
- **`commands.ts` files.** `media/commands.ts` is mixed: it holds lock and revision primitives (`lockMediaRevision`, `advanceMediaRevision`), and `lockMediaBatch`, which also refuses archived batches and revision conflicts. `processing/commands.ts` (`startProcessing`, `cancelProcessing`), `review/commands.ts` (`runCommand`) and `processing/match/commands.ts` (`checkMatches`, `reopenMatch`) hold use cases.
- **Existing enforcement.** `src/capture/capture-boundaries.policy.test.ts` parses imports with the TypeScript compiler API to stop `capture` importing `operator-review`. Nothing checks table access.
- **References a rename must update.** 20 tracked Markdown files outside archives cite `*/repository.ts` or `*/commands.ts` paths: `intake-server/ARCHITECTURE.md`, `intake-server/src/processing/ARCHITECTURE.md`, `docs/agent-sessions.md` and the plans of nine active changes. 60 intake-server test files import a `repository` or `commands` module.

## Scope and non-goals

In scope, for `intake-server/src`:

1. **Rules and naming**, written into the intake-server code guidelines and architecture: what a repository, a service and a plain module may do, how files are named, which module owns each table, and how other modules reach another module's data.
2. **An ownership map and check.** A data file names the owner of every table. A policy test fails when a migration adds a table the map does not name, or when SQL or a Drizzle table import for a table appears outside its owner's repositories, apart from listed exceptions. Existing violations are listed as legacy entries that may only shrink. ESLint gives faster feedback on the import rules.
3. **Per-owner moves.** For each owner, every single-owner statement on its tables moves into its `*.repository.ts` files, its use cases move into `*.service.ts` files, `repository.ts` and the use-case `commands.ts` files are split and removed, and other modules' single-owner statements on its tables switch to its services. Joined statements are listed in the map: a joined read moves into its consumer's repository in that module's PR, and a joined write in its written table's owner's PR.
4. **Documents and active plans** that cite moved paths are updated in the PR that moves them.

Non-goals:

- Changing any SQL statement, query result, lock, transaction boundary or statement order. Statements move with their text unchanged; only exact duplicates are merged, and each merge is listed.
- Converting raw SQL to the Drizzle builder or the reverse, or adopting a SQL-first code generator. The [reuse assessment](#reuse-and-dependency-assessment) explains why.
- Splitting joined statements, or publishing database views for other modules.
- Enforcing ownership with per-module database roles or schemas. BI-033 (`bi-033-provision-grants-once`) owns the grant matrix; narrowing grants by owner would be a separate change on top of it.
- Adding a test per repository function. Existing tests cover the moved code; the check's own tests are new.
- The frontend, contracts, media-decoder and backend packages.
- A schema-drift test comparing `schema.ts` declarations with the migrated database. It is a useful follow-up, recorded in the design's risks.

Authorization: this plan grants no provider, inventory, deployment or external-messaging authority.

## Reuse and dependency assessment

The goal is a file convention and an ownership check, so the questions are which convention to follow and what to build the check with. No runtime dependency is needed.

| Option and version | Goal fit and strengths | Limitations, risks and adoption cost | Primary evidence (checked 2026-12-11) | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| **Service and repository files per aggregate** (the NestJS-style `*.service.ts` and `*.repository.ts` convention, as functions) | The convention most TypeScript contributors know. The suffix tells a reader and a linter which layer a file is in. Fowler's Repository pattern and the DDD rule of one repository per aggregate root give the grouping. | More files: about 10–15 more in `processing`. Every `repository.ts` and three `commands.ts` files are renamed. Fowler's Repository returns domain objects; here a repository returns rows, which is how TypeScript projects use the name. | [Repository](https://www.martinfowler.com/eaaCatalog/repository.html), [Table Data Gateway](https://www.martinfowler.com/eaaCatalog/tableDataGateway.html), [persistence layer design](https://learn.microsoft.com/en-us/dotnet/standard/microservices-architecture/microservice-ddd-cqrs-patterns/infrastructure-persistence-layer-design) | None for the naming. Whether the grouping by aggregate gives readable file sizes is checked per owner PR. |
| **Keep `repository.ts` as the operations file, add `queries/` folders** | Fewer renames. | Keeps a name that means the opposite of its common use, so readers and agents keep misreading it. Mitch preferred the full convention (2026-12-11). | This repository: `capture/repository.ts` | – |
| **Rename `repository.ts` to `operations.ts`, add `queries/`** | Clear names, no clash. | A project-specific convention a new reader has to learn; no linter shorthand. | – | – |
| **Module data ownership (modular monolith)** | Each module reads and writes only its own tables; others go through its public interface. Matches the architecture's existing rule. | Joined reads across owners need an exception or views; enforcement is the hard part. | [Data boundaries in a modular monolith](https://milanjovanovic.tech/blog/how-to-keep-your-data-boundaries-intact-in-a-modular-monolith), [data ownership and consistency](https://binaryigor.com/modular-monolith-and-microservices-data.html) | How many joined reads remain after the moves; the map lists them. |
| **Check with the TypeScript compiler API** (`typescript`, already a dev dependency) | Finds imports, string and template literals reliably; `src/capture/capture-boundaries.policy.test.ts` already uses it. Runs in `test:policy`. | Custom code. SQL assembled from fragments or table names held in variables is not detected. | `intake-server/src/capture/capture-boundaries.policy.test.ts` | None. |
| **ESLint `no-restricted-imports`** (ESLint already configured) | Editor feedback for import rules, with `allowTypeImports` for type-only use. | Cannot see SQL text or table names inside strings. | [ESLint rule docs](https://eslint.org/docs/latest/rules/no-restricted-imports); root `eslint.config.mjs` | None. |
| **dependency-cruiser** | Import-graph rules with a mature rule language. | A new dependency for what two existing tools already cover; cannot see SQL either. | [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) | – |
| **sqlc or pgtyped** (SQL-first generated functions) | Type-checks raw SQL against the schema. | Thinly maintained TypeScript support (sqlc's TS plugin launched as a preview in 2023; pgtyped's last release was March 2025), no query composition, and a rewrite of about 1,100 call sites. Changing how queries are written is not this change's goal. | [sqlc TypeScript preview](https://sqlc.dev/posts/2023/12/04/preview-typescript-support-with-sqlc-gen-typescript/), [pgtyped releases](https://packages.ecosyste.ms/registries/npmjs.org/packages/@pgtyped%2Fcli/versions) | – |

Recommendation: adopt the service and repository convention, with module data ownership as the boundary rule. Build the check on the TypeScript compiler API inside `test:policy`, with ESLint `no-restricted-imports` for fast feedback on imports. Keep Drizzle and the explicit SQL exactly as they are. Reject dependency-cruiser because existing tools cover the same rules, and the SQL-first generators for the reasons in the table.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. The change declares `skip_specs: true`: it is a behaviour-preserving refactor with a new policy test and documentation. The rules live in the intake-server code guidelines and architecture, not in a product spec.

## Impact and dependencies

- `intake-server/src`: every module that touches a table. About 186 files change, and `capture/repository.ts`, `review/repository.ts`, `operator-review/repository.ts`, `media/repository.ts`, `processing/repository.ts`, `media/commands.ts`, `processing/commands.ts`, `review/commands.ts` and `processing/match/commands.ts` are replaced.
- Intake-server tests: import paths change; tests named after a moved module move with it, under the [intake tests-by-name layout](../2026-12-13-bi-060-intake-tests-by-name/design.md#location-rules). One new policy test with fixtures.
- Root `eslint.config.mjs`, a new ownership map in `intake-server`, and `intake-server/package.json`'s `test:policy`.
- Documentation: `intake-server/CODE_GUIDELINES.md`, `intake-server/ARCHITECTURE.md`, the module architecture files (`processing`, `agents`, `execution`, `research`), `docs/agent-sessions.md`, and the active plans that cite moved paths.
- **Prerequisites** (satisfied: BI-041 is Done, and BI-060, `bi-060-intake-tests-by-name`, then moved every intake test next to its code). BI-041 (`bi-041-test-kinds-and-test-kit`):
  - PR-B (intake tests moved by kind) and PR-D (shared test kit) merge before any delivery PR here, so tests move once, into their final layout, and the kit's helper moves do not collide with these PRs' import edits.
  - PR-F (the `synthetic-lead.test.ts` and `pg/stage-outputs.test.ts` splits) merges before this change's PR-C and every later PR, because those tests exercise and import the code those PRs move, including `operator-review/repository.ts`.
- **Coordination.** Most active changes touch `processing` or `agents`. Each owner PR is a mechanical move that should merge on the day it is green, and its body maps old functions to new files. From PR-A on, the check refuses new SQL outside the owner's repositories, so in-flight branches put new statements in a `*.repository.ts` file of the owner even before that owner's PR, as the guidelines will say. BI-033's grant code is not exempted by location: its privilege and ownership commands are exempt command by command, like any others.

## Open decisions and assumptions

- **Decided: other modules call only the owner's services.** This is the convention's usual rule, and it can be enforced by import path. The cost is some thin service functions that only pass a read through. The alternative, letting other modules call an owner's read-only repository functions, avoids those but cannot be checked by import path, because a repository file holds reads and writes. The design and tasks are written for the strict rule. The exceptions are the design's joined statements, fragment edges, carry-overs and the shared `db` repositories. Mitch left the decision to the plan's author on 2026-12-11, and the strict rule was kept: the check and ESLint can enforce it by import path, and a read-only repository exception could not be checked that way.
- **Assumed:** files stay flat at module level with their suffix; existing subfolders (`processing/match`, `agents/session`, `agents/tools`, `agents/model-catalog`, `execution/effects`, `execution/attachments`) stay. A module may add an aggregate subfolder in its own PR if its file count makes the flat folder hard to read, and records it in `notes.md`.
- **Assumed:** implementation starts only after BI-041's PR-B and PR-D have merged, as recommended on 2026-12-11. Satisfied: BI-041 and BI-060 had both merged when PR-A started on 2026-12-14.
