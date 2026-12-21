# Implementation notes

In progress: PR-A (task 1) started on 2026-12-14.

## Changes to the plan

PR-A, 2026-12-14:

- **Test layout.** BI-060 (`bi-060-intake-tests-by-name`) merged after the plan and moved every intake test next to its code. The policy test is `intake-server/tests/db/table-ownership.policy.test.ts`, a cross-area test, not `tests/policy/local/db/table-ownership.test.ts`. Its fixtures are in-memory trees built in the test, not fixture directories. The design's example path and the BI-041 prerequisites now say so.
- **Analyser location.** The check is `tooling/data-layer/ownership.cjs` with types in `ownership.d.cts`, shared by the policy test and a CLI (`check`, `generate`, `report <module>`). The ESLint config is `tooling/eslint/data-layer.mjs`.
- **Map shape.** `owners` is grouped by module: `{ "<module>": { "tables": [...], "decisions": { "<table>": "<reason>" } } }`, which keeps each module's tables together for review.
- **Runner tables.** Tables the runner creates are counted only from `operations` files, so the SQLite stores' `CREATE TABLE` statements create no mapped relations.
- **Relation keywords.** `USING` names a relation, as in `DELETE … USING`, alongside `FROM`, `JOIN`, `INTO`, `UPDATE` and `TABLE`.
- **Changed exceptions are replacements.** The shrink check accepts a changed joined statement in place of a removed legacy statement with the same access and tables, and compares each fragment producer's total consumer count instead of individual edges, so a changed consumer or producer is a replacement. A producer is keyed by its owner and fingerprint, and a changed one replaces a removed producer with the same owner and name. The design's shrink rules say so. Without this, an ordinary edit to a joined read or a fragment consumer could not land.
- **Repository imports in the policy test.** The analyser also refuses a repository's value imports of services, routes, `transaction` and `db/authority.ts`, including literal `import()` calls, which ESLint's import rule cannot see. ESLint keeps the static cases as editor feedback.
- **Shrink check on push.** `entries-shrink.cjs` also runs on pushes, comparing with `github.event.before`, so a direct push cannot grow the lists.
- **ESLint blocks per directory.** Relative import specifiers differ per directory, so the config emits one block per directory and file kind, not per module. Type-only imports are allowed in every pattern except a repository's import of a service or `routes.ts`, which PR-B's round 4 closed.
- **CI path selection.** `.github/scripts/ci_paths.py` selects the intake jobs for changes under `tooling/data-layer/`.
- **Counts.** On 2026-12-14 the migrations create 175 tables and one view; 186 of 505 source files touch one. The proposal and design counts are updated.

## Unexpected challenges

- **Executors that looked like fragments.** Functions that return the result of an awaited query (`matchValidationDigest`, `ackedSeq`) were first counted as fragment producers. The analyser now ignores awaited calls when following splices, which took the producer list from 96 to 40; each remaining one was checked by hand.
- **Formatting check in a fresh worktree.** `pnpm test:formatting` needs the backend's pre-commit, so a fresh worktree needs `uv sync --project backend` first.

## Decisions made during implementation

- **2026-12-11T12:45+11:00, review scope and bar:** agreed before the first plan review round.
  - **Scope.** The plan must cover:
    - the service, repository and plain-module rules and file naming;
    - an owner for every live table, and a rule for deciding disputed owners;
    - cross-module access, joined statements and the `db` exception;
    - the ownership check, its legacy list and ESLint feedback;
    - proving each move leaves SQL, locks, transactions and tests unchanged;
    - the PR order and its coordination with `bi-041-test-kinds-and-test-kit` and `bi-033-provision-grants-once`.
  - **Non-goals:** changing any SQL, splitting joins, database views, grant narrowing, new product tests, other packages.
  - **Blocking bar.** A finding blocks if it would:

    - let a PR change behaviour while passing its gates;
    - leave a table, module or cross-module access the plan does not cover;
    - rest on a repository fact that is wrong;
    - leave a task undeliverable as written, or put one task in two PRs;
    - conflict with the merged or planned `bi-041-test-kinds-and-test-kit` work.

    Wording and minor consistency findings are fixed when cheap and do not block. The plan touches no deployed path until its PRs land, so the bar is set for a plan.

- **2026-12-11T14:05+11:00, behaviour neutrality (decision by Mitch):** option B. Behaviour neutrality rests on test preservation on the exact base and head, a moved-diff reading and a recorded adversarial pass, not a machine proof. The ownership check is a best-effort guard with documented gaps. A PostgreSQL-tier SQL trace is optional evidence, not a gate. Rejected: option A, a hardened runtime trace built as its own first PR, because it is a tooling project larger than the refactor's first PR, and rounds 2–3 showed it would need several more rounds to be trustworthy.

- **2026-12-11, strict services rule (Mitch delegated the decision):** kept. Other modules call only the owner's services, with the design's listed exceptions. It is enforceable by import path, which the read-only-repository alternative is not, and the design and tasks were already written for it. The cost is some thin pass-through service functions.

- **2026-12-14, ownership decisions (task 1.2.1):** recorded with reasons in the map. `manual_transfer_read_intent` and `manual_transfer_read_result` move to `review`; `processing_group_control_cursor` moves to `agents`, which alone writes and reads it as session bookkeeping; `agent_session_lineage` moves to `processing`, whose lot-group claim creates every group lineage; `processing_match_own_part` goes to `processing/match`. In review round 4, `processing_figure_render` and `processing_figure_blob_release` moved to `media`, whose `figure-renders.ts` owns the render queue and alone writes both. `processing_question_basis` and the remaining `processing_*` candidates stay with `processing`, and the deployment tables stay with `execution`. `history_identity` and `schema_migration` belong to `operations`.

- **2026-12-14, PR-A review scope and bar.** Recorded before the first round.
  - **Scope:** the ownership map is complete and its decisions follow the design's rule; the analyser finds each failure the design lists, and passes the real tree; the ESLint rules refuse the design's imports and allow the listed exceptions; `entries-shrink.cjs` refuses growth and allows moves; the docs state the rules and where new SQL goes.
  - **Non-goals:** moving any SQL; the analyser's documented gaps (tests and scripts, dynamic SQL, triggers, table-free effects); performance of the check.
  - **Blocking bar:** tooling bar. A finding blocks if a later owner PR (B to I) or ordinary new work on `main` would hit it: a false failure on code the plan allows, a missed failure the plan relies on the check to catch, a shrink check that lets the lists grow, or a doc that tells authors the wrong place for SQL. Edge cases outside that become Low known issues.

## Open items

Known issues from PR-A's review, all Low, each with a TODO at its site:

- \#816: a bare import passes ESLint's fragment allowance.
- \#817: a whole-module import of a file that re-exports `transaction` is not resolved.
- \#818: DDL on a non-public schema is read as a table named for the schema.
- \#821: the fragment producer exception can cover an identical direct query.
- \#823: a same-module copy of a fragment producer passes as the original.
- \#826: an import through a file that re-exports a repository function passes.

Decision pending, from PR-B's review rounds:

- Build PR-B's three placement checks into the policy test, so PR-C to PR-I meet the same rules mechanically:

  - repositories bind only their parameters;
  - services run no application SQL;
  - a file that passes a connection to a service is a service.

  Each review round of PR-B found more cases of one of these rules. Until the decision, each owner PR runs the same checks by hand and records them in its adversarial pass.

## Review rounds

### Adversarial pass before round 1 (2026-12-11T12:55+11:00)

- **What was tried:**
  - Followed a joined read from a module that moves late through each earlier owner PR's acceptance line.
  - Checked `processing/match` against a "module finished" claim in PR-F.
  - Checked each consumer list against the inventory.
  - Checked whether PR-B and PR-C touch code that BI-041's PR-F splits tests for.
- **What was found and fixed:**
  - "No legacy entries remain for the owner" could not hold while later modules' joined statements name its tables. The design now states two exact legacy conditions per owner, checked for each module in `migratedModules`.
  - `processing/match` is now its own owner, so PR-F can finish `processing` before PR-G.
  - Two consumer lists in tasks 4 and 5 were corrected against the inventory.
  - The scan's boundary (`src` only, not tests or `scripts/`) is stated.
- **Nothing else found:** PR-B and PR-C touch one `processing` file and one `media` file for imports only, and no `agents` file.

### Round 1 (2026-12-11, GPT-6.2 Sol, reviewed `09d51635`)

Eight blocking findings, all accepted:

1. Use cases that write tables whose owner moves later (Review's `command` and `outbox` inserts, designation's `target` update). Added carry-overs for reads and writes.
2. Joined Drizzle statements need foreign table constants. `joined` entries are now per statement, name the constants and the row locks, and authorise only those imports.
3. Legacy entries keyed by file, table and access could hide a new statement. Entries are now keyed by fingerprint with a count, and `entries-shrink.cjs` stops the lists from growing.
4. The SQL comparison erased interpolations and counted Drizzle calls. It now matches every occurrence by full text, with the connection expression, and stays until PR-Z.
5. Operational SQL: `schema_migration` is now mapped to `operations`. Archive's `media_blob` reads and `history_identity` update move with their owners. The dynamic relation lock is a listed exemption.
6. SQL fragments spliced into another module's statement now have their own listed exception.
7. `processing_match_own_part` is migration-only and written by Match. The ownership rule now covers raw-only tables, with this one as a candidate for `processing/match`.
8. Test preservation now compares names with outcomes, collected files through the rename map, and sequence tuples under `TEST_PROFILE=ci`, against all seven base reports.

Impact check before round 2:

- Readers of the fingerprint: the legacy, joined, fragment and exempt entries, and `entries-shrink.cjs`. Including interpolation source would have broken moves that rename variables. Fingerprints are now shape-based, and the comparison script keeps full text.
- Siblings: `entries-shrink.cjs` compared entries by file, which would have refused carry-overs that move file. It now compares by fingerprint. Listed grant exemptions would have blocked BI-033's new grant code under the shrink rule; privilege statements are now exempt by keyword.
- Ordering: carry-overs let any owner move first, so the PR order is unchanged.
- Search used: `grep -n "joinedReads\|shrinking-legacy\|ESLint's module list\|sql-inventory\|test-name"` across the change. Every match was updated.

### Round 2 (2026-12-11, GPT-6.2 Sol, reviewed `83533f4a`)

Eight blocking findings and one minor one, all accepted. Rounds 1 and 2 both found gaps of one class: a static comparison could not prove behaviour unchanged. The cases were bindings outside the literal, nested and assembled fragments, table-free transaction control, and multi-command literals. Following the review-loop rule, the cases were not patched one by one; the design changed instead.

- **Design change.** Behaviour neutrality is now proved from the SQL the tests actually run. A test-only preload traces every query per test file and connection, with bindings tokenised, on the exact base twice and the exact head. Files whose two base runs differ are reported as unstable. The static comparison script is gone. This answers findings 3, 4 and 8, and the trace runs serve as the exact-head test-preservation evidence.
- Finding 1: a legacy entry records the foreign constants its statement uses, so unchanged joins and carried inserts pass; the `db` repository exception is in both the test and ESLint.
- Finding 2: a joined write moves in its written table's owner's PR and stays where it is until then. Joined writes are counted by actual write target.
- Finding 5: views (`processing_lot_work`) are owned relations, with raw and `pgView` use covered.
- Finding 6: `entries-shrink.cjs` fetches the exact base and fails closed; `joined` and `fragments` additions must transfer one for one from legacy.
- Finding 7: literals are classified per command; privilege and ownership commands are exempt by keyword, including BI-033's restore step's ownership and comment commands.
- Finding 9: Task 9's search is narrowed, and Task 10 removes the transitional tools.

Impact check before round 3:

- Readers of the legacy conditions: the per-owner gates and Task 1's fixtures. The joined-write rule contradicted both conditions, so they now name joined writes waiting for their owner.
- The trace's readers: the owner gates, test preservation and Task 1. Child processes started with an explicit environment drop `NODE_OPTIONS`; this is now a stated, measured limit.
- Siblings: `sql-inventory.cjs` was referenced in the design, tasks and evidence list. A search for `sql-inventory` now matches only this history.

### Round 3 (2026-12-11, GPT-6.2 Sol, reviewed `72a9320e`)

Eight blocking findings and one minor one. Three are fixed:

- Finding 6: each joined occurrence now has exactly one delivery PR: its written table's owner for a write, its consumer for a read. The standard move uses that assignment.
- Finding 8: BI-033's code is no longer exempted by location; its commands are classified one at a time.
- Finding 9: Task 1's acceptance points at the trace section and verification row 4.

Five are open, pending Mitch's decision on how much the plan should prove:

- **The trace's deliverability** (findings 1–4). The base checkout has no preload. Fixture SQL embeds random database and role names. Workers launched with an allowlisted environment drop the trace. First-appearance tokens hide some swaps and constant changes. Connection roles are not compared.
- **The static check's completeness** (findings 5 and 7). Fragment edges need stable identities to move, and commands whose relations come only from a fragment, or that are table-free advisory locks, are not classified.

The loop is not converging. Rounds 1–3 found 24 blockers, and two classes recur: the static check's completeness, in all three rounds, and the precision of the proof of behaviour neutrality, in rounds 2 and 3.

After Mitch chose option B (2026-12-11T14:05+11:00):

- Findings 1–4 (trace deliverability) no longer apply: the trace is optional evidence, its limits are listed, and PR-A does not build it.
- Finding 5: fragment edges now have stable identities (producer and consumer module and function), may relocate files, and cannot gain consumers.
- Finding 7: commands whose relations come only from a fragment, and table-free effects such as advisory locks and savepoints, are listed as known gaps that review covers.

Impact check before round 4:

- Readers of the removed trace: the owner gates, the standard move, Task 1, the verification table, the evidence list, Task 10, the proposal and the index entry. A search for `trace` now matches only the optional-evidence paragraph and this history.
- `entries-shrink.cjs`'s `fragments` rule changed from fingerprint transfer to edge identity; Task 1.7's tooling tests now cover relocation (allowed) and a new consumer (fails).
- Task 1's checklist was renumbered after removing 1.7; no other section cites those numbers.

### Round 4 (2026-12-11, GPT-6.2 Sol, reviewed `18a7eb97`, option B bar)

Six blocking findings and one minor one, all consistency or deliverability problems left by the option B rewrite, plus one count. All fixed:

1. A joined write moving to its written table's owner changes its fragment consumer's module. Edges may now transfer one for one with their consuming statement.
2. ESLint could not honour legacy allowances for foreign table imports. That rule is left to the policy test until PR-I, and the `db` exception is explicit in ESLint.
3. Transaction control is now service work (archive's snapshot, Operator Review's savepoint); table-free locks stay repository work.
4. Catalogue-only references (`to_regclass('public.…')`) are exempt by rule, so BI-033 needs no new exempt entries.
5. The proposal now says three of the 81 joined templates write; the others were locking reads.
6. Task 1's outcome no longer promises a proof tool.
7. The owner gates now name the base and head dispatches, the binding and connection checks, and PR-I's expected policy-case difference.

Impact check before round 5:

- The service rule "no SQL text" had two readers: the layer table and the check's gaps. Both now carve out transaction control.
- The fragment transfer touches `entries-shrink.cjs` and Task 1.7's tests; both are updated.
- The ESLint change touches the design's ESLint list and PR-I; Task 9 says ESLint is turned on for every module, and the design names the rule PR-I adds.
- The catalogue rule sits beside the privilege rule; both classify per command.

### Round 5 (2026-12-11, GPT-6.2 Sol, reviewed `dedd1655`, option B bar)

Five blocking findings, all narrow edge cases. All fixed:

1. Fragment edges are now identified by the consuming statement's fingerprint, not its function, so extraction within a module and module-scope consumers keep their edges; a copy left behind fails by count.
2. `db/database.ts` registers every schema with Drizzle; it has a narrow ESLint exception for namespace imports.
3. The BI-033 rollout line now points to the command-level rules.
4. Command-line arguments such as `pg_dump`'s `--exclude-table-data=public.…` are not classified as SQL.
5. PR-I's policy-test additions and retirements are listed, product tests stay exactly equal, and the shrink tool's tests stay until PR-Z.

The rounds went from 8, 8 and 8 blockers to 6 and then 5 narrower ones. After round 5, Mitch asked for review rounds to continue until one finds no blocking issue.

### Round 6 (2026-12-11, GPT-6.2 Sol, reviewed `83587f44`, option B bar)

Four blocking findings, all fixed:

1. Fragment producers include private functions and module-scope constants (`VIEW_REFERENCED`), identified by fragment fingerprint, not name or file. A private producer that gains a consumer in another module becomes an export of its owner's repository. A fixture covers the media sweep and requeue split.
2. ESLint cannot allow a namespace import while refusing named ones (checked by the reviewer with the installed plugin). ESLint leaves `db/database.ts` out of that rule, and the policy test checks its single namespace import.
3. BI-033's migration-ledger read goes through an `operations` ledger function, with the path for each landing order spelled out; no exemption.
4. PR-I's policy-case additions and retirements are in the design's canonical test-preservation rule, and its acceptance says every retained negative fixture still fails.

Impact check before round 7:

- Readers of the edge identity: the fragments section, `entries-shrink.cjs` and Task 1.2.3 and 1.7. Task 1.2.3 now inventories private and constant producers; 1.7's fixtures already cover moved consumers and left-behind copies.
- The ESLint exception's readers: the ESLint list and the policy test's fixtures; both name the namespace case.
- Test preservation: the design's rule, the owner gates and Task 9 now say the same thing.

### Round 7 (2026-12-11, GPT-6.2 Sol, reviewed `f287c6fc`, option B bar)

Three blocking findings and one minor one, all fixed:

1. A legacy consumer (the agent wake scan, which moves in PR-H) may import its listed producer from Match's repository after PR-G, tied to its legacy fingerprint, with a fixture rejecting an unlisted caller.
2. Capture's and media's caller-facing lock functions stay services, because they validate, refuse and publish; only their SQL and lock primitives move into repositories.
3. BI-033's second data read, the media store identity, goes through `readMediaStoreIdentity()` before PR-E and the media service after.
4. PR-I's outcome names the permanent exceptions separately from the legacy allowances.

Impact check before round 8:

- The fragment import rule's readers: the design's services and ESLint sections, and Task 1.7. ESLint already leaves foreign imports allowed by legacy statements to the policy test, so the legacy consumer case needs no ESLint change.
- Siblings of the lock-function fix: a search for "lock" in the task scopes found the capture and media cases fixed here. The other owner tasks keep the standard move's rule that use cases go into services.

### Round 8 (2026-12-11, GPT-6.2 Sol, reviewed `b73e60bf`, option B bar)

Three blocking findings and one minor one, all fixed:

1. Fragment edges themselves let a consumer's file import its producer until the consumer's PR, which covers `replacedNoteSql()`'s caller, a consumer with no legacy entry of its own.
2. Task 2 applies the standard move to `operations` as well as `execution`, including its joined read `priorDesignation()`; both modules join `migratedModules` in PR-B.
3. Repositories take the caller's existing query port, pool or client, as the statement did before; a move never adds a checkout or a transaction.
4. `lockCaptureSubjectHeads` is a repository primitive; the proposal describes `media/commands.ts` as mixed; Review's media revision lock keeps a thin service.

Impact check before round 9:

- The "caller's client" wording had readers in the layer table, the invariant table and the guidelines task. The invariant row now says callers pass their connection.
- Other modules with no later PR: `operations` was the only owner without one. `db` and `research` are in PR-I, and the table-less consumers are listed there too. Checked against the PR map.

### Round 9 (2026-12-11, GPT-6.2 Sol, reviewed `c362b171`, option B bar)

Four blocking findings and one minor one, all fixed:

1. `fragments` entries record the foreign Drizzle values a producer uses (`attemptNotHeld()` uses `processingAttempts` and `processingJobs`); both the policy test and PR-I's ESLint rule allow them in the producer's file only.
2. PR-C now waits for BI-041's PR-F, because the stage-outputs split imports `operator-review/repository.ts`; PR-C updates the split files.
3. The `capture-boundaries` audit is retargeted in PR-D, which deletes the file it reads, keeping its case names and nonempty-scan assertion.
4. Inbox's transaction-owning projections had no task. A search for database use and transaction control found three more uncovered modules, `attention`, `dev` and the root `main.ts`. PR-I now owns all of them, and reruns the search.
5. PR-B's summary matches Task 2's full `operations` scope.

Impact check before round 10:

- The search used: `grep -rlE "queryDatabase|executeDatabaseQuery|\.query\(|PoolClient|from 'pg'"` and `grep -rlE "SET TRANSACTION|BEGIN|SAVEPOINT|transaction\("` over `intake-server/src`. Matches by module: agents, attention, capture, db, dev, execution, header, inbox, live, media, operations, operator-review, processing, records, research, review, workers and the root `main.ts`. Each is now owned by a task: Task 2, 3, 4, 5, 6, 7 or 8 for owners, and Task 9 for the rest.
- The PR-F prerequisite moved from PR-D to PR-C. Its readers are the task map, PR map, plan context, the design's order and BI-041 coordination, the proposal and the index entry, all updated.

### Round 10 (2026-12-11, GPT-6.2 Sol, reviewed `adb3affd`, option B bar)

Two blocking findings and two minor ones, all fixed:

1. The check's failure rule and PR-I's ESLint rule now include the `fragments` producer allowance added in round 9.
2. The layer rules and PR-I's search are scoped to the intake PostgreSQL data layer. The guest credential store and the media dispatcher's lock use SQLite; they are named out of scope, and PR-E and PR-H confirm they are unchanged.
3. The capture audit's retarget names the files it scans and asserts both a nonempty file set and nonempty parsed imports.
4. The BI-033 paragraph no longer implies `compatibleSchema()` takes the migration lock.

Impact check before round 11:

- The `fragments` allowance now has three readers (the fragments section, the check's failure rule and PR-I's ESLint rule), and all three name it. A search for "joined\` entr" across the design and tasks found no other rule that lists import allowances.
- Scoping to PostgreSQL affects the layer table, PR-I and Tasks 5 and 8; all four are updated.

### Round 11 (2026-12-11, GPT-6.2 Sol, reviewed `69939d8b`, option B bar)

One blocking finding and two minor ones, all fixed:

1. Operator Review's statements read only review's tables, so they move into review repositories and go through review services. It gets no repository of its own unless PR-C finds a statement spanning several owners.
2. The capture audit scans `*.service.ts` and `*.repository.ts` recursively and asserts that the record-edit entry point's file is scanned.
3. The archive paragraph points to the command-level exemptions and the rollout paragraph for BI-033's post-restore step, instead of saying it adds grants only.

Impact check before round 12:

- "Modules with no tables may have a joined-only repository": the design's joined section lists `operator-review` as allowed to, which remains true; Task 3 now says it needs none today.
- No other section describes BI-033's post-restore step.

### Round 12 (2026-12-11, GPT-6.2 Sol, reviewed `e8a554ca`, option B bar)

Two blocking findings and one minor one, all fixed:

1. PostgreSQL notification commands had no allowed home. The layer rules add channel adapters, which keep `LISTEN`, `UNLISTEN` and `pg_notify` on their own connection; PR-E and PR-H confirm the two existing ones keep their order and cleanup.
2. The `schema.ts` allowance is limited to declarations, with a fixture that rejects a runtime query in a schema file.
3. The capture audit covers both the record-edit dispatch and its handler.

Impact check before round 13:

- Readers of the layer table: the guideline section Task 1 writes (it copies the table) and the services rule. The services rule did not mention channels; it is unchanged.
- A search for `LISTEN|pg_notify|NOTIFY` in `intake-server/src` found three channel adapters (`media/figure-render-consumer.ts`, `agents/provider-status-channel.ts`, `agents/credential-command-channel.ts`), one notification sent inside a transaction (`media/figure-renders.ts`, now a repository primitive), and two non-matches (a comment in `agents/session/session-worker-main.ts` and an HTTP port in `dev/listen.ts`). All are now covered.

### Round 13 (2026-12-11, GPT-6.2 Sol, reviewed `10db8937`, option B bar)

Three blocking findings and one minor one, all fixed:

1. Stored SQL functions hide their own reads (`processing_match_binding()` reads capture tables). The map gains `functions` entries generated from the migrations; a call counts as access to the function's relations, and calls stay inline.
2. ESLint loading the map would break BI-041's formatting fixture; PR-A adds the map to it and runs `pnpm test:formatting`.
3. Channel adapter checks are now specific to each file's real behaviour, including `notifyBefore()`'s separate checkout and the figure consumer's discard path.
4. The plain-module examples are pure files; `capture/stock-details.ts` is named as mixed.

Impact check before round 14:

- Readers of statement classification: the fingerprint, the legacy and joined rules and Task 1's fixtures. A function call adds relations to a statement, which can turn a single-owner statement into a joined one; the joined rules already handle that. Task 1.3 should include a function-call case, added below.
- The migrations define 119 functions, most of them triggers. Only those the application calls get entries.

### Round 14 (2026-12-11, GPT-6.2 Sol, reviewed `9eb761d8`, option B bar)

Three blocking findings and one minor one, all fixed:

1. Function calls are resolved before table-free commands are dropped, and a function's write set decides access and the owning PR (`request_model_catalog_refresh` is a write). Fixtures cover both shapes; Task 1.2 lists the map's keys.
2. Trigger-mediated access is a documented gap, checked in each owner PR's adversarial pass, with the inbox trigger as the example.
3. `agents/model-catalog/store.ts` is split, not renamed, because it owns a transaction and a publish-or-discard decision.
4. The provider-status worker's relisten loop is named in the channel checklist.

Impact check before round 15:

- Siblings of finding 3 (a whole file renamed into one layer): searched tasks.md for "becomes". `processing/commands.ts` "becomes `jobs.service.ts`" had the same problem the other way round (its SQL would stay in a service); it now splits too. `processing/currentness.ts` already becomes a service "over repositories". The design's test example is about tests, not a rename rule.
- Readers of statement classification: the access rule, the PR assignment rule for joined writes and Task 1.3.6, all now consistent with function write sets.

### Round 15 (2026-12-11, GPT-6.2 Sol, reviewed `39bfc661`, option B bar)

Two blocking findings and one minor one, all fixed:

1. The check classifies in one order: resolve function calls, merge their sets, then decide access and PR; a nonempty write set overrides the outer verb.
2. PR-B updates the test-template digest inputs in `tests/support/database.ts`, which hash the migration runner's files by path, and runs `test-databases.test.ts`.
3. Task 1's scope lists `functions` among the map's keys.

Impact check before round 16:

- Other tests that name source files by path: searched `intake-server/tests` for literal `src/…/*.ts` paths outside imports. Files read from disk: `capture-boundaries.test.ts` (retargeted in PR-D) and `support/database.ts` (PR-B, this round). The rest start `*-main.ts` entry points, which keep their names, name `db/storable-text.ts` (not moved), or load files from a baseline checkout at an older commit (`qualification/media-load.ts`), which this change does not affect. Imports are updated by the standard move.

### Round 16 (2026-12-11, GPT-6.2 Sol, reviewed `aaa2ad6f`, option B bar)

Three blocking findings, all fixed:

1. Exempt entries are matched before commands that name no mapped relation are dropped, so archive's dynamic `LOCK TABLE` exemption can be found; a fixture covers a single match and stale or duplicate entries.
2. `TABLE IF NOT EXISTS` is a recognised keyword, so the runner's unqualified `CREATE TABLE IF NOT EXISTS schema_migration` is owner-scoped DDL, with a fixture.
3. Whichever change adds BI-033's shared migration-lock helper updates the test-template digest inputs; the BI-033 plan's task 2.2 now says so too.

Impact check before round 17:

- Other filters that drop commands before matching: function resolution (round 14) and exemptions (this round) both now run before the drop. The CLI-argument and catalogue rules exempt by rule, not by entry, so they need no match.
- Other unqualified DDL in `src`: `CREATE TABLE IF NOT EXISTS` appears only in the runner and the SQLite stores, which are out of scope.

### Round 17 (2026-12-11, GPT-6.2 Sol, reviewed `21beca5b`, option B bar)

No blocking findings. The review loop stops here, under Mitch's instruction to keep reviewing until a round finds no blocking issue. Two minor findings, both fixed after the round:

1. Whichever PR changes the test-template digest inputs also updates the file list in `intake-server/TESTING.md`; both plans say so.
2. Task 1.2.2 says the runner's owner-scoped `CREATE TABLE IF NOT EXISTS schema_migration` needs no exempt entry, matching the design.

These two fixes change wording only and were not reviewed by a further round.

### Strict services decision record (2026-12-11, GPT-6.2 Sol, reviewed `11670550`)

Three blocking findings, all fixed: the design still called the rule Mitch's to confirm and kept the read-only alternative open (design and Task 1); the fragment rule said its imports were the only cross-module repository imports, leaving out the shared `db` repositories; and the owner PR gate allowed only carry-overs in a migrated owner's files, though the design also keeps joined writes there under legacy entries until the written table's owner moves. The last was already in the merged plan.

A second round on `ce30cc62` found one blocking finding: the gate's first clause still tied joined writes to the consumer's PR. It now uses the design's wording, joined reads by the consumer's PR and joined writes by the written table owner's PR.

A third round on `8123983f` found the rollout summary still said each owner PR moves every statement on its tables, including joined ones. The same paraphrase was in the proposal. A search for restatements of the rule ("every statement on", "joined statements it runs", "each joined") found those two and Task standard move step 5, which already states the rule correctly; both summaries now say single-owner statements, and point at the legacy conditions for joined ones.

A fourth round on `2f7701b8` found three more passages that restated the rule loosely (the standard move's step 2, the carry-over instructions, and the PR-D and PR-H scopes). Two rounds in a row had found the same class, so instead of patching cases the design now defines **joined** and **single-owner** statements once, in the joined section, and says it is the one rule for which PR moves a joined statement. Every scope summary now names single-owner statements. Search used, across proposal, design and tasks: `every statement|each statement|capture SQL|reads and writes of|carry-over|foreign statement|statement on`. Each match was checked; the ones changed are the standard move steps 2 and 5, the carry-over steps and summary, the PR-D and PR-H map rows and outcomes, and (in round 3) the rollout and proposal summaries.

A fifth round on `51bd2b2f` found the same class again in the caller steps (standard move step 4 and each task's "switch … to services" step), the joined section's heading and the rollout summary. A search for `switch|callers` across the three files found the standard move step and the seven task steps 2.3–8.3; all now say single-owner statements, and step 4 says joined ones follow step 5. The heading now names both halves of the rule. No link pointed at the old heading anchor.

A sixth round on `ab1705f6` found the class again: the caller-switch summaries, the carry-over steps' "it" and their claim that no use case is split, and Task 2's "reached only through". Rather than run a seventh round to find the next one, a search across the three files for every exclusive-access or whole-move claim was run and each match fixed: `reached|only through|every caller|callers in other|no use case|split across|gathered|switches`. Matches: design 20, 138, 259; proposal 15, 63; tasks 117, 137, 155, 175, 193, 221, 238, 261. Tasks 155, 238 and 261 already qualified; the rest now do. The carry-over section now says joined statements are not carry-overs and gives the media sweep as a use case that is split across PRs.

A seventh round on `19cd800a` found one blocker, introduced by the sixth round's fix: the proposal's exception list left out the shared `db` repositories. It now names the design's full list.

An eighth round on `98a1326b` found two blockers: the verification table's failing fixture rejected shared `db` repository imports, and PR-F's outcome did not limit agents' service switch to single-owner writes. Both fixed. A further search for `go through|goes through|foreign repository|another module's repository` found only these and passages already consistent (design 91, 124; tasks 238).

A ninth round on `aa67a720` found one blocker: the ownership recommendation for `processing_*` tables did not say how the joined `processing_proposal_match` insert moves. It now does. A search for `through … services` claims found one more unqualified one, the PR-B map row, now limited to single-owner writes.

A tenth round on `207916b2` found no blocking issue.

### PR-A: adversarial pass before round 1 (2026-12-14)

- **What the change does:** adds the ownership map, the analyser and its policy test, the ESLint layer rules, the shrink check in the lint workflow, CI path selection and the guideline and architecture sections.
- **What was tried:**
  - Mutated the analyser four ways (type-only imports ignored, owner repositories refused, function writes not merged, joined-file rule removed); each mutation failed its cases. A stub analyser failed 21 cases, with the 4 pass-only cases passing.
  - Added a raw `capture_batch` read to `review/cutover.service.ts` on the real tree: refused as `unlisted-statement`. Restored from a backup.
  - Loosened the ESLint descent pattern and dropped the fragment allowance: the tooling test caught both.
  - Copied a fragment producer into another module at the same fingerprint: the shrink check passed it, because edges were keyed only by fingerprints. **Fixed:** an edge now includes the producer's owner, with a case for it.
  - Checked the shrink step's base on every trigger: pull requests use the base SHA; pushes run only on `main`, where `github.event.before` is the previous tip; a missing commit fails closed.
  - Changed an existing legacy statement: it fails, as intended, but the guidelines did not say so. **Fixed:** they now say a changed legacy statement moves to the owner's repository.
- **Not covered:** the analyser's documented gaps (tests and scripts, SQL built at run time, triggers, table-free effects).

### PR-A round 1 (GPT-6.2 Sol, 152c88b0c)

Five blocking findings and one non-blocking, all fixed:

1. Moving a Drizzle helper into a repository changed its callers' fingerprints, because local and imported helpers were named differently in the shape. Both are now named the same.
2. A fragment edge let its consumer import every export of the producer's repository. Both the analyser and ESLint (`allowImportNames`) now allow only the producers the file's edges name.
3. Literal `import()` calls escaped the import rules. The analyser records them as whole-module imports, and now enforces the repository import rules itself (services, routes, `transaction`, `db/authority.ts` values).
4. A migrated module could leave single-owner carry-overs outside its repositories. Carry-overs must now sit in a `*.repository.ts` file.
5. The guidelines sent changed joined reads to the table owner, and the shrink check left no way to change a joined statement or a fragment consumer. The shrink check now treats a changed statement as a replacement (see "Changed exceptions are replacements"), and the guidelines give the placement for each kind.
6. (Non-blocking) Negative counts could hide growth. Counts must now be positive integers, in both checks.

### PR-A: impact check and adversarial pass before round 2

- **Readers:** a search for the old shape tokens (`I:`, `F:`) and the allowance maps (`listedEdgeFiles`, `allowedByFile`, `allowed`) found only the updated sites. `generate` rebuilt the map, keeping 1070 legacy entries, 40 producers, 5 functions and 1 exempt entry, with 0 failures. The real tree has no dynamic import or repository import the new rules refuse.
- **Sibling found and fixed:** an import of only inline types (`import { type Row }`) from another module's repository failed as a value import. Fixed, with a case.
- **RED:** every new or changed case fails against the round-1 analyser.
- **Mutation:** a widened `allowImportNames` was caught by the ESLint tooling test.
- **What was tried:**
  - Two helpers with the same name collide only in shape; each helper's own fingerprint still differs.
  - Default, namespace and side-effect imports of a producer file all fail.
  - Template-literal `import()` is covered; a non-literal one is a gap, like other SQL built at run time.
  - Replacement by shape lets a joined statement be swapped for another on the same tables, and producer totals let one consumer be swapped for another. Neither grows the lists, which is the rule CI enforces. Accepted.

### PR-A round 2 (GPT-6.2 Sol, 488c794a5)

Three blocking findings, all fixed, and one non-blocking finding:

1. A repository could import `transaction` through `execution/transaction.ts`'s `executorTransaction` re-export. The analyser now resolves re-exported names to their origin, and ESLint restricts every file that re-exports `transaction` under the name it gives it, with a case in each test.
2. The standard move told authors to give fragment producers `joined` entries, which the check refuses. The guidelines, task step 5 and PR-G now say that a producer keeps its `fragments` entry and loses its legacy one.
3. The guidelines did not place advisory locks or a `pg_notify` tied to a use case's commit. Both are repository functions called on the service's client; a channel adapter keeps its connection's order.
4. (Non-blocking) ESLint lets a bare import through a fragment allowance; the policy test refuses it. Filed as #816 (Low), with a TODO at the site.

### PR-A: impact check and adversarial pass before round 3

- **Readers:** `resolveExport` was already used for fragment and constant imports; the repository-import rule now calls it for every named value import of a repository file, so a re-export chain of any length resolves. The real tree's only re-export of `transaction` is `execution/transaction.ts`, and no repository imports it today. `generate` and `check` still give 0 failures.
- **Siblings:** a search for `export {` with `from` naming `db/database.ts`, `db/authority.ts`, a service or `routes.ts` found only `execution/transaction.ts`. ESLint's alias scan matches only `db/database.ts` re-exports. A re-export of a service or `db/authority.ts` name is covered by the analyser, which is the CI gate.
- **RED:** both new alias cases fail against the round-2 code.
- **What was tried:** `export { transaction }` without a rename, a second name in the same re-export (`pool` stays allowed), a `#/` specifier and a relative one, and a type-only import of the alias, which passes.

### PR-A round 3 (GPT-6.2 Sol, e1ab99b10)

Two blocking findings, both fixed, and three non-blocking findings:

1. Once a module migrated, the legacy check rejected the legacy entries of other modules' fragment producers that name its tables: match's `held.ts` producers when processing migrates in PR-F, and `agents/pause.ts`'s `inScope` when capture migrates. The statements of a listed producer now keep their legacy entries until the producer's own module migrates. A policy case runs the PR-F stage on the real tree.
2. Two `exempt` entries could claim the same statement. Each statement is now claimed once, so a duplicate entry matches nothing and fails.
3. (Non-blocking, fixed) ESLint refused type-only imports of `transaction` and its alias. Both patterns now allow type imports, with a case.
4. (Non-blocking) A whole-module import of a file that re-exports `transaction` is not resolved. Filed as #817 (Low).
5. (Non-blocking) DDL on a non-public schema is read as a table named for the schema. Filed as #818 (Low).

### PR-A: impact check and adversarial pass before round 4

- **Readers:** the producer set is built from `tree.units` and the map's `fragments`, read only by the legacy check. Exempt matching now claims statements from a copy of the groups, which only the exempt loop reads. `check` still gives 0 failures.
- **Siblings:** the `legacy-migrated-file` rule keeps failing a producer's statements once its own module migrates, unless they sit in a repository with no legacy entry. The policy case checks this for match. `joined` and `legacy` entries already claim statements one by one through `consume()`.
- **RED:** the exempt and producer cases fail against the round-3 analyser, and the type-only case fails without `allowTypeImports`.
- **What was tried:** a producer statement whose function is `<module>` (no listed producer has one), a producer in a file whose module migrates first, a duplicate exempt entry with count 1 and one with count 2, and `import type` and inline `type` forms of both transaction names.

### PR-A: the planned-stage rule, tested directly

Rounds 2 and 3 both found a planned stage that the check would refuse, both about fragment producers. Rather than patch one case at a time, a policy test now checks the shared rule. For each owner PR in the planned merge order, it marks the merged modules migrated on the real tree. It then requires every `legacy-migrated-*` failure to belong to an entry assigned to a merged PR. An entry is assigned to its own module, and to:

- a write's written tables' owners;
- a joined read's consumer;
- a fragment producer statement's own module;
- otherwise, its tables' owners.

The stages judge between 326 and 2219 expected failures each, and find none early. Against the round-3 analyser the test fails, with more cases than round 3 named, such as `agents/instructions.ts`'s producers. Round 4 tightened it to an exact due stage per entry (below).

### PR-A round 4 (GPT-6.2 Sol, c51c5cb46)

Three blocking findings, all fixed, and one non-blocking finding:

1. The stage test counted a joined write as due once its own file's module migrated, so it missed a joined write failing one PR early. Each legacy entry now gets one due stage:

   - a joined write: its written tables' earliest owner PR;
   - a joined read, or a fragment producer's statement: its own module's PR;
   - otherwise: the earlier of its module's and its tables' owners' PRs.

   The test asserts that every entry first fails exactly there, both early and late. Removing the analyser's later-write allowance now fails it.
2. `processing_figure_render` and `processing_figure_blob_release` were given to processing, though `media/figure-renders.ts` owns the render queue and alone writes both. They moved to `media`, and the map was regenerated. Task 5 now counts 27 media tables.
3. The design's legacy conditions and the task gate did not state the fragment producer exception. Both do now, and the design names the stage test.
4. (Non-blocking) The producer exception is granted by file and fingerprint, so it can cover an identical direct query. Filed as #821 (Low), with a TODO.

### PR-A: impact check and adversarial pass before round 5

- **Readers of the ownership move:**
  - The map's `owners` are read by the analyser, ESLint (migrated modules only; none yet) and the stage test.
  - `generate` rewrote the legacy entries for the two tables. `check` gives 0 failures, and the stage test passes for all 1070 entries.
  - A search for `processing_figure` in the change's docs found the design table (now with a recommendation), the proposal's historical list and task 5, all consistent. `intake-server/ARCHITECTURE.md` already says media owns the queue.
- **Mutation:** removing the later-write allowance fails the stage test, at `agents/instructions.ts` and `agents/tools/handlers.ts`.
- **What was tried:**
  - a module with no planned stage (PR-I's), which is due at the final stage, where nothing fails;
  - a joined write with several write owners, due at the earliest, matching the analyser.

### PR-A round 5 (GPT-6.2 Sol, 15d6aa55d)

One blocking finding, fixed, and two non-blocking findings:

1. The stage replay expected a single-owner carry-over to fail at the earlier of its module's PR and its owner's PR. Once PR-B moves a carry-over into a repository, as the standard move requires, it waits for its owner's PR. The replay now expects that for an entry in a repository, and replays PR-I's modules as an explicit last stage, so an entry that never fails is reported too. A regression moves `operations/designate.service.ts` into a repository on the real tree and checks that its `target` write waits for PR-I.
2. (Non-blocking, fixed) The guidelines described `report <module>` as the entries a module's move must clear. They now say which of them wait for later PRs.
3. (Non-blocking) A same-module copy of a fragment producer passes as the original. Filed as #823 (Low), with a TODO.

### PR-A: impact check and adversarial pass before round 6

- **Readers:** the replay helper is read by two tests, and the analyser is unchanged apart from a TODO. The guideline sentence's rule matches the design's legacy conditions.
- **RED:** with the old due rule, the regression fails at `48e393c6de69ae14` (due at stage 0, first fails at 7).
- **What was tried:**
  - a joined entry in a repository, which keeps its consumer's or write owner's stage, as the analyser does;
  - a module with no files but an owner entry (`research`, `db`), which falls in the last stage;
  - every real entry, which fails by the last stage.

### PR-A round 6 (GPT-6.2 Sol, 243191738)

One blocking finding, fixed, and one non-blocking finding, fixed:

1. The carry-over regression copied the whole of `operations/designate.service.ts`, a file PR-B may delete or turn into a wrapper, and covered no lock. It is now a fixture for a read, a write and a lock. Each fails in a plain file at its module's PR, passes in a repository there, and fails at its table owner's PR. The stage replay expects the same. A mutation refusing lock carry-overs in repositories is now caught, as is the replay's old due rule.
2. (Non-blocking, fixed) Task 2 gave `execution` 37 tables and task 8 gave `agents` 17. The map has 35 and 20 after task 1's ownership moves. Both now give the map's counts.

### PR-A: impact check and adversarial pass before round 7

- **Readers:** the fixture test reads only the shared fixture and the replay helper, and the real-tree replay is unchanged. A search of the tasks for table counts found three: media's 27 already matched, and the other two are fixed.
- **Mutations:** refusing lock carry-overs in the analyser, and the replay's old due rule, each fail the new test.
- **What was tried:** a carry-over still listed after its owner's PR, which fails both legacy rules as it should.

### PR-A round 7 (GPT-6.2 Sol, 276d9a06a)

One blocking finding, fixed:

1. The producer test read `processing/match/held.ts` and `agents/pause.ts` from the real tree, so PR-G's correct move of match's producers would have failed it. The test is now a fixture: a review producer on capture's table keeps its legacy entry through capture's PR and fails at review's. This is the same class as round 6's finding, a test tied to source that a later PR moves. A search of the policy test for `loadTree` and real source paths found only the generic real-tree checks (the stage replay and the map match), which read whatever the tree holds.

### PR-A: impact check and adversarial pass before round 8

- **Readers:** the fixture reads the shared fixture, `generateFragments`, `generateLegacy` and the replay helper. A first edit removed the helper by mistake; it was restored from HEAD unchanged, and the diff holds only the swapped test.
- **Mutation:** removing the producer exception fails the fixture and the real-tree replay.

### PR-A round 8 (GPT-6.2 Sol, 1d16551be)

No blocking findings. One non-blocking finding: an import through a plain file that re-exports another module's repository function passes the foreign repository rule. Filed as #826 (Low), with a TODO. The commit after this round adds only that TODO comment and these notes.

Known issues filed from PR-A's review: #816, #817, #818, #821, #823 and #826, all Low.

### PR-A: merge of `main` after CI

CI tests the merge with `main`. `main` had gained #811, which adds a read of `processing_job` in `src/processing/lot-claim.ts`, so the real-tree map check failed there. After merging `origin/main`, `generate` added that one legacy entry (1071 in all) and changed nothing else; `check` gives 0 failures. Until PR-A merges, any SQL merged to `main` needs the same regeneration here.

### PR-B: placement decisions (2026-12-14)

- **Aggregates.** `execution`'s 35 tables split into deployments (`executor_deployment`, `deployment_designation`, `executor_origin_target`, `executor_retained_deployment`), cutover (`executor_effects_cutover`, `executor_effects_switch`, `executor_run_retirement`, `executor_target_claim`), sources (`executor_source`, `executor_guard`), runs (`executor_approval`, `executor_run`, `executor_operation`, `executor_cancel`, `executor_recovery`), the stock journal (`executor_intent`, `executor_result`, `executor_effect`, `executor_verification`), attachments (`executor_attachment*`), the supported journal (`executor_supported_*` apart from the operation) and identities (`executor_supported_operation`, `executor_part_identity`, `executor_record_identity`, `executor_part_transfer`). `operations` has migrations (`schema_migration`) and history identity (`history_identity`).
- **What counts as a statement to move.** Every statement naming a `public` relation, every advisory lock and every in-transaction `pg_notify`, as the guidelines list. Privilege and role commands and pure catalogue reads (`pg_catalog`, `pg_roles`, `has_*_privilege`, `current_database()`), which the design's command-level rules already exempt, stay where they are, as does `executor_origin_listener()` comparison, a function that reads no table. Transaction control stays in services, and so does archive backup's snapshot setup: its isolation level, `SET LOCAL` limits, catalogue list, the exempt `LOCK TABLE … IN SHARE MODE` over that list and `pg_export_snapshot()`, which the design's service row names as service code.
- **Route handlers.** `readiness.ts` ran its `target` read inline in the route. The read moves to `operations/targets.repository.ts`, a carry-over until `db`'s PR-I, and the route calls it through `readiness.service.ts`, at the same point, because the design's file table has routes call services. (Round 1 corrected the first version, which called the repository from the route.)
- **Identifiers.** Each moved statement keeps the identifiers it used, so a repository function takes the caller's object (`input`, `config`, `deployment`) rather than renamed scalars, and the moved text is byte-identical apart from indentation. `archived-blobs.repository.ts` keeps the constant's name `ARCHIVE_BLOB_PAGE` as its parameter for the same reason.
- **Thin pass-through services.** Other modules reach the executor tables through `deployments.service.ts`, `cutover.service.ts`, `runs.service.ts` and `effects/identities.service.ts`, whose functions forward to the repository function of the same name. A move adds no decisions, so a pass-through is the whole use case.
- **Joined reads.** Five statements name `target` or `command` with executor tables and are read by `execution` or `operations`, so they move to `joined`: `adf465ed02bd944d` and `fbc77cce200a706f` (`deployments.repository.ts`), `a348370f97e3755e` (`runs.repository.ts`), and `0a4dd3941f1eb1e5` and the `FOR UPDATE` read `d0378013f3f0bff1` (`operations/designations.repository.ts`). Single-owner statements on `target`, `command`, `outbox` and `media_blob` are carry-overs in this module's repositories.
- **Exact-duplicate merges.** `claimGuardForRun` (`66bd2053aa52c5df`, 3 copies), `selectCancels` (`3dc4d896fd769504`, 2) and `selectDeploymentWithTarget` (`adf465ed02bd944d`, 3). Same text, same parameter expressions.

### PR-B: adversarial pass before round 1 (2026-12-14)

What the change does: moves every statement on `execution`'s and `operations`' tables into their repositories unchanged; renames use-case files to `*.service.ts`; switches dev, review and operations statements on executor tables to execution services; lists five joined reads; marks both modules migrated.

What I tried, and what I found:

- **Statement order.** I wrote a check that, for each of the 187 base files holding a statement, lists the statement fingerprints in source order and compares them with the head file's repository calls in source order, each expanded to the fingerprints its function runs. Every file matches except the four fragment producers (`approvalColumns`, `operationColumns`, `attachmentRecoveryColumns`, `retainedTransfer`), which are module-level column lists, not executed statements. So lock order (target, then guard, then run in `lockRun` and the reservation), the intent-before-send journal order and the checkpoint order are unchanged.
- **Connection.** A second check paired each base statement's receiver with the head call's first argument. Every pair is the same expression, or the same object passed whole (`deps`, `context`) with the repository reading `.pool` in the moved text. The shared `const db = queryDatabase(client)` instances in `effects-index`, `effects-state`, `link-facts` and `effects-journal` became one instance per statement on the same `client`; `queryDatabase` only wraps the connection, so no checkout or transaction changes. The writer's advisory lock and ping still run on `this.client`, the dedicated connection. `checkDeployment`'s port is still `Pick<PoolClient, 'query'>` and its statement is the same explicit SQL.
- **Transaction bounds and savepoints.** No repository contains `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` or `transaction(`; `transaction.ts` and every `executorTransaction` call are unchanged. Archive's repeatable-read snapshot stays in `archive.service.ts`.
- **Error identity.** Per fingerprint, every Drizzle chain that ran through `executeDatabaseQuery` on the base still does, so pg errors keep their identity. Async wrappers around `client.query(...).catch(...)` reject the same way.
- **Bindings.** The parameter arrays moved byte for byte. `randomUUID()` in the designated deployment insert now runs inside the repository function, at the same moment as before, after the target update and before the designation insert. Witness selection still reads the schema families before choosing the stock, media or effects query.
- **Events.** No statement in this module publishes an event or sends `pg_notify`; nothing moved past one.
- Nothing found needed a fix.

### PR-B: review round 1 (2026-12-14, GPT-6.2 Sol, `dbc5e34ef`)

Bar: a behaviour change a real caller can reach, a gate failure, or a placement the ownership check or the services-and-repositories rules reject. The review found no change to SQL, bindings, transaction or lock order, error identity or test discovery.

1. **Blocking: the readiness route called a repository.** Fixed: `operations/readiness.service.ts` forwards `readTargetAuthority`, and the route calls it at the same point.
2. **Blocking: `designate.ts` and `effects-activation.ts` own transactions but were not services.** Fixed for the whole class, not only the two files. Search: every non-test file in `execution` and `operations` that is not a service, repository or `*-main.ts` and either imports a repository, opens a transaction, runs SQL or passes a pool or client to a service. Matches: `operations/designate.ts`, `operations/effects-activation.ts`, `operations/apply-target.ts`, `operations/retained-apply.ts`, `operations/deployment-provision.ts`, `execution/attachments/attachment-apply.ts`, `execution/attachments/stock-attachment-apply.ts`, `execution/effects/effects-body.ts`, `execution/effects/stage-effects-apply.ts`, `execution/effects/effects-preconditions.ts`, `execution/effects/effects-output.ts`: all renamed to `*.service.ts`. Not renamed: `operations/readiness.ts` (a route, which calls services), `operations/main.ts` and the `*-main.ts` entrypoints, `operations/grants.ts` (privilege commands only, exempt), `execution/transaction.ts` (the executor's transaction helper), and `execution/supervisor.ts`, `operations/designate-input.ts`, `execution/effects/link-recovery.ts` and `execution/effects/effects-request.ts`, which import only pure helpers or types from services and pass no connection. `src/operations/effects-activation.functional.test.ts` moved with its file to `effects-activation.service.functional.test.ts`, with `scripts/run-media-pg.cjs` and `tooling/tests/test-scripts.test.mjs`.
3. **Blocking: repositories chose recovery kind and effect certainty.** Fixed, with one more case found by search (literal-choosing ternaries in every new repository): `insertStockRecovery` takes `kind`, `insertSupportedEffect` takes `certainty`, and `insertStockReadResult` takes `outcome`; `authority.service.ts`, `effects-journal.service.ts` and `verification.service.ts` compute them as call arguments with the same expressions. They are pure, so evaluating them as arguments rather than inside the values literal changes nothing.
4. **Blocking: four repository functions took workflow objects holding the pool.** Fixed: `selectSelectedAttachmentRecoveries` and `selectSupportedRecoveries` take `pool`; `selectLatestLinkSend` and `selectOpenLinkSends` take `pool` and `runId`. Callers pass `deps.pool`, `context.pool` and `context.runId`, read at the same moment as before. The first function splices `attachmentRecoveryColumns`, so its fragment edge was regenerated with the new consumer fingerprint; `entries-shrink.cjs` still passes.
5. **Not blocking: Markdown cited removed paths.** Fixed. Searched Markdown outside archives for the bare basename of every renamed or removed file, and for every `*.service.ts:N` or `*.repository.ts:N` citation into a renamed file. Renamed bare references in `bi-042-write-to-real-inventree`, `bi-049-match-outcome-levels`, `bi-048-match-with-examine` and `bi-033-provision-grants-once`, and `execution/ARCHITECTURE.md`. Left alone: `cutover.ts` (Review's), `authority.ts`, `source.ts` and `delivery.ts` where they name other modules' files. Remapped 31 line citations from the base file to the moved code by matching three-line windows; resolved by hand the `migrate()` lock citation (now `migrations.repository.ts:3-5`) and `archive.service.ts:242-252`; left `bi-042-write-to-real-inventree/notes.md`'s `apply.service.ts:83`, which was already stale before this change.

Impact check of the fixes before round 2:

- Readers: each changed repository function has one or two callers, all in `execution` (listed above); typecheck passes. The renamed files' importers were rewritten by script and checked by typecheck; no path outside archives names the old files.
- Siblings: the literal-choice search covered every new repository; the workflow-object search covered every repository parameter typed as an object with `pool`.
- Order: the moved expressions are pure and evaluated in the same call, before its statement, as before. No statement moved.
- State: no stored field changes.

### PR-B: review round 2 (2026-12-14, GPT-6.2 Sol, `2d70979c8`)

Bar as round 1. No behaviour change was found in the whole change or the round-1 fixes.

1. **Blocking: journal decisions in repositories.** The stock, attachment and supported-effect intent inserts numbered the attempt from the history the service had read. The attachment and supported result inserts decided whether to keep the response body (64 KiB) or only its digest and size. This is the same class as round 1's value choices, so it has a rule and a sweep rather than another case-by-case fix.
   - The rule: a repository binds the values it is given, or a storage mapping of them. That means a digest of bytes it stores, a generated row ID, a `BigInt` or hex conversion, a lock key, or a statement chosen by schema shape or a caller's option. Any value from a domain rule (a number, a threshold, a key, a classification) is computed by the service and passed in.
   - Sweep 1 (`values()`, `set()` and query parameters in every new repository) found 36 derived values. Four were domain rules:
     - the attempt numbers: now passed as `attempt`;
     - the retention: now `journalResponse()` in the new plain module `execution/journal-response.ts`, one helper both journals use, with a unit test at the 64 KiB boundary;
     - `insertPartIdentity`'s `logicalEffectKey(…, 'create_part')`: now passed by `effects-index.service.ts`;
     - `insertApplyCommand`'s workflow ID `stock:${runId}`. This one stays: the statement is a carry-over on `db`'s `commands` under a legacy entry, and `entries-shrink.cjs` counts its changed fingerprint as a new exception. The limit is recorded in task 9 for PR-I, which also gives `authority.service.ts`'s check of the same ID one helper.
   - Sweep 2 (every ternary, `if`, arithmetic or comparison, template and clock read anywhere in the new repositories) found eight. Two are the templates above. `selectSentCreates` picks its outcome filter from the caller's `inFlight` option. `selectWitnessedCreate` picks its statement by which journal tables the schema has. All are storage, not domain.
   - Sibling outside PR-B: `review/part-attachments.service.ts` writes `manual_transfer_read_result` with the same retention rule inline. The table is Review's, so task 3 now says PR-C passes `journalResponse()` there.
2. **Low, fixed: `probeActivationIdentity` acquired a session lock without saying so.** Renamed `tryLockActivationIdentity`. It has one caller.
3. **Low, fixed: two more stale paths.** These were `execution/ARCHITECTURE.md`'s `source.ts` and `bi-042-write-to-real-inventree/proposal.md`'s `source.ts` and `effects/effects-source.ts`. A sweep for every removed or renamed `execution/` or `operations/` path in Markdown, scripts, JSON and YAML outside archives now finds only this file's round records, which name the old files on purpose, and the synthetic paths in `tooling/tests/entries-shrink.test.cjs`.

Impact check of the round-2 fixes:

- Readers:
  - each changed signature has one caller, updated (`apply.service.ts`, `attachment-journal.service.ts`, `effects-journal.service.ts`, `effects-index.service.ts`, `effects-activation.service.ts`);
  - no test calls the repositories directly;
  - typecheck passes.
- Order: the attempt number is computed from the same history read, inside the same transaction, just before the same insert. `journalResponse()` runs as an argument of the result insert, after `lockRun`, as the inline expressions did. `logicalEffectKey` is pure.
- State: stored values are identical. The unit test pins the retention boundary, and a mutation of it fails the test.
- Map: no fingerprint changed. Execution's own tables have no entries, and the reverted carry-over keeps its fingerprint. `entries-shrink.cjs` passes.

### PR-B: review round 3 (2026-12-14, GPT-6.2 Sol, `c68a68037`)

Bar as round 1. No runtime or test-discovery regression was found.

1. **Blocking: repositories still supplied deployment values.** These were the designated and stage builds, the stage capability, the designated continuity and a generated activation epoch.
2. **Blocking: `effects/effects-request.ts` runs the supported-request use case but was a plain module.** It passed pool-holding contexts to the journal services.
3. **Blocking: `effects-activation.service.ts` ran `SELECT public.executor_origin_listener(...)` itself.**
4. **Low: the PR body's verification section named an earlier head's results.**

Rounds 1 to 3 found cases of the same three placement rules, each missed by a case-by-case or name-based search. So this round replaces the searches with checks that test each rule directly, by type and symbol, over every file in `execution` and `operations`, and fixes everything they report.

- **Repositories bind only their parameters.** The TypeScript checker lists every identifier a repository function uses that is declared outside it, and every generator call (`randomUUID`, clocks, random). It allows tables and columns, query helpers, `sha256`, other repository functions and listed fragment producers, and flags everything else. Its first run found 14, all moved to services:

  - `DESIGNATED_CONTINUITY`, `DESIGNATED_EFFECTS_BUILD`, `STAGE_EFFECTS_BUILD` (three statements) and `STAGE_EFFECTS_CAPABILITY`. `execution/deployments.service.ts`'s forwarders now supply the designated and stage rows, and `cutover-policy.service.ts` passes the stage build.
  - `randomUUID()` for the designation epoch, the attachment verification and two assessment IDs. The epoch is generated in the forwarder, after `markTargetDesignated` and just before the insert, where the repository generated it.
  - `effectStepKey(step)` in four supported-journal functions, which now take the operation key.

  It now reports nothing. The earlier expression sweep still reports only the storage-level items and the `insertApplyCommand` carry-over recorded for PR-I.
- **Services run no application SQL.** A search for `.query(`, `queryDatabase(`, `executeDatabaseQuery(` and `sql` in every non-repository file found:
  - the origin-listener comparison, now `selectSameOriginListener` in `execution/deployments.repository.ts`, reached through `deployments.service.ts` with the same pool and arguments;
  - transaction control and `SET LOCAL`;
  - catalogue reads (`pg_roles`, `pg_class`, `has_*_privilege`, `current_database()`) and privilege commands, which the design exempts at the command level wherever they are;
  - archive's listed `LOCK TABLE` exemption.
- **A file that passes a connection to a service is a service.** The type checker lists every call from a non-service, non-repository, non-route, non-entrypoint file in the two modules to a service, repository or the transaction helper, where an argument is a `pg` `Pool`, `PoolClient` or `Client` or an object holding one under `pool`, `client` or `db`. It found `effects/effects-request.ts`, now `effects-request.service.ts` with its six importers and `bi-056-structured-intake-logging/notes.md`'s citations; their cited lines are unchanged. The only other file it reports is `operations/readiness.ts`, the route, which calls services.

The three checks are scripts kept with the review evidence, not in the repository. Building them into the policy test would hold PR-C to PR-I to the same rules mechanically. That is a tooling change outside PR-B's task, recorded under open items for a decision.

Impact check of the round-3 fixes:

- Readers:
  - `insertDesignatedDeployment` and `insertStageDeployment` are reached only through `deployments.service.ts`, whose signatures are unchanged for `designate.service.ts` and `effects-activation.service.ts`;
  - the other changed functions each have one or two callers, updated;
  - no test calls them;
  - typecheck passes.
- Order: every moved value is pure or a fresh UUID, evaluated as an argument of the same call, so nothing moves across a statement. The epoch is still generated after the target update and before the deployment insert.
- State: stored values are unchanged, and the constants are the same imports. Raw SQL texts are unchanged, so no fingerprint moved. `ownership.cjs check` reports 0 failures and `entries-shrink.cjs` passes.

### PR-B: review round 4 (2026-12-14, GPT-6.2 Sol, `168fe2a63`)

Bar as round 1. No runtime, placement-rule or test-discovery regression was found.

1. **Blocking: repositories imported service types.** `effects/supported-assessments.repository.ts` typed its input from `verifyPartAttachment`'s return in `part-attachment-apply.service.ts`, and nine sibling repositories imported records from services. The guideline says a repository never imports a service; ESLint allowed type-only imports, so nothing caught it.
2. **Low: `bi-056-structured-intake-logging/notes.md` cited lines that moved.** `effects-index.service.ts:193` and `apply.service.ts:173`, `:255` pointed away from the `catch` blocks they name.
3. **Low: the PR body's moved-lines section was stale.** It placed witness selection in the runs repository and the designation epoch in the repository.

Fixes:

- The records both layers use now live in each area's `model.ts`, the name capture, processing and review use for their shared types: `execution/model.ts` (`Reservation`, `RunAuthority`, `OriginalSource`, `Designation`), `execution/attachments/model.ts` (the attachment journal's context, request kind and result) and `execution/effects/model.ts` (the supported journal's context, recovery row and request kind). The services re-export them, so their other importers are unchanged. `supported-assessments.repository.ts` and `supported-journal.repository.ts` declare the fields they bind instead of deriving them from a service.
- ESLint now refuses a repository's type-only import of a `*.service.ts` or `routes.ts` file too, so the rule is checked rather than reviewed. `tooling/tests/data-layer-eslint.test.mjs` failed on the existing type-only fixture before the change and passes after it. The design's ESLint section says so.
- Every remapped citation in the branch's Markdown was compared with the code it cited on `main`, following bare `:N` continuations as well. Besides the two the review named, it found `cutover-policy.service.ts`'s `:187` continuation (now `:150`), three `effects-activation.service.ts` anchors two lines off, and the `bi-033-provision-grants-once` and `agent-sessions` ranges into `retained-apply.service.ts`, `compatibility.service.ts` and `operations.repository.ts`, all corrected. The remaining differences cite the same statement at its new first line.
- The PR body's moved-lines section is rewritten from the code.

Adversarial pass on the fix:

- Tried a runtime cycle through the new modules: each `model.ts` holds only types and type-only imports, so it is erased at run time and cannot reorder module loading.
- Tried a structural mismatch: the declared `verification` and `current` inputs are checked against the caller's values by the compiler, so a new outcome or a field type change in `verifyPartAttachment` fails typecheck at the call site rather than drifting.
- Tried the ESLint change against the rest of `src`: `pnpm lint:readability` reports nothing, so no other repository imported a service or route for types.
- Tried the type modules against the layer rules: none runs a statement or imports a table value (`effects/model.ts` takes `supportedRecoveries` as a type only), and the ownership analyser reports no change.

Impact check of the round-4 fixes:

- Readers: the moved types' importers were found by `git grep` of each name; repositories now import from `model.ts`, services keep their exports. Typecheck passes.
- Siblings: a search for any import from a `*.service.ts` or `routes.ts` file in every `*.repository.ts` under `src` returns nothing, and ESLint now enforces it.
- Order and state: type-only changes; no statement, binding or fingerprint moved. `ownership.cjs check` and `entries-shrink.cjs` against `901435c2d` pass.

The fast tier on the round-4 fix failed one test, `shared-vm-codex-login`'s expiry test, which this PR does not change: its fixed 500 ms wait for a background cancel ran out under load. It passed 3 of 3 runs on its own. Filed as #861 (Testing, Medium).

### PR-B: review round 5 (2026-12-14, GPT-6.2 Sol, `3f5a6e97c`)

Bar as round 1. No blocking finding: no behaviour, placement, runtime-path or test-discovery regression. Three Low documentation findings, all fixed:

1. **`bi-056-structured-intake-logging/notes.md`'s catch inventory kept pre-refactor line numbers under renamed files.** Round 4's citation check read only `` `path:N` `` citations, not the inventory's tables, whose rows give a bare line under a `##### path` heading. A script now pairs every inventory row and inline citation in `main`'s notes with the branch's, finds the cited line in the head file by its surrounding code, and moves each row to the `catch` it names. `main`'s own rows were mostly one line before their handler, so each lands on the nearest `catch` within four lines. Two rows whose `.query` moved into a repository call were placed by hand. 72 table rows and 8 lines of inline citations changed, including readiness `:33` and retained-grants `:38`.
2. **`bi-042-write-to-real-inventree`'s task and notes named `cutover.ts` and `authority.ts` bare.** `review/cutover.service.ts` still exists, so the bare name now points at the wrong module. They name `execution/cutover.service.ts` and `execution/authority.service.ts`. A search for every renamed file whose basename another file still has (`authority.ts`, `cutover.ts`, `delivery.ts`) in active Markdown found only historical search lists and the agents' `delivery.ts`, which are correct as they are.
3. **The PR body said every statement on execution's tables moved.** It now says single-owner statements and PR-B's joined statements, with other modules' joined reads left to their PRs.

Impact check: documentation and the PR body only; no code, test or configuration changed.

### PR-B: review round 6 (2026-12-14, GPT-6.2 Sol, `a63aa4296`, documentation only)

Bar: a citation that points at the wrong handler or file, or any change outside Markdown, blocks. Four blocking findings, all citations in `bi-056-structured-intake-logging/notes.md`, and two Low:

1. `review/runner.service.ts:163` in a row's explanation, which the row's own Sites column already cited as `:166`.
2. `execution/supervisor.ts:47` for the no-op `completed` handler, which is `:67`. This was already wrong on `main`.
3. `operations/effects-activation-main.ts:66`, twice, for the stderr refusal, which is the `main().catch` at `:83`. Also already wrong on `main`.
4. The ENOENT list's bare `` `:433` `` after `designate.service.ts:200`, still main's number. It is `:380`.
5. Low: `bi-042-write-to-real-inventree/notes.md` named `cutover.service.ts` without its directory. Low: the `.catch(() => null)` list included `dev/local-writer.ts:34`, a `catch` that returns `false`. Both reworded.

Round 5's remap read citations only on lines the branch had edited, and treated a bare `` `:N` `` as a continuation only within `path:N` lists, so it missed both these and citations into files this PR changed only through imports. A new audit reads the backticked citations in active Markdown (`` `path:N` ``, bare `` `:N` `` continuations on the same line, range starts and `##### path` inventory rows) and pairs each with `main`'s. Where the cited file changed, it finds `main`'s cited code in the file the doc now names and reports any citation not on that line or on a `catch` within four lines of it. It checked 268 citations. It does not check range ends, `#L` links, unquoted paths or targets outside `intake-server/src`, and a nearby `catch` satisfies it, so it narrows the search rather than proving every citation. Besides the four above, it found three more ranges into import-shifted files, all corrected: `review/authority.service.ts:90-98` in `docs/agent-sessions.md`, `review/runner.service.ts:143–151` in `bi-028-push-agent-activity-live/design.md`, and `dev/local-writer.ts:76` in `bi-056-structured-intake-logging`'s design and tasks. What it still reports are deliberate: statements that moved into repositories, the two rows placed by hand, and the corrections in items 2 and 3.

Other citations in `bi-056-structured-intake-logging/notes.md` that are wrong on `main` too, in files whose cited lines this PR did not move, are left to that change. Examples are `dev/setup.ts:184` and `capture/repository.ts:1059`.

Impact check: documentation only.

### PR-B: review round 7 (2026-12-14, GPT-6.2 Sol, `2ebb796b1`, documentation only)

Two findings under round 6's citation bar, both citations already wrong on `main` that the audit accepted because the cited line had not moved or only shifted: `header/connection.ts:121` (the refusal is the `.catch` at `:125`) and `docs/agent-sessions.md`'s `review/authority.service.ts` range, which never covered the duplicate-contribution issue (now `:120-133`, with the refusal at `review/approve-preparation.service.ts:131-144`). Low: `dev/local-writer.ts:77` in `bi-056-structured-intake-logging/design.md` is the role name; the password is `:78`. Low: the audit's coverage claim was wider than what it checks; this section's round-6 text and the PR body now say what it reads and skips. All fixed.

Not changed: the catch inventory's "drops cause" labels that `bi-056-structured-intake-logging`'s own later work superseded. They record that change's state before its fixes and belong to it.

Rounds 5, 6 and 7 found only documentation drift, with no runtime, placement or test finding since round 4. Following the agreed rule for that case, this batch fixes round 7's list and the PR ships on green CI without another round.

### PR-B: merges of `main` after round 7

The first merge (`9f25ccc77`) brought in the Match sweep's own pool (`isolate-match-sweep`), bi-056-structured-intake-logging's PR-D and archive, and the bi-061-intake-tests-by-subject placement table. Its conflicts were in three places:

- `dev/setup.ts`: kept `main`'s `WEB_CONNECTION_LIMIT` import with this branch's `migrate.service.ts`.
- `intake-server/ARCHITECTURE.md`: kept `main`'s eight-connection text with `history-identity.service.ts`.
- `table-ownership.json`: kept both sides' `joined` entries, then regenerated.

The second merge brought in the test move itself (bi-061-intake-tests-by-subject PR-B). Both sides had moved `execution/designation.functional.test.ts`. It now sits at `main`'s `tests/execution/designation.functional.test.ts` with this branch's imports. This branch's rename of `operations/effects-activation.functional.test.ts` to `.service.functional.test.ts` is reverted, so every test sits where the move's table records it. The path lists in `scripts/run-media-pg.cjs` and `tooling/tests/test-scripts.test.mjs` are `main`'s. `bi-033-provision-grants-once/design.md` keeps this branch's source citations with the move's test paths.

In the placement table (`tooling/test-placement/intake-subjects.json`), every row's `from`, `to` and register fields are `main`'s, because they record the move as it was made, with three exceptions described below: two destinations renamed to follow their subjects, and one register `why`. Otherwise only the subjects change: 17 source files this branch renamed or split, across 17 rows. Each is replaced by its successor, which the test imports, re-exports or drives through a fixture. One row's `why`, and its copy in the `tests/placement.json` register, named `execution/source.ts`; both now name `source.service.ts`. The table's rule-1 check names a test beside its subject after the subject's file. So the move's `execution/apply.fourth-effects-sequence.integration.test.ts` becomes `apply.service.fourth-effects-sequence.integration.test.ts`, with its table row and `intake-server/TESTING.md` updated to match. Round 9 found that `operations/history-identity.integration.test.ts` breaks the same rule (its only subject is `history-identity.service.ts`); the checker accepted it only because the file had not moved. It is now `history-identity.service.integration.test.ts`, with its row's `to` updated. Search: every file present at `901435c2d` and gone at the head, and every test path the move retired, over the files this branch changes and over active docs, JSON, scripts and workflows. Nothing else named one.

### PR-C: placement decisions (2026-12-14)

- **Aggregates.** Review's repositories: `reviews` (`manual_review`), `preparations` (prepare commands and outcomes, preparations and their review, lot and media rows), `target-reads` (preparation reads and the Part transfer reads, whose tables task 1 gave Review), `match-validations` (validations, finding pages and Match list reads), `runs` (approvals and runs), `dispatches` and `preparation-issues`. `foreign-reads.repository.ts` holds the single-owner carry-overs on Media's (`media_evidence`, `media_batch`), Capture's (`capture_observation`) and Processing's tables, so each of those owners' PRs empties one file.
- **Services.** Every file the placement rule names became a service, 21 in all, and a second pass found no more. `review/repository.ts` became `manual.service.ts` (`manualService`), `review/commands.ts` became `run-commands.service.ts` and `operator-review/repository.ts` became `operator-review.service.ts` (`operatorReviewService`). `review/reads.service.ts` is the pass-through for other modules: `operator-review` (reviews, unapproved preparations, a preparation's lots) and `header` (import header runs).
- **Joined statements.** Four reads and locks moved to `joined`: the dispatch lock with its command (`331bd2629a88e83e`), the undelivered-dispatch read over `outbox` (`fc26cd72c16445d0` at round 1, `360edeb2df78ab17` since round 2 passed its limit), cutover's `FOR SHARE` over `executor_run` (`73633b92fecd8cc7`) and its latest-dispatch read (`b9ad1c6de1c423f3`), all in `dispatches.repository.ts`, and the issue page read over `capture_batch` (`3a222d94ca9ad738`) in `preparation-issues.repository.ts`. Processing's joined read in `processing/match/local-reads.ts` stays for PR-G.
- **Bound values.** Fourteen statements changed fingerprint, each because a value the statement computed is now computed by the service and passed in, as the repository rule requires: generated IDs (`randomUUID()` for reviews and the start dispatch), the round number's source, the transfer read's key, kind and outcome, the dispatch's settled state and code, the validation result, the preview bytes and validation digest, and `MAX_LISTED_PREPARATIONS` as a `limit`. Each is evaluated at the same point as before, before the statement runs. The transfer read result spreads `journalResponse(responseBytes)`, which writes the same three columns the inline code did, with the same `sha256`.
- **Schema.** The Part transfer read tables (`manual_transfer_read_intent`, `manual_transfer_read_result`) are now defined in `review/schema.ts`, their owner's schema, rather than `execution/schema.ts`. Their migrations and grants are unchanged.
- **Names.** Review's approval and run inserts are `insertManualApproval` and `insertManualRun`, so they don't share names with execution's `insertApproval` and `insertRun`.
- **Carry-over limit.** `insertRecoveryCommand` still derives the `manual-recovery:` workflow ID; tasks.md records it for PR-I.

### PR-C: adversarial pass before round 1 (2026-12-14)

What the change does: moves every statement on Review's tables into Review's repositories; renames Review's and Operator Review's use-case files to services; switches Operator Review's and Header's reads to `review/reads.service.ts`; lists five joined statements; marks `review` migrated.

What I tried, and what I found:

- **Statement set.** For the files the change touches, the base map's 78 legacy statements and fragment producers and the head's 78 statements match by fingerprint, apart from the fourteen above. I compared each of the fourteen's shapes with its base: the only differences are the passed-in values.
- **Statement order.** PR-B's order check, with the fourteen fingerprints aliased and the pass-throughs expanded, finds every base file's statements in the same order. The four differences it reports are the deleted fragment file, `retainedTransfer` (a column list), two unchanged Processing files and cutover's existing call to `selectDeploymentBuild`, which shares a repository function's name.
- **Connection.** Each moved statement runs on the receiver it had: the outcome read and the issue page read on `pool`, the undelivered-dispatch read on `pool`, everything else on the caller's `client`. The pass-throughs forward the caller's client.
- **Transaction bounds.** No repository opens a transaction or sets isolation. `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY` and Operator Review's preview savepoint stay in services.
- **Digests and bytes.** Repositories hash only bytes they store, with `#/digest.ts`'s `sha256`, the function `db/authority.ts` re-exports. No read moved between its query and its `verifyBytes`.
- **Paths.** A search for every removed or renamed path over tracked files outside archives finds only this change's own plan text and `capture-boundaries.policy.test.ts`'s matcher inputs, which the task leaves alone. Cited line numbers in Markdown and two frontend test comments were rechecked against the moved code.
- **Impact report.** The report ran out of memory: a helper script had written `table-ownership.json` as one line, and the report's path search joins every run of quoted pieces on a matched line. The map is formatted again, as `ownership.cjs generate` writes it. The search's blow-up is filed as [#867](https://github.com/MitchReyno/InvenTree-Importer/issues/867), with a `TODO(#867)` at `joinedPieces`.
- **Names in text.** The placement table's `why` strings named `manualRepository` and `operatorRepository`, and four plan lines named `prepare-selection.ts` or `stage-plan.ts` bare. They now name the successors. Bare `commands.ts`, `effects-plan.ts` and `repository.ts` mentions elsewhere are other modules' files, and notes that record past rounds are left as written.
- Fixes: the two inserts' names, above, the map's formatting and the stale names.

### PR-C: review round 1 (2026-12-15, GPT-6.2 Sol, `a41721a59`)

1. **Blocking: two preparation values were computed after the validation-journal reads.** The base converted the target revision with `BigInt` and hashed the review bytes inside the insert's values, before `matchValidationDigest` ran its two queries. `insertPreparation` computed them after those queries. Fixed: `prepare-selection.service.ts` computes both before the call, in the base's order, and the repository takes them as values.
2. **Medium: the PR body did not list moved statements no test reaches.** PR-B's symbol-resolved call graph, starting from every test file, reaches every function in Review's repositories, so the body now says there are none.
3. **Low: two fixture citations kept their pre-move line numbers** (`BatchRevision.test.tsx`). Fixed.

Impact check before round 2:

- **Same class (a value computed in a repository whose base position preceded another statement).** I searched every call to a Review repository function for an `await` in its arguments: only `insertPreparation`, now fixed. I also searched Review's repositories for throwing conversions: `BigInt`, `randomUUID`, `Date`. Only the approval's round number (`runs.repository.ts`) remains, and the base computed it inline in that insert's values too, with nothing awaited between.
- **Readers of the changed signature.** `insertPreparation` has one caller. Typecheck is clean. `routes.preparation-tree.integration` and `manual.functional` pass (12 tests).
- **Citations.** The citation audit now covers every tracked text file, not only Markdown. It checked 59 citations and flags only the four judged earlier.
- **Formatting.** Prettier listed nine files this change left unformatted, because the rename scripts lengthened lines. They were formatted at base, and CI's lint job runs `pnpm format:check`. They are formatted now, `pnpm format:check` passes over the repository, and the ownership check still passes, so no fingerprint changed.

### PR-C: merge of `main` after round 1

`main` gained bi-061-intake-tests-by-subject's PR-C ([#865](https://github.com/MitchReyno/InvenTree-Importer/pull/865)), which split four test files and removed the move tooling, including the placement table `tooling/test-placement/intake-subjects.json`. That table's edits on this branch (one subject path and three `why` strings) go with it. `tests/placement.json` keeps `main`'s rows, plus this branch's `runner.service.ts` in one `why`. None of the split files names a path or export this branch renamed. On the merge: typecheck, `format:check`, the placement check, the ownership check and `test:tooling` (794/794) pass.

### PR-C: review round 2

Round 2 reviewed `cabf0f037` and found one blocking problem and two Low ones.

1. **Blocking: repositories set workflow limits.** This is the same class as PR-B's domain values. The activity and header run reads hard-coded `101`, the workspace's unapproved preparations `21` and the runner's undelivered dispatches `10`. Fixed: each takes a `limit`. `manual.service.ts` keeps `ACTIVITY_RUNS` (100) and `LISTED_PREPARATIONS` (20), `header/imports.ts` keeps `IMPORT_RUNS` (100), and each passes its cap plus one and uses the same constant to slice and to decide truncation. `runner.service.ts` keeps `DISPATCHES_PER_PASS` (10). Bound values and statement order are unchanged. The dispatch read is a joined entry, so its fingerprint in the map changed with it; its tables and access did not.
2. **Low: joined entries had no reason.** The design asks for a one-line reason per entry. None of the eleven had one, including PR-B's six; all eleven now do. `ownership.cjs generate` keeps the field.
3. **Low: three fixture citations in `BatchRevision.test.tsx` shifted** when round 1 formatted `selection.service.ts`. Fixed. Rerunning the citation audit on the current tree found twelve more citations to Review files shifted by the formatting and this round's constants, in `docs/agent-sessions.md`, `bi-043-import-parity-with-cli/design.md`, `bi-049-match-outcome-levels/notes.md` and `bi-033-provision-grants-once/design.md`; each now moves by its measured offset. Citations in this file's earlier round records are left as written, since they describe the code at that round. The audit's two remaining flags are the `runner.ts` ones judged earlier.

Impact check:

- Readers: each changed repository function has one caller, the service named above, or `reads.service.ts` for the header read, whose one caller is `header/imports.ts`.
- Siblings: searched every Review and operator-review repository for `.limit(<n>)` and `LIMIT <n>`. Only two `.limit(1)` latest-row reads remain, the same shape PR-B kept. `operator-review/impact.service.ts` already passed `MAX_LISTED_PREPARATIONS`.
- Order and state: the limits are constants, evaluated before each statement as the literals were. Nothing stored changes.
- Tests: header routes and header-work, attention, operator-review, `manual.functional` and `effects-cutover-scheduler.functional` pass (39/39).

### PR-C: review round 3

Round 3 reviewed `50c40df1c`. It found two blocking problems and two Low ones.

1. **Blocking: repositories still wrote workflow values.** These are the dispatch transitions' states and codes (`interrupted`/`verification_only_runner`, `running`, `finished`/`null`, `interrupted`/`original_run_inspection_required`) and the approval round's `count(*)+1`. This is the third round in a row to find a case of one class: round 1's evaluation order, round 2's limits, now these. So the loop stopped patching cases and wrote the rule down:
   - **The rule:** every value a repository writes, or limits a read by, comes from a parameter or a storage mapping of one. Literals and arithmetic in written values are not allowed; literals in predicates are query shape. It is now in `intake-server/CODE_GUIDELINES.md`, so PR-D to PR-I are written and reviewed against it.
   - **The sweep:** a script listed every literal in `values()` and `set()` objects, every quoted literal in raw `INSERT`/`UPDATE`/`SELECT` text, and every arithmetic, clock or `LIMIT n` in SQL, across Review's repositories and PR-B's. Results:
     - The four dispatch transitions become `settleDispatch` (already there, the same statement shape as the verification-only one), `setDispatchState` and `settleRunningDispatch`. `runner.service.ts` passes the state and code at each point the base wrote them.
     - `selectNextRound` becomes `selectApprovalCount`. `approve-preparation.service.ts` computes `BigInt(count) + 1n` right before the insert, which now takes a `bigint`.
     - One sibling in PR-B's merged code: `insertStockReadIntent` wrote `kind: 'get_stock'`. `verification.service.ts`, its one caller, now passes it.
     - Two literals remain, in the carry-over `commands` inserts on `db`'s table (`kind`, `queueName` in `insertApplyCommand` and `insertRecoveryCommand`). Their fingerprints are pinned until PR-I, as with their workflow IDs, so tasks.md's PR-I items now list them too.
     - The raw-SQL hits are `'hex'` encodings (storage) and predicate literals, which the rule allows.
   - **Making it a test:** tasks.md's PR-I adds this rule to the policy test, so CI runs the sweep.
2. **Blocking: `match-validations.repository.ts` imported `ValidationPin` from Processing's `validation.ts`,** a use-case module not yet renamed `*.service.ts`, so ESLint's rule did not see it. The pin's four fields are now typed from the table's insert type. A sweep of every type import in Review, Execution and Operations repositories found only plain modules (plans, journal response, config, transport types).
3. **Low, fixed:** three repository comments still named fixed limits; they now say `limit`.
4. **Low, fixed:** the design's joined-statement example pointed at `cutover.service.ts`; it now names `selectLatestTargetDispatches` in `dispatches.repository.ts`.

Impact check:

- Readers: each changed function has one caller: `runner.service.ts`, `approve-preparation.service.ts`, `verification.service.ts` or `match-gate.service.ts`. Typecheck is clean.
- Order: each passed value is a constant, or (for the round) is computed from the count read just before the insert, with no awaited statement between, as before. The guarded `running` updates keep their predicate and the `rowCount` check before publication.
- Fingerprints: none of the changed statements is a joined, legacy or fragment entry. The ownership check reports 0 failures and entries-shrink did not grow.
- Tests: `manual.functional`, `effects-cutover.functional`, `effects-cutover-scheduler.functional`, `match-validation.integration`, `executor.functional` and `routes.preparation-tree.integration` pass (97/97).

### PR-C: review round 4

Round 4 reviewed `671208fee`. It reported five blocking cases and one Low case against round 3's written rule.

- **Two were domain values the sweep missed** in PR-B's merged code. Its regex looked for `+ 1` only after `count(*)` in a Drizzle `sql` template, and did not look for `coalesce` defaults.
  - `selectNextStockReadAttempt` returned `count(*)::int+1`. Now `selectStockReadAttempts` returns the count, and `verification.service.ts` adds one between the same read and insert.
  - `selectCancelVersion` mapped no cancellation to `0` with `coalesce`. It now returns `max(id)::text` or null, and `cancellation.service.ts` applies `?? '0'` right after the query.
- **Three were storage shape that round 3's wording had dropped:**

  - `LIMIT 1` on six single-row reads;
  - `NULL` clearing the guards' `activeRun`;
  - `gen_random_uuid()` for the restored history identity. PR-B round 2's rule had allowed generated row IDs.

  The guideline now lists these as storage shape that stays in the repository, along with predicate literals. PR-I's policy check allows the same shapes. This is a correction to the rule's wording, not an exception, so those cases are unchanged.
- **Low:** the designation update writes the profile `'designated-inventree'` in a carry-over on `db`'s `target`. It is added to PR-I's list with the two `commands` inserts.

Sweep, widened: `coalesce(`, `gen_random_uuid`, `random()`, `now()`, `clock_timestamp`, `+ <n>`, `greatest`, `least` and `CASE WHEN` over every Review, Execution and Operations repository and operator-review module. Remaining matches: the history identity's generated ID (allowed) and a `CASE WHEN` in an `ORDER BY` (query shape).

Impact check: `cancellationVersion` has five callers and returns the same string as before. `verifyKnownStock` is the attempt read's only caller. Neither statement is a joined, legacy or fragment entry: the ownership check reports 0 failures and entries-shrink did not grow. The checks run were typecheck, eslint on `src/execution` and `src/review`, and `format:check`. `executor.functional`, `executor-dbos.functional`, `manual.functional`, `effects-cutover.functional` and the fourth-effects sequence test pass (69/69).

### PR-C: review round 5

Round 5 reviewed `d8602f81e` and found no blocking problem. Two Low documentation findings are fixed:

- The undelivered-dispatch fingerprint in the placement notes and the PR body was round 1's; both now give round 2's as well.
- The design's carry-over example named `run-commands.service.ts` as holding the `command` and `outbox` inserts; it now names `dispatches.repository.ts` for the statements and the service for their order.

The review loop stops here.

### PR-C: gates

On `f99e2c8bb`, CI passed, including the full PostgreSQL and process tiers. The tier-baseline comparison of `main` (`53d71950b`, run 49296969722) with the head (run 49306823608) gives 2131 cases each, across 7 shards. PostgreSQL has 1011 cases and process parallel 1111 (19 skipped on both sides). Process serial has 9. No test failed on either side, and no case was added or lost.

### PR-D: placement decisions (2026-12-15)

- **Aggregates.** Capture's repositories: `batch` (batches, sources, notes, revisions and edit publications), `subjects` (subjects and Parts), `lots`, `lot-evidence` (lot memberships), `lot-history` (lineage, retirements and reexamine reasons), `observations`, `evidence-observations` (evidence observations and their corrections), `selections` (selections, contexts, group locations and fill confirmations), `instructions` (instructions and issue dispositions), `catalogue-drafts` and `settings` (settings intents, notes, reference drafts and `batch_defaults`). `privileges` holds the two `has_table_privilege` reads.
- **Services.** `capture/repository.ts` became `capture.service.ts`, and its factory `captureRepository` became `captureService`. The eleven other capture files that ran SQL became services under their own names: `batch-defaults`, `catalogue-drafts`, `context`, `evidence-observation-read`, `evidence-observations`, `locations`, `operator-commands`, `review-context`, `settings-intent`, `stock-details` and `target-context`. The five caller-facing lock functions keep their names in `capture.service.ts`; only their statements moved.
- **Other modules.** `capture/reads.service.ts` has 40 pass-through functions, each running on the caller's client, for the 45 single-owner capture statements in `agents`, `media`, `processing`, `records` and `review`. Several sites that ran the same statement now share one function. Where a caller had a local function with a pass-through's name (`currentInstructions`, `reexamineReasons`, `templateLabels`), the import is aliased and the local function kept.
- **Joined statements.** Two legacy entries became joined: the visible-observations read over `media_version` (`af79ce9d887da698`, in `evidence-observations.repository.ts`) and the agent settings and batch defaults read (`ca197be54bda61cf`, in `settings.repository.ts`). Joined reads of capture tables in other modules' files wait for their consumers' PRs.
- **Storage shape.** Capture writes the transaction time with `now()` (`capture_batch.updated_at`, `capture_lot.excluded_at`) and updates titles, archive flags and labels with `coalesce(<parameter>, <column>)`. Both now count as storage shape in the guideline and in PR-I's policy check. Passing an application time instead would change the clock and lose the transaction's single time, which option B does not allow; `coalesce` writes the parameter or leaves the column as it is. A `coalesce` that supplies a default value, as in PR-C round 4, is still a domain value.
- **Tests.** `repository.{builder-parity,intent,locks}.integration.test.ts` are now `capture.service.*`. `capture-boundaries.policy.test.ts` scans every `*.service.ts` and `*.repository.ts` under `capture/`, recursively. It asserts that `capture.service.ts`, which holds both the record-edit dispatch and its handler, is in the set, and that each file has imports. Adding an operator-review import to `lots.repository.ts` made it fail.

### PR-D: adversarial pass before round 1 (2026-12-15)

What the change does: moves every statement on Capture's tables into Capture's repositories, renames Capture's SQL-running files to services, switches the other modules' single-owner capture statements to `capture/reads.service.ts`, lists two joined statements and marks `capture` migrated.

What I tried, and what I found:

- **Statement set.** The base has 1103 statements and the head 1061. 106 base fingerprints have no twin and 63 head fingerprints are new. Pairing them by tables, columns, operations and literals left 73 pairs that differ. Of these, 59 differ only in literals and computed values the callers now pass. I compared the risky ones by hand, the evidence-observation inserts and the lot estimate update among them: the values are the same expressions, moved into the call. I checked the other 14 by hand as well:

  - the pause locks inline the scope that `inScope` built;
  - the `captureParts` inserts use shorthand keys;
  - the subject revision bumps map to `touchSubject` and `relabelSubject`;
  - the observation count is `countObservations`;
  - the raw `FOR SHARE` reads in `session-runner.ts` now use Drizzle builders, which take the same lock;
  - the stream and revision reads are `selectBatchStream` and `selectBatchRevision`.

  The 43 fewer statements are duplicates merged into one function.
- **Statement order.** For each base function, I compared the sequence of tables, writes and locks with the same-named head function, expanding repository calls and pass-throughs. 159 functions match and 23 differ. Every difference is one of these:
  - a local wrapper that shares a repository function's name (`lockLots`, `bumpObservationSet`, `insertSelection`, `currentInstructions`);
  - a same-named function in another module (`snapshot`, `selectRetirements`);
  - the raw and Drizzle spellings of `FOR SHARE`;
  - the lot include/exclude ternary, now an `if` with one statement per branch;
  - a function that moved into a repository.
- **Written values.** The literal sweep over the capture repositories finds only the `coalesce` and `now()` shapes above.
- **No SQL in services.** No capture service has SQL apart from `transaction` and the repeatable-read `SET TRANSACTION`.
- **Connections.** Within `capture`, only `routes.ts` passes a pool to services. Other modules' files that call `reads.service.ts` are renamed in their own owners' PRs.
- **Connection and role.** Each pass-through runs on the caller's client, so the Examine writer's statements still run under `agent_writer`. The revision checks (412 and 409) stay in the services, before the writes they guard.
- **Paths and cites.** A search for every renamed capture path found the live docs, test comments and two active plans. They now name the new files. Line-number cites into the old files were replaced with function names, since most had already drifted. Archived plans and notes of past rounds are left as written. The rename also rewrote the frontend's own `capture/context.ts` entry in the unused-code baseline; that entry is restored.
- **Unused exports.** `lint:unused` passes with the baseline's renamed entry, so every new repository export has a caller.
- Fixes: the baseline entry, the cites, the recursive boundary scan and the guideline's storage-shape list.

### PR-D: review round 1 (2026-12-15)

GPT-6.2 Sol on `848004492`. Three blocking findings, one Low:

1. **The send gate's statement text changed.** `session-runner.ts`'s send gate ran a raw `SELECT archived FROM public.capture_batch WHERE id=$1 FOR SHARE`. I had pointed it at the Drizzle read the claim uses, which takes the same lock with different text. Fixed: `shareBatchArchivedForSend` in `batch.repository.ts` keeps the raw statement, through `lockBatchArchivedSharedForSend` in `reads.service.ts`. The claim keeps the Drizzle read.
2. **Pause and Resume lost their nested scope `and`.** `pause.ts`'s `inScope` grouped the actor, target and context predicates in their own `and`, which shows in the SQL's parentheses. Fixed: `lockScopedBatch` and `lockLiveScopedBatches` nest them again, written inline. A shared helper would be a new fragment, which `entries-shrink` counts as an exception. A fake-client trace of `setBatchPause` and `setAllPause` gives the base's SQL exactly.
3. **Atomic `+ 1` on revision and version columns.** `subjects.repository.ts` (four functions) and `lots.repository.ts` (`observation_set_version`) increment in place. Moving the increment to a service would need a read first and change both the statement and its concurrency. The service decides when to call them. The guideline's storage-shape list and the PR-I policy task now allow an atomic `+ 1` on the row's own version or revision column, and nothing else. PR-C's approval round, a `count(*) + 1`, still fails.
4. (Low) `frontend/src/test/capture-history.ts` cited `touchBatchSubject` for lot and part edits. It now cites `reviseSubject` in `applyLockedCaptureEdit`'s `lot` and `part` cases.

Findings 1 and 2 were in the 14 differences my adversarial pass checked by hand and judged equivalent. Equivalent SQL is not enough: the rule is the same text. So the class is a statement whose text changes while its meaning does not. Two mechanical checks now cover it:

- **Runtime trace.** A `pg` hook logs every statement text during the 18 PostgreSQL files listed in the PR body, on the base and on the head. After normalising IDs, strings and numbers, the sets differ by one more case and two test-only statements. The extra case is `settings-intent.service.ts`'s location check, which I had merged into `selectReferencedObservation`. That function orders its predicates `batch_id, id, …` where the base had `id, batch_id, …`. Fixed: `selectOwnedLocationObservation` keeps the base's order. The two test-only statements are an unordered catalogue `LOCK TABLE` in `agent-hints.integration.test.ts`, and that file's retry on random IDs. On the fixed head, only those two remain.
- **Static strict shape.** Every statement's analyser shape is compared with order and nesting kept. Literals, field accesses and `values()`/`set()` arguments are blanked: Drizzle builds `INSERT` and `UPDATE SET` columns in table order, as `buildUpdateSet` and `buildInsertQuery` show. Every head statement matches a base statement except seven pairs:

  - five differ only by a value the service passes in (`limit + 1`, `Number(offset)`, `String(quantity)`, `!reexamine`, `BigInt(revision)`), or by the inbox lock's `rows[0].batch_id`, or by the batch list's archived ternary, whose condition is now a boolean;
  - the two Pause locks spell the nested `and` inline instead of `inScope(…)`, with the same SQL.

  `sql` template texts were compared too. They are the same, apart from `native_batch:${…}`, a JS value the service now builds.

Impact check of the fixes:

- **Readers.**
  - `lockBatchArchivedShared` is still called by the claim (`session-runner.ts`); the send gate calls the new `...ForSend` and reads `.rows[0]`.
  - `lockScopedBatch`'s callers are `pause.ts` `setBatchPause`. `lockLiveScopedBatches`' caller is `setAllPause`. `instructions.ts` uses `shareScopedBatch`, which was flat in the base and stays flat.
  - `selectReferencedObservation` keeps its two callers, `capture.service.ts` and `locations.service.ts`, both batch-first in the base.
- **Siblings.** The searches were the two traces above, over every statement. Each match is listed there.
- **Order.** No statement moved: the fixes change text only.
- **State.** None.

Checks on the fixes: typecheck (intake-server, frontend), eslint, prettier, ownership check (0), entries-shrink (did not grow), `lint:unused`, `lint:markdown`, `test:policy`, and the 18 PostgreSQL files (121 passed).

### PR-D: review round 2 (2026-12-15)

GPT-6.2 Sol on `121271b52`. Two blocking findings, one Low:

1. **Four raw strings lost two spaces of indentation inside the SQL.** These were the batch titles and subject labels reads (from `sessions.ts`), the instruction relay's batch read (from `instructions.ts`) and the correction insert (from `evidence-observations.ts`). Moving them out one level re-indented the text inside the string. It is the same class as round 1, and the round-1 checks could not see it: the runtime trace and the analyser both collapse whitespace. Fixed: each string is copied byte for byte from the base. The class now has an exact check, `rawsql2`. It takes every string or template literal in `intake-server/src` (tests excluded) that starts with a SQL keyword, plus every `sql` template, and compares the multisets byte for byte. Base and head now match: 845 base texts and 832 head texts, the difference being merged duplicates.
2. **The repository built the stream key.** `insertBatchStream` wrote `capture:${id}`, a domain key. Fixed: `insertStream` in `db/stream.repository.ts` takes `{ id, streamKey }` (design exception 1 lets any module call `db`'s repositories). `captureService.create` passes `capture:${id}` at the same call point, on the same client. Drizzle builds the same `INSERT`. The carry-over's legacy entry `de09ed8c95da9a0c` is removed.
3. (Low) `intake-server/ARCHITECTURE.md` named `repository.ts` for record edits. It now names `applyRecordEdit` in `capture/capture.service.ts`. A search for bare `` `repository.ts` `` mentions in live docs found no other.

Impact check of the fixes:

- **Readers.** `insertStream`'s only caller is `create`. `insertBatchStream` had no other caller.
- **Siblings.** A search for composed keys (`` `name:${` ``) in every `*.repository.ts` found three:
  - `execution/runs.repository.ts` `stock:` and `review/dispatches.repository.ts` `manual-recovery:` are pinned carry-overs, already listed for PR-I;
  - `execution/writer-lock.repository.ts` `bench-stock-writer:` is the advisory lock's own name, kept in its lock function as the guideline says.
- **Order.** The stream insert runs at the same point; the string fixes change no order.
- **State.** None.

Checks on the fixes: typecheck, eslint, `format:check`, ownership check (0), entries-shrink (did not grow), `lint:unused`, `lint:markdown`, `test:policy`, the exact text comparison above, and the 18 PostgreSQL files (121 passed).

### PR-D: review round 3 (2026-12-15)

GPT-6.2 Sol on `4ed137027`. No blocking findings. The three Low findings were all about plan wording, and all are fixed:

- **Merge rule.** The design's merge rule and the "diff reads as a move" rule still allowed whitespace to be normalised inside SQL. Both now require the text sent to PostgreSQL to match byte for byte. Only the TypeScript around a literal may be re-indented.
- **Task 4.6.** It was ticked before the exact-head tier comparison had run. It is unticked until that comparison is recorded.
- **Plain-module example.** The design kept `capture/stock-details.ts` as an example of a plain module, but PR-D moved that file whole into `stock-details.service.ts`. The design now says so.

Tier baseline for `848004492` against `13a432bac` (runs 49324840393 and 49324849084): every shard manifest names its SHA. Each side ran 7 shards and 2251 cases, and the per-tier names and outcomes match:

- `test:pg`: 1011 cases, 0 failed, 0 skipped;
- `test:process:parallel`: 1231 cases, 0 failed, 19 skipped;
- `test:process:serial`: 9 cases, 0 failed, 0 skipped.

The commits after it change SQL string whitespace, the stream insert and docs, so the comparison is dispatched again for the final head.

Tier baseline on the final head, `1ea89b2ed` against `13a432bac` (runs 49324840393 and 49335319162): every shard manifest names its SHA. Each side ran 7 shards and 2251 cases, and the per-tier names and outcomes match. `test:pg` ran 1011 cases, `test:process:parallel` 1231 (19 skipped) and `test:process:serial` 9, with no failures. PR CI on `1ea89b2ed` passed, intake database jobs included. Task 4.6 is ticked on this evidence.

### PR-E: placement decisions (2026-12-15)

- **Aggregates.** Media's repositories: `batches` (media batch rows and revisions), `blobs` (blobs and the store identity), `evidence` (evidence items, versions and notes), `decode` (decode commands, claims, deferrals, derivations and results), `previews` (previews and renditions), `rendition-backfill`, `figure-renders` (the render queue and blob releases, now media's), `groups` (groups, memberships, links and attachment selections), `image-selections`, `pins` (command bindings, command pins and approval pins), `removals` (removal rows and the `versionRemovedSql` fragment) and `locks` (advisory lock handles and the checks that inspect held locks). `src/db/command.repository.ts` holds the one `command` read media used, because `db` owns that table.
- **Services.** `media/repository.ts` became `media.service.ts`, and its factory `mediaRepository` became `mediaService`. `media/commands.ts` became `batches.service.ts`. Every other media file that ran SQL or passed a client to a service became a service under its own name, among them `worker`, `backfill`, `figure-renders`, `inputs`, `encoding`, `read`, `content`, `edit` and `removal`. `drain.ts` stays a worker loop that passes a pool, `transaction.ts` a transaction helper and `figure-render-consumer.ts` a channel adapter.
- **Constants and types.** The backfill's claim expiry, backoff and attempt limit moved to `rendition-backfill-policy.ts`, which both the service and the repository's eligibility fragment read. `ImageRole` and `DecodeState` moved to `image-selection-model.ts`, so the image-selections repository imports no service.
- **Other modules.** `media/reads.service.ts` has pass-through functions, each running on the caller's client, for the single-owner media statements in `agents`, `capture`, `operations`, `processing` and `review`. `operations/archived-blobs.repository.ts` is deleted, its blob page read now `selectBlobPage` in media's blobs repository, and Review's media label reads left `review/foreign-reads.repository.ts`. Joined reads of media tables in modules not yet migrated stay as legacy entries for their consumers' PRs.
- **Joined statements.** Ten legacy entries in media's files became joined entries: the decode claim lock (`8891c90a4a004ed4`), the version observation read (`a444b9395dab1cc1`), the render sweep's joined delete (`adde575cc66c3cdb`), the two served-render reads (`e9286192581ef696`, `fe920fced15ffe09`), the two pin reads (`0444014d16121af6`, `f2c72704c7659022`), the region crop and photo-view reads (`7b0ead366789b19b`, `a890392de5cc39ec`) and the backfill recovery (`53e317d247b5cc23`).
- **Declared text changes.** Eight raw statements wrote a literal or SQL-computed value, or limited a read by a literal, which the written-values rule does not allow in a repository. Each value is now a bound parameter the service passes, equal to the old value:

  1. backfill recovery: `SET outcome = 'interrupted'` became `$5`; `retry_after = $5::timestamptz + make_interval(secs => $6)` and `… $7)` became `$6::timestamptz` and `$7::timestamptz`, which the service computes as `now + BACKOFF_MS[0]` and `now + BACKOFF_MS[1]`. Both are whole milliseconds added to the same `now`, so the stored time is the same. The `CASE a.attempt` choosing between them stays in SQL.
  2. backfill claim insert: `'claimed'` became `$5` (`VALUES($1, …, $7)`), passed as `'claimed'`.
  3. backfill candidates: `LIMIT 10` became `LIMIT $5`, passed as `CANDIDATES_PER_PASS = 10`.
  4. render failure: `SET state='failed'` became `state=$2`, passed as `'failed'`.
  5. rendered view: `SET state='ready'` became `state=$7`, passed as `'ready'`.
  6. rendered preview: `SET state='ready'` became `state=$6`, passed as `'ready'`.
  7. requeue: `SET state='queued', attempts=0` became `state=$2, attempts=$3`, passed as `'queued'` and `0`.
  8. due blob releases: `LIMIT 100` became `LIMIT $2`, passed as `RELEASES_PER_SWEEP = 100`.

  The design's behaviour-neutrality section now names this exception. The render lease's `attempts=attempts+1` and the deferral's `attempts=attempts-1` stay in SQL: the guideline's storage-shape list now allows an atomic `+ 1` or `- 1` on the row's own attempt counter, and a `CASE` on the row's own column that picks between parameters.
- **Tests and docs.** The `sessions` hint policy test allowed the photo-view read in `media/content.ts`; that read is now in `media/previews.repository.ts`, and the allow-list names it. Live docs and test comments name the renamed files. `tests/qualification/media-load.ts` still loads `media/backfill.ts` from the baseline checkout, which is the old tree. Other changes' plans are left as written.

### PR-E: adversarial pass before round 1 (2026-12-15)

What the change does: moves every statement on media's tables into media's repositories, renames media's SQL-running files to services, switches the other modules' single-owner media statements to `media/reads.service.ts`, lists ten joined statements, marks `media` migrated and turns eight literals into parameters.

What I tried, and what I found:

- **Raw SQL text.** The base has 832 distinct raw texts and the head 830. The only texts that differ are the eight declared above. The two fewer texts are pairs that now live in one function each. The 13 consumer reads moved into media repositories were copied programmatically from the literal, so their text is byte-identical.
- **Drizzle shapes.** 45 base shapes and 34 head shapes have no strict twin. Every pair differs in one of these ways: the insert's values object is now built at the call site (`values(_)`), an `inArray` list is built at the call site, the decoder build is passed in instead of read in the repository, or it is a declared text change. For the inserts, I compared each call site's object with the old one: the same keys and expressions, `randomUUID()` and `DECODER_BUILD` included.
- **Statement order.** For each base function that touches media tables, I compared the sequence of tables, writes and locks with the same-named head function, expanding repository calls and pass-throughs. 89 match and 19 differ. The differences are: the script counting the `versionRemovedSql` fragment call as a statement (six consumers); functions that moved into a repository (`ownedClaim`, `readBlobPage`, the review label reads, the two capture reads); top-level code; and a `run` name clash with `dev/synthetic-runner.ts`. I read backfill's `run` by hand: the same preview lock, owned-claim lock, blob locks, publish, retain, insert and settle, in the same order.
- **Connections and bindings.** Each moved consumer read passes the same client and the same argument expressions (`version!.version_id`, `[...new Set(evidenceIds)]` and the others) and keeps its row type. The pass-throughs run on the caller's client, so the agent tool reads still run under the session's role.
- **Transactions.** `SAVEPOINT render_candidate` and its rollback stay in the figure-render service. The `pg_notify` is `notifyFigureRender`, called from the service at the point it was sent before, on the same client. `figure-render-consumer.ts` changed only its imports; `local-dispatcher-main.ts` is unchanged.
- **Written values.** A sweep of the media repositories for literals in SET, VALUES and LIMIT finds only the shapes the guideline allows.
- **Paths and cites.** A search for every renamed media path found the live docs, two test comments, the map's ownership reason and the policy test's allow-list. They now name the new files.
- Fixes: the allow-list, the cites and the guideline's storage-shape list.

### PR-E: review round 1 (2026-12-15, GPT-6.2 Sol, `8430d39d0`)

Two blocking findings, one Low and one out of scope. All four are fixed:

- **The render insert chose its conflict clause.** `insertFigureRender` picked between renewing a preview and doing nothing on conflict, from the row's purpose. It is now `insertViewRender` and `insertPreviewRender`, both calling one private insert with the clause, and the service picks one. The assembled SQL is the same.
- **The blob locks validated the digest.** `lockBlob` and `tryLockBlob` computed the lock key through `checkedDigest`, which throws on a bad digest. They are now in `blob-locks.service.ts`, which computes the key and calls `lockBlobKey` and `tryLockBlobKey` in the blobs repository. The error, key and acquisition point are the same.
- (Low) The decode claim took a row lock under a `select` name. It is now `lockNextClaimableDecodeCommand`.
- (Out of scope, but fixed) `tooling/tests/test-placement.test.mjs` still imported `media/blob-store.ts`, so `pnpm test:tooling` would have failed. It imports `blob-store.service.ts`. My path search had looked for quoted `media/<name>.ts` strings and missed `intakeSource('media/…')`. `test:tooling` was not in my gate list; it is now.

Impact check before round 2:

- Readers: every importer of `lockBlob`/`tryLockBlob` (six services, three tests) now imports `blob-locks.service.ts`; the only caller of the render insert is `enqueueFigureRender`; the only caller of the decode claim is the worker.
- Siblings: a search of the media repositories for `throw`, `if (` and ternaries finds none now. Their non-type imports are schema, `#/db` helpers and `MAX_ATTEMPTS`, which the eligibility fragment splices into its predicate text, unchanged from the base.
- Order: the digest key is computed before the lock statement, as before; the render insert runs at the same point with the same values.
- Checks: tsc, eslint, ownership check (0), the raw SQL comparison (still only the eight declared texts), `test:tooling` (807 passed), `lint:unused`, and 7 PG/process files covering the renders, locks, backfill and media paths (81 passed).

### PR-E: review round 2 (2026-12-15, GPT-6.2 Sol, `4d60f3620`)

No blocking findings. Two Low findings and one out-of-scope finding, all fixed:

- (Low) `intake-server/ARCHITECTURE.md` said other modules read media's tables through `media/reads.service.ts`. It now says single-owner reads do, and that joined statements in modules not yet moved, such as Processing's question-figure states, stay there until their owner change.
- (Low) The channel comment stayed in the figure-render service when `FIGURE_RENDER_CHANNEL` moved. It is now on the constant in the repository.
- (Out of scope) Running Prettier over `src` and `tests` had reformatted 23 recorded InvenTree JSON fixtures and three fixture scripts, which the repository leaves unformatted. They are restored from the base. The three fixture scripts that import renamed media files keep only their import changes. No other changed file differs from the base in whitespace alone.

The fixes change a comment, a doc paragraph and formatting-only fixture files, so the round counts as clean and the loop stops here.

### PR-E: tier baseline and task 5.6

The tier-baseline run on `9e63626bb` (run 49385484257) matches the base run on `338f4dbae` (run 49373355800): 2251 cases in 7 shards on both sides. `test:pg` 1011 passed; `test:process:parallel` 1231 with 19 skipped; `test:process:serial` 9. No case changed outcome.

`media/local-dispatcher-main.ts` is unchanged. `media/figure-render-consumer.ts` changed only its imports: `FIGURE_RENDER_CHANNEL` now comes from the figure-renders repository and the rest from the service. Its listen, unsubscribe-and-release and discard paths are untouched. The `pg_notify` statement is byte-identical and runs on the caller's client at the same point in the enqueue transaction.

### PR-F: placement decisions (2026-12-15)

- Processing outside `match` now has 18 repositories (answers, attempt-currentness, attempt-lots, attempt-state, attempts, brief-pages, inputs, jobs, lanes, lot-groups, lot-jobs, messages, proposal-staleness, proposals, question-details, questions, session-attempts, stage-config) and 43 services. `db/outbox.repository.ts` takes the outbox statements processing used to write inline.
- Other modules reach processing through `reads.service.ts` (53 pass-throughs) and `writes.service.ts` (12): agents (17 files), capture, header and review.
- Renames: `repository.ts` became `processing.service.ts`, `commands.ts` became `jobs.service.ts` and `jobs.ts` became `job-queue.service.ts`. `dependencies`, `media` and `research-sources` became services because they hold no SQL of their own.
- A naming pass named each repository function for its statement (`select…`, `insert…`, `update…`). Functions with identical bodies in two repositories were merged (16 duplicate definitions). The carry-overs on agents' tables were split back into their base shapes (`insertNativeSession`, `insertJobSession`, `insertLineageSession`, `selectSessionStates`, `selectInterruptedSessionStates`, `selectAgentSlot`), since the design moves carry-overs unchanged.
- `CLASSIFIED_SESSIONS` stays agents' fragment producer in `agents/session/sessions.ts`; processing's `selectBatchSessionSummaries` imports it. Moving it would have made a new processing producer.
- `SESSION_PEER_LOTS` is the inline peer-lots subquery of `agents/tools/history.ts`, extracted unchanged into `session-attempts.repository.ts`. `entries-shrink.cjs` now treats a legacy statement extracted unchanged into a one-statement producer as a move: each removed legacy occurrence covers one consumer and can no longer back a `joined` entry. The design's shrink-check section and the tooling tests (four new cases, one mutation-checked) say so.
- The worker-profile filter in `agents/session/slots.ts` (`queuedAhead`'s drain fence) was a single-owner reference to `processing_attempt.profile_id`. Agents still decides which profiles a worker runs (`workerRunsProfiles`). Processing's `attemptProfileIn` and `attemptProfileNotIn` in `attempts.repository.ts` build the predicate, reached through `reads.service.ts`, so `queuedAhead`'s joined read keeps its fingerprint (changed in round 1).
- Literal to parameter, each passed by its service with the old value: `updateMembershipsReleased` state, `selectExamineCandidates` limit (`CANDIDATES_PER_SWEEP = 50`), `insertSessionLineage` kind, `updateReadyJobWaiting` state, `updateJobUnclaimed` state, `insertUnclaimedJob` state and queue generation (`FIRST_QUEUE_GENERATION = 1`), `updateJobClaimed` state, `updateDetachedJobSuperseded` state, `updateJobQueuedAttempt` state, `insertSupersededStale` reason and `updateMemberOpenQuestions` state.
- Kept as storage shape: `brief-pages` `read_at=clock_timestamp()`, the `inputs` INSERT…SELECT that aggregates the selected rows with `jsonb_object_agg`, `proposals` `processing_match_binding($2)`, and `queue_generation+1` as the row's own counter step.
- The map lists processing's 34 new joined statements with reasons: 30 reads, three locking reads and one write. Legacy entries fell from 532 to 288 and joined rose from 23 to 57.
- Stale citations of processing paths in frontend tests, contracts testing helpers, `docs/agent-sessions.md` and `docs/tech-debt.md` now name functions. Other active changes' plans still cite old processing files and are left as written, as in PR-E, except `bi-034-catch-version-skew-early`, whose cited file this PR deletes.

### PR-F: adversarial pass before round 1 (2026-12-15, by me)

- SQL text: `rawsql2` compares every SQL literal in base and head. The only differences are the eleven declared literal-to-parameter changes and counts dropped by merging identical functions (``sql`${}+1`` 18 to 13; the `evidence_removed` stale insert 2 to 1). Statement order within each turn (`order-f`) is unchanged except for 17 sites, each a call moved into a service with the same sequence of statements.
- Merged functions: each pair used the same schema tables from the same module, so a merge cannot change which table a call reaches. tsc rules out duplicate or dangling imports.
- Services hold no SQL beyond transaction control (`SET TRANSACTION`, savepoints). The Drizzle repositories write no literals.
- The shrink rule: a multi-statement producer never matches a single legacy fingerprint. An extracted producer's consumers are capped by the removed legacy count. A removed occurrence spent on a producer cannot also back a `joined` entry (tested; dropping the deduction fails that test). The ownership check still places every producer in its owner's repository, so a copy in a foreign module fails.
- Import cycles: `jobs.repository.ts` imports `CLASSIFIED_SESSIONS` from `agents/session/sessions.ts`, which reaches processing through `reads.service.ts`. The constant is read only inside a function, at call time, so module order cannot leave it undefined. `worker-profiles.ts` imports only drizzle.
- Callers of the parameterised functions pass the old literal. tsc checks the literal types (`'released'`, `'unclaimed'`, `'queued'`, `'superseded'`, `'waiting_for_user'`, `'group'`, `'source_superseded'`).

### PR-F: gates before round 1 (2026-12-15)

- intake-server: tsc 0 errors, ESLint clean, fast suite 1258/1258, `test:policy` 65/65, ownership check 0 failures.
- PG files covering the changed statements: lot groups, examine trigger, processing integration, stable identity, stage-output successors and stale edits, step instructions, VM-agent drain, session rows, answered questions and stage briefs, 161/161. The full PG and process tiers run in CI.
- `entries-shrink.cjs` against `5f033a69e`: passes. Its tooling tests: 32/32.
- Prettier on every changed file: clean.
- Root: `lint:readability`, `lint:tests`, `lint:markdown`, `test:tooling`, `test:known-issues` and `lint:unused` all pass.

### PR-F: review round 1 (2026-12-15, GPT-6.2 Sol, `3d797ecf6`)

Four blocking findings, all fixed:

1. The shrink check matched an extracted producer to a removed legacy statement by fingerprint alone, so a statement extracted into another owner's module passed. A removed statement now backs only a producer whose owner owns every table it names. Added a test, mutation-checked, and updated the design's shrink-check sentence.
2. Two more repository writes chose their stale reason: the observation-removed insert (`'evidence_removed'`) and the broken-pins insert (`'source_superseded'`). The first now calls `insertCascadedStale`, whose text is the same statement with `$2`, and its callers pass `'evidence_removed'`. `insertBrokenPinsStale` takes `reason` as `$2`.
3. `workerAttemptsFilter` put the VM-versus-host decision in a repository. `agents/session/worker-profiles.ts` now has `workerRunsProfiles`, which returns the profiles a worker runs (`only`) or never runs (`except`). `workerRunsColumn` uses it, and `queuedAhead` picks `attemptsSealedFor` or `attemptsNotSealedFor`. These are pass-throughs to `attemptProfileIn`/`attemptProfileNotIn` in `attempts.repository.ts`, which build the same `IN`/`NOT IN` on `profile_id` with the same bindings.
4. `brief-pages`'s `read_at=clock_timestamp()` was not on the storage-shape list. The guideline now lists the statement's own time where a repeated write in one transaction must order after the last.

Low, fixed: the declared changes' old and new text is below. Out of scope: `insertJobSession` and `insertLineageSession` still write `'queued'`. They are carry-overs that match base, and PR-H passes the state from the service when agents moves.

Declared SQL text changes (old → new; each new placeholder is bound to the old value by its service):

| Function                                       | Old                                               | New                                       |
| ---------------------------------------------- | ------------------------------------------------- | ----------------------------------------- |
| `updateMembershipsReleased`                    | `SET state='released'`                            | `SET state=$2`                            |
| `selectExamineCandidates`                      | `LIMIT 50`                                        | `LIMIT $7`                                |
| `insertSessionLineage`                         | `VALUES($1,$2,'group',$3)`                        | `VALUES($1,$2,$4,$3)`                     |
| `updateReadyJobWaiting`                        | `SET state='waiting_for_user'`                    | `SET state=$3`                            |
| `updateJobUnclaimed`                           | `state='unclaimed'`                               | `state=$4`                                |
| `insertUnclaimedJob`                           | `VALUES($1,$2,$3,$4,NULL,'unclaimed',now(),1,$5)` | `VALUES($1,$2,$3,$4,NULL,$6,now(),$7,$5)` |
| `updateJobClaimed`                             | `state='queued'`                                  | `state=$4`                                |
| `updateDetachedJobSuperseded`                  | `SET state='superseded'`                          | `SET state=$2`                            |
| `updateJobQueuedAttempt`                       | `state='queued'`                                  | `state=$3`                                |
| `insertSupersededStale`                        | `VALUES ($1,'source_superseded')`                 | `VALUES ($1,$2)`                          |
| `updateMemberOpenQuestions`                    | `SET state='superseded'`                          | `SET state=$3`                            |
| observation removed, now `insertCascadedStale` | `SELECT unnest($1::uuid[]),'evidence_removed'`    | `SELECT unnest($1::uuid[]),$2`            |
| `insertBrokenPinsStale`                        | `SELECT unnest($1::uuid[]),'source_superseded'`   | `SELECT unnest($1::uuid[]),$2`            |

Impact check of the round 1 fixes, before round 2:

- Readers: `workerRunsColumn`'s other callers get the same `IN`/`NOT IN` over the same lists, now built from `workerRunsProfiles`. `insertCascadedStale`'s existing callers are unchanged, and the two moved callers pass `'evidence_removed'` (tsc checks the `StaleReason` type). The broken-pins caller passes `'source_superseded'`.
- Siblings, found by search rather than memory: quoted literals in `SET`, `VALUES` or an `INSERT … SELECT` list across `processing/*.repository.ts` and `db/outbox.repository.ts`, and boolean or numeric literals in `SET` or `VALUES`. The remaining matches are predicates, JSON keys in reads, placeholders and the two carry-overs PR-H owns.
- Order: `queuedAhead` still awaits `drainFenced` before building the predicate. `workerRunsProfiles` is a pure function, so computing it before the fence read changes nothing.
- Shrink rule: the owner comes from the head map's `owners`, which the ownership check keeps complete; a statement on tables of two owners is never eligible.
- Checks after the fixes: tsc 0 errors, ESLint clean, fast suite 1258/1258, `test:policy` 65/65, shrink tests 33/33, ownership check 0 failures, `entries-shrink.cjs 5f033a69e` passes, rawsql shows only the thirteen declared changes, and 8 PG/process files (stable identity, four stale/successor stage-output files, the three VM-agent drain files) 91/91.
- Sibling found by `pnpm impact report`: `agents/session/session-execution.ts` builds the same `workerRunsColumn(config.profileId, processingAttempts.profileId)` inline, inside an agents joined statement that keeps its legacy entry until PR-H. It moves with that statement there.

### PR-F: review round 2 (2026-12-15, GPT-6.2 Sol, `cc8a753a1`)

1. Blocking, fixed: the extraction allowance also applied to a producer the base already listed (or one replacing a removed producer), so moving a listed producer and adding a consumer passed. The allowance now applies only to new producers. Added a mutation-checked test.
2. Low, fixed: the `clock_timestamp()` wording described repeated writes in one transaction. The brief view is written once per transaction after a per-attempt advisory lock, so the guideline now says writes that must order by when they ran, such as a write after a serialising lock.
3. Out of scope, PR-H: the brief-view advisory lock still runs inline in `agents/tools/brief-read.ts`. It becomes a named lock function when agents moves.

Impact check of the fixes: the only reader of the allowance is the producer loop. A producer whose key the base lists, or that replaces a removed one, keeps the cap it had before round 1. `SESSION_PEER_LOTS` is a new producer, so the real map still passes. The guideline and design changes are wording only.

The extraction allowance's shared rule, after two rounds of findings in it: a removed legacy statement S may fund consumers of producer P only when P is a single-statement producer with S's fingerprint (the analyser's, which normalises whitespace and interpolations), P is new to the map (not listed in the base and not replacing a removed producer), P sits in one of its owner's `*.repository.ts` files, that owner owns every table S names in both base and head, and the funded consumers are no more than S's removed occurrences, each spent once across producers and `joined` entries. Each clause has a tooling test that fails when the clause is removed (clauses added in round 3).

### PR-F: review round 3 (2026-12-15, GPT-6.2 Sol, `cef8bc177`)

The third round running with findings in the extraction allowance, so the loop is not converging on that class. `entries-shrink.cjs` is transitional tooling that PR-Z deletes, so its findings take the tooling bar Mitch set on 2026-12-11: a finding blocks only when a file in the repository or a planned task would hit it, and hypothetical inputs become Low known issues filed after merge. The SQL review found no runtime finding.

1. The fingerprint is the analyser's, which normalises whitespace and interpolations and counts only ownership-relevant statements, so a producer whose text differs from the removed statement in those ways still earns credit. Nothing in the repository does this; `SESSION_PEER_LOTS` matches base byte for byte, and each later owner PR's review checks moved text against base. Left for a Low known issue after merge. Making the check prove byte identity would need the source trees, not only the maps.
2. Producers with the same fingerprint in one module are grouped under the first name, so the freshness check cannot see a later name in that group. No module has such a pair today. Left for a Low known issue after merge.
3. Fixed: credit now needs the producer in one of its owner's `*.repository.ts` files, and the table's owner must be the same in base and head. Planned owner PRs could hit this while a module is still unmigrated.
4. Low, fixed: the extraction tests are now their own test with a base that has owners, covering the same producer key on both sides, a replacement, a non-repository file, a reassigned owner and a statement on two owners' tables. Mutating each clause fails at least one case.
5. Low, fixed: the joined count in the placement notes now separates reads, locking reads and the write.

Impact check of the fixes: `producers()` gains an `inRepository` flag read only by the producer loop. Base producers' flags are never read. The base-and-head owner comparison narrows eligibility only. The real map still passes, because `SESSION_PEER_LOTS` is in `processing/session-attempts.repository.ts` and `processing_attempt_lot` is processing's in both maps.

### PR-F: review round 4 (2026-12-15, GPT-6.2 Sol, `11516ebdb`)

No blocking findings; the loop has converged. Sol traced all thirteen declared changes to callers that supply the old values, confirmed the carry-overs and fragments byte for byte, and checked the drain filter's SQL and bindings for host, VM, retired and absent profiles.

1. Low, left for a known issue after merge: the extraction allowance spends a removed legacy occurrence even when the same statement also stays as a standalone query in the owner's repository, so one removal can fund both. No current file or planned PR-G to PR-I task does this.
2. Low, fixed: the lot-work state-machine comment had moved to `model.ts` with the types; it is back in `lot-work.service.ts` beside the transitions it describes. The fix commit changes comment lines only (checked by filtering the diff for non-comment lines), and tsc and ESLint pass on it.

PR-F merged as `add977615` ([#873](https://github.com/MitchReyno/InvenTree-Importer/pull/873)) after CI passed on `c09a05e88`; a tier baseline at that commit ran the same 2251 cases as the base. Its open items are Low known issues against `tooling/data-layer/entries-shrink.cjs`, each marked with a TODO in the allowance: #874 (round 3 finding 1, the normalised fingerprint is not byte identity), #875 (round 3 finding 2, same-fingerprint producers grouped under the first name) and #876 (round 4 finding 1, a standalone copy left beside the extracted producer). PR-Z deletes the file (task 10.2), which closes all three.

### PR-G: placement decisions (2026-12-15)

- `processing/match` now has nine repositories (`match`, `searches`, `questions`, `outcomes`, `identity-work`, `attempt-modes`, `local-reads`, `stage-work`, `held`), 19 services and one channel adapter, `ui-events-channel.ts` (changed in round 2). `commands.ts` became `match.service.ts`; the other 17 files that touch the database became `*.service.ts`; `held.ts` became `held.repository.ts`, since it holds only fragment producers. `drift-memory`, `keys`, `outcome`, `questions`, `stored-question`, `sweep-schedule`, `schema` and `routes` hold no SQL and keep their names.
- Fragments keep their entries: `held.repository.ts`'s `matchHolds`, `attemptNotHeld`, `currentMatchItem` and `unseenSealed`, and `MATCH_ITEMS`, which moved from `modes.ts` to `attempt-modes.repository.ts` with its text unchanged.
- The sweep's commit subscription (`subscribeToCommits`, its LISTEN deadline and `LISTEN bench_ui_event`) is the channel adapter `ui-events-channel.ts`, with the channel name. The sweep calls it, and its subscription tests moved with it to `ui-events-channel.test.ts` (changed in round 2; round 1's commit had put the `LISTEN` alone in a repository).
- `session-runner.ts`'s `FOR SHARE NOWAIT` lock on Match rows goes through `match/reads.service.ts` (`lockMatchRowsForShare`), still first, before the lineage and job locks.
- Merges of functions whose text and parameters became identical: the search request read (five sites), `selectSearch` (read and validation), `updateMatchDecided` (answers and choice, once their state and waits became parameters), `selectBatchQuestion` (answers and work) and `selectMatch` (state and work). Match's answer and question inserts are named `insertMatchAnswer` and `insertMatchQuestion`, apart from processing's.
- Literal to parameter, each passed by its service with the old value: `updateMatchHeld` state and waits; `updateMatchDecided` state and waits (`'decided'` with `[]` from answers, with `['images']` from choice); `updateMatchReopened` and `updateMatchAsked` state and waits (`'question'`, `['research','images']`); `upsertMatchSearching` first generation (`FIRST_SEARCH_GENERATION = 1`), state and waits; `updateModesContinued` continued (`true`). `updateMatch`'s `updatedAt` and `updateSearchSettled`'s `settledAt` come from the service's `new Date()`, as before.
- Kept as storage shape: `updated_at=now()`, `question_id=NULL`, `search_generation+1` as the row's own counter, and `processing_match_binding($1)` in the upsert and binding update.
- The map lists match's 13 new joined statements with reasons: nine reads, one locking read (`FOR UPDATE OF j` on the stage job) and three writes, each of which reads Capture through `processing_match_binding` or Capture's selection (the binding update, the search upsert and the own-Part insert). Legacy entries fell from 288 to 215 and joined rose from 57 to 70. `selectPendingMatchItems` in `attempt-modes.repository.ts` stays legacy as agents' carry-over.

### PR-G: adversarial pass before round 1 (2026-12-15, by me)

- SQL text: `rawsql2` against `add977615` differs only by the declared literal-to-parameter statements (seven base texts, now six, since the two decided updates merged) and the request-read merge (five copies to one). Statement order per function (`order-g`) is unchanged in 692 functions. The 11 that differ are the tool's view of the move: the four fragment consumers now expand `held.repository.ts`'s producers, whose text is unchanged; the four producers and `MATCH_ITEMS` now sit in repositories; and `session-runner.ts`'s Match-row lock moved into `lockMatchRowsForShare`, which it still calls first.
- An earlier run showed four writes appended to processing's answer and question paths. They came from match's `insertAnswer` and `insertQuestion` sharing names with processing's, which the tool resolves by name; the imports were right. Renaming match's pair removed them.
- Parameterised statements: `state` and `waits` take the column's type in `SET` and `VALUES`, and `waits` is cast `::text[]`, so `[]` sends `{}` as `'{}'::text[]` did. Each caller passes the old literal (checked at every call site); tsc checks the state literal types.
- Nullable conditionals: `selectMatchLots` (`lotId === null`) and `selectAppliedMode` (`lotId === undefined`) keep the base expressions, so the filter is still dropped in exactly the same cases.
- Merges: each merged pair read the same table from the same module with the same text, so a merge cannot change which rows a call reaches. `updateMatchDecided`'s two sources listed `SET` columns in a different order, which changes nothing.
- Services hold no SQL beyond transaction control (`settle.service.ts`'s savepoints, `read.service.ts`'s `SET TRANSACTION`). Only the listed fragment consumers import a match repository from outside the module (ESLint clean).
- Searches still run outside locks. Validation still reads the standing under locks, reruns the remote reads between transactions and rechecks the pins under locks (`validation.service.ts`, `review/prepare-selection.service.ts`). Both keep their call order, and `order-g` shows no change in either.

### PR-G: gates before round 1 (2026-12-15)

- intake-server: tsc 0 errors, ESLint clean, fast suite 1258/1258, `test:policy` 65/65, ownership check 0 failures.
- PG files covering Match: match, match validation, identify, match drift, sweep, the match gate's identity work and header match work, 131/131. The full PG and process tiers run in CI.
- `entries-shrink.cjs` against `add977615`: passes.
- Prettier on every changed file: clean.
- Root: `lint:readability`, `lint:tests`, `lint:markdown`, `test:tooling`, `test:known-issues` and `lint:unused` all pass.

### PR-G: review round 1 (2026-12-15, GPT-6.2 Sol, `3c05385e4`)

No runtime behaviour change found. Three blocking findings, all under the layer rules, and two Low.

1. **Blocking: `applyAcknowledgedModes` ran the `MATCH_ITEMS` read in a service.** Fixed: the statement moved unchanged into `attempt-modes.repository.ts` (`selectAcknowledgedMatchItems`), called at the same point on the same client with the same decimal-string bounds. Its fingerprint is unchanged; the fragment's two consumers now both sit in the producer's file, and `MATCH_ITEMS` is no longer exported.
2. **Blocking: the Capture edit hook's `has_table_privilege` read sat in a service.** Not moved: it names no table, and PR-B's decision (notes, "What counts as a statement to move") leaves privilege and catalogue reads where they are, as in `operations`. The service rule in `intake-server/CODE_GUIDELINES.md` did not say so; it now names those reads as allowed in a service.
3. **Blocking: `updateRequestDeferred` embedded the doubling factor.** Fixed: the service passes `MATCH_RETRY_GROWTH = 2` as `$4::integer` beside the cap, so `power` resolves to the same overload as with the integer literal. The delay stays in the same atomic `UPDATE`, from the row's own attempt counter; the guideline's storage-shape list now names that case.
4. **Low: the validation lock wording.** Fixed in `tasks.md` section 7 and the adversarial pass: the standing and pin rechecks run under locks, the remote reads between transactions.
5. **Low: two colocated tests kept the old stems.** Renamed to `sweep.service.test.ts` and `work.service.test.ts`.

Class check: searched every `*.service.ts` in `intake-server/src` for `.query`, `.query<`, `sql\``, `.execute(`and Drizzle query helpers. The earlier search missed`.query<T>(`. The matches outside transaction control: the two above, and `operations`' `deployment-provision`, `effects-activation`and`archive\` services, which hold the role, catalogue and snapshot statements PR-B decided stay in services. No other match service runs SQL.

### PR-G: review round 2 (2026-12-15, GPT-6.2 Sol, `f9f6d1364`)

Round 1's fixes confirmed; no runtime behaviour change found. One blocking finding and one Low.

1. **Blocking: the sweep's `LISTEN` sat in a repository while the sweep service kept its connection lifecycle.** The guidelines give notification commands and their connection's subscribe and cleanup order to a channel adapter. Fixed: `subscribeToCommits`, its deadline helper, `MATCH_LISTEN_TIMEOUT_MS`, `UI_EVENT_CHANNEL` and the `LISTEN` (inline, as in base) moved unchanged into `ui-events-channel.ts`; `ui-events.repository.ts` is gone; `sweep.service.ts` calls the adapter at the same point; its subscription tests moved to `ui-events-channel.test.ts`.
2. **Low: task 7's scope line put `modes.ts`'s reads under `joined`.** Fixed: it names `attempt-modes.repository.ts`, the `MATCH_ITEMS` fragment with both consumers, and `selectPendingMatchItems` as agents' carry-over under `legacy`.

Impact check of the fixes: readers of `subscribeToCommits` and `MATCH_LISTEN_TIMEOUT_MS` are `sweep.service.ts` and the moved test only; `UI_EVENT_CHANNEL`'s readers are the adapter and four tests, all updated. Siblings: `grep -rln "LISTEN " intake-server/src` finds the three existing channel adapters, `session-worker-main.ts` (agents, PR-H) and this adapter, and no repository or service. Order: the adapter keeps checkout, handlers, `LISTEN`, deadline and release in the same order; the sweep schedules it exactly as before.

### PR-G: review round 3 (2026-12-15, GPT-6.2 Sol, `c6948c707`)

No blocking findings. Round 2's fix confirmed: the adapter keeps checkout, handlers, `LISTEN`, deadline and discard in order.

1. **Low: task 7 still named `held.ts` as a source of joined reads.** Fixed: the scope line names the repositories that hold joined statements and says `held.repository.ts` holds only fragment producers. Wording only, so no further round.
2. **Out of scope: the shrink check's PR-F limits**, already #874, #875 and #876, which PR-Z closes when it retires the check. PR-G uses no extraction allowance.

### PR-H: placement decisions (2026-12-15)

- `agents` now has 19 repositories and 45 services. Repositories by aggregate: `session/sessions`, `session/session-reads` (reads that join a session to its attempt, job, command or batch), `session/session-list` (`CLASSIFIED_SESSIONS` and its three reads), `session/resumes`, `session/slots`, `session/group-lanes`, `tools/inbox`, `tools/outbox`, `tools/history`, `tools/session-spans`, `tools/evidence-reads`, `instructions`, `pauses`, `settings`, `model-catalog/model-catalog`, `raw-output`, `failures`, `vm-drain` and `locks`.
- Every file that takes a pool or client became `*.service.ts` (43 renames, with 31 colocated tests following their source). `model-catalog/store.ts` became `model-catalog/model-catalog.service.ts`: it keeps `observeCatalogGeneration`'s transaction and `publishCatalogRead`'s lock, fence check and publish order, and only their statements moved. `routes.ts`, `tools/server.ts`, the two `*-main.ts` entry points and the two channel adapters keep their names.
- Other modules reach agents' tables through `agents/reads.service.ts` and `writes.service.ts`: processing's session inserts and state reads, its slot read and answer-delivery read, Match's two `match`-item reads and `header`'s resume-unavailable read. `createQueuedSession` passes `'queued'`, as task 8 left for this PR, so PR-F's `insertJobSession` and `insertLineageSession` are one `insertLineageSession`.
- Match's two `match`-item reads name only agents' inbox tables, so they moved, with the `MATCH_ITEMS` text written into each, from Match's `attempt-modes.repository.ts` to `tools/inbox.repository.ts`; Match calls them through `agents/reads.service.ts`.
- Advisory locks became named repository functions: the drain fence (shared and exclusive), the settings save, the actor's slots, the inbox reply, the brief view (task 8's leftover) and, in `locks.repository.ts`, the supervisor lock, its fence and the credential command. Lock names and seeds are computed by the services.
- Left in services under PR-B's exemption: catalogue and privilege reads (`pg_stat_activity`, `pg_locks`, `pg_settings`, `pg_roles`, `has_table_privilege`) and `set_config` session settings in `supervisor-fence.service.ts`, `raw-output-storage.service.ts` and `instructions.service.ts`.
- `session-execution.service.ts` no longer builds `workerRunsColumn`; it passes processing's `attemptsSealedFor` or `attemptsNotSealedFor`, as `queuedAhead` does (task 8's leftover). The SQL is the same `IN` or `NOT IN` over `processing_attempt.profile_id`. `workerRunsColumn` is removed.
- Fragment producers that moved with their text unchanged: `deliverableInboxItem`, `notParked`, `claimOrder`, `stageLineageSql`, `retiredGroupSql`, `sessionSpans`, `ownItemInSession`, `retainedSince`, `inScope`, `settingsScope` and `CLASSIFIED_SESSIONS`. The lane reads take a `LaneFilter` in place of `laneConditions`' SQL; the service reads the lineage's cursor first, as before, and passes it in.
- The pause write was one expression choosing an insert or a delete. It is now `insertBatchPauses` and `deleteBatchPauses`, and the service chooses.
- `updateCatalogGeneration` binds what the service decides (changed in rounds 1 and 2): the stale flag, the refresh time through `coalesce(refresh_requested_at, $8)`, and the two counter steps as 0 or 1. The base wrote `stale_sign_in OR $7` and `CASE WHEN $n` for the same values.
- Literal to parameter, each passed by its service with the old value: `updateStartupTimeouts` (`0`, two sites merged with the one that already took a variable), `updateSessionSettled` progress, `finishedAt` (`new Date()`) and startup timeouts, `updateSlotClaimed` `claimedAt` (`new Date()`), `updateSlotTurn` turn child (`'none'`), `updateCatalogNotListed` failure (`'not_listed'`, `$11`), `updateCatalogRead` stale sign-in (`false`, `$14`), `insertLineageSession` state, `selectPendingLineages` limit (`PENDING_LINEAGE_SCAN = 20`), and `selectRetainedVmWork`'s profile. `updateSessionState` takes `stampQueued` and `countTurn` from the service, which still decides both.
- Merges of statements with the same text: the lineage batch share lock (two sites, whose text differed by one space before `WHERE`; the merged function keeps `lockInboxBatch`'s, so `nextGroupDelivery`'s lock runs with that one-space difference), `selectAttemptSlot` (two), `selectLastSeq` (two), `selectAckedSeqs` (activity and history), `selectDrainFence` (the transaction's and the pool's read, merged in round 1) and the two session-state reads from processing.
- Kept as storage shape: `queuedSince=now()` and `turn_count+1` in `updateSessionState`, `NULL` clears in the slot and capability updates, the catalogue's `refresh_seq` and `generation_seq` counter steps, `completed_at=now()`, and the literal lock seed `7319` in the slots lock's text.
- The map lists agents' 51 new joined statements with reasons. Legacy entries fell from 215 to 34 and joined rose from 70 to 121. One agents entry stays legacy: the command-scope condition inside `selectPendingLineages`, a carry-over on `db`'s `command` for PR-I. `header/active-sessions.ts`'s joined read stays legacy until `header` moves.
- The shrink check is unchanged (round 1 withdrew a rule this PR first added). A shared SQL helper inside a repository counts as a new fragment producer, or raises an existing one's consumer count, so three small pieces of SQL are repeated rather than shared: the lane conditions with the not-withdrawn predicate in `session/group-lanes.repository.ts`, and the `match`-item filter in `tools/inbox.repository.ts`. Each carries `TODO(task 10.2)`, and task 10.2 shares them once PR-Z retires the check.
- `HistoryJob` and `INBOX_ORDER_ATTEMPT` moved to the plain `agents/model.ts`, since repositories may not import services. `model.ts` holds only types and plain constants.
- Line-range citations of the renamed files in `docs/agent-sessions.md` and one frontend test now name the file or the function; several ranges were already stale.

### PR-H: adversarial pass before round 1 (2026-12-15, by me)

- Raw SQL text: `rawsql2` against `bc5105385` differs only by the two declared catalogue parameters and the merged lineage lock, whose two sites differed in whitespace.
- Statement order (`order-h`): 670 functions unchanged, 35 differ. Each is the move itself: calls that now go through `agents/reads.service.ts` or `writes.service.ts`, fragments that now sit in repositories, and the pause write split in two. Every call was replaced in place, so its position in its transaction is the same; `createAttempt`, `createSessionAttempt` and `createLotGroupAttempt` still insert the session after the attempt and before the outbox row.
- The catalogue's lock-then-fence-then-publish order: `publishCatalogRead` still takes `lockCatalogSeqs`, then checks the sign-in fence, then runs one of the two updates, in one transaction it opens. `observeCatalogGeneration` still inserts, locks and updates in its own transaction.
- Supervisor fence and held capacity: `tryLockSupervisorFenceShared` runs at the same point of each fenced write and the holder read follows it; `lockSupervisorFence` stays between the `set_config` calls and `COMMIT`. `held-capacity.service.ts`'s reads and its release keep their order.
- Parameterised statements: `failure=$11` and `stale_sign_in=$14` take their column types; the new parameters are appended, so no existing placeholder was renumbered. `queuedAhead`'s timestamp is built in the repository from the same `Date` or `now()`.
- `laneConditions`: a lot lane's cursor is read by the service before the statement, as before; the controls lane still reads its own cursor inside the statement. `ackedSeq` falls back to `0n` only for the controls lane, which never uses it.
- Raw output: its statements moved unchanged and still run through the guarded `Statements` wrapper; the sweep's `set_config` and transaction stay in the service.
- Services hold no table SQL: a search of every non-repository file under `agents` for `.query`, `.query<`, `sql\``, `queryDatabase`and`executeDatabaseQuery`leaves only the exempt catalogue reads,`set_config\` and transaction control, plus the channel adapters' notification commands.
- Task 8.6: `shared-vm/claude-credential.ts`, `provider-status-channel.ts` and `credential-command-channel.ts` are unchanged from the base.

### PR-H: gates before round 1 (2026-12-15)

- intake-server: tsc 0 errors, ESLint clean, fast suite 1258/1258, `test:policy` 65/65, ownership check 0 failures.
- 26 PG files covering the moved statements (sessions, slots, tools, failures, continuation, held capacity, raw-output reads, settings receipts, supervisor fence, drain, history, activity, asks, photo views, credential commands, session rows, agent settings, answered questions, session questions and Match): 349 cases, all passing but one that hit its 60-second timeout while the 26 files ran together. `session-continuation-groups.integration.test.ts` alone: 17/17. The full PG and process tiers run in CI.
- `entries-shrink.cjs` against `bc5105385`: passes. `pnpm test:tooling`: 825/825, including the five new shrink cases.
- Prettier on every changed file: clean.
- Root: `lint:readability`, `lint:tests`, `lint:markdown`, `test:known-issues` and `lint:unused` pass.

### PR-H: review round 1 (2026-12-15, GPT-6.2 Sol, `29c4ce828`)

No runtime SQL, binding, connection or order regression found in the moves checked. Four blocking findings, one CI failure and two Low.

1. **Blocking: the new shrink rule could hide a fragment that reads another owner's table.** A producer in an agents repository that reads `capture_batch`, used only by agents' repositories, passed both checks.
2. **Blocking: the same rule let a migration fund a new foreign consumer**, because a same-module edge counted in the base and not in the head.
   - Both withdrawn with the rule. `entries-shrink.cjs`, its tests and the design text are back to `main`'s. Closing the two holes needs each producer's tables in the map, which is out of proportion to a check PR-Z retires. The three helpers the rule was for are repeated instead (see placement decisions) and task 10.2 shares them.
3. **Blocking: `stale_sign_in=stale_sign_in OR $7` decided a written value in the repository.** Fixed: `lockCatalogGenerations` also selects `stale_sign_in`, `observeGenerationOn` computes the flag under that row lock and the update binds it. Two declared text changes; the lock and the statement order are the same.
4. **Blocking: two inherited expressions fell outside the written-values list**: the receipt prune setting its watermark from the rows it deletes, and the catalogue failure copying `reading_in` to `attempt_in` as it clears it. Both statements are unchanged; the guideline's storage-shape list now names each case, since splitting either would add a read and a window. The sibling search below added a third inherited shape, `coalesce(<column>, <parameter>)`.
5. **CI failure: the clock list check rejected three renamed files** (`session-execution`, `slots`, `outbox`), whose SQL extraction took them below git's rename threshold. Fixed by landing those three renames first, with no other change, in [#897](https://github.com/MitchReyno/InvenTree-Importer/pull/897); this PR then merges `main`.
6. **Low: the wake-scan joined reason overstated its ordering.** Reworded: oldest first, with profile filtering and claim order only during a drain.
7. **Low: the notes listed two merges that had not happened.** `selectDrainFence` and `selectAckedSeqs` each still had a second copy; both are merged now (same text; the drain read takes a pool or client, and the cursor read binds a copy of the array as one site already did).
8. **Out of scope:** the wake scan's ordering across profiles is the existing #753.

Impact check of the fixes:

- Readers of `lockCatalogGenerations`: `observeGenerationOn` only. The row is inserted, locked `FOR UPDATE` and updated in one transaction, so reading the flag under the lock and writing `flag OR changed` gives the value `stale_sign_in OR $7` gave.
- Siblings: listed every raw `SET` and `DO UPDATE SET` clause in agents' repositories. Besides the two the review named, the catalogue's `refresh_requested_at=coalesce(refresh_requested_at, $n)` sets a column only while it is empty, which the list did not name either; the guideline now does. The rest are parameters, `NULL` clears, `now()`, own-counter steps, a `CASE` between parameters, `coalesce(<parameter>, <column>)` and `excluded.<column>` of an upsert.
- The repeated SQL: `selectLanePendingCount` and `selectLaneItems` build the same conditions in the same order as `laneConditions` did, and the not-withdrawn predicate has `deliverableInboxItem`'s text. `deliverableInboxItem` keeps four consumers, as in the base.
- Merged copies: `selectDrainFence`'s two callers pass a pool and a client to the same text; `selectAckedSeqs`' callers are activity and history.
- Gates on the fixes: tsc and ESLint clean, ownership check 0 failures, `entries-shrink` against `main`, `pnpm test:tooling`, `test:policy`, fast suite 1269/1269, root lints, and ten PG files including the model catalogue's functional test and the drain, tools and history tests: 200/200.

### PR-H: review round 2 (2026-12-15, GPT-6.2 Sol, `0aefd5941`)

Round 1's fixes confirmed; no runtime regression found. One blocking finding and two Low.

1. **Blocking: the catalogue repository still computed its counter steps**, with `CASE` on flags the service passed. This is the second finding of one class (round 1's `stale_sign_in OR $7`): a written value decided in `updateCatalogGeneration`. Fixed for the whole statement, not one expression. The service now binds everything it decides: the stale flag, the refresh time (`now` when the generation changed, else null, written with `coalesce(refresh_requested_at, $8)`) and the two steps as 0 or 1 (`refresh_seq + $9`, `generation_seq + $10`). The statement keeps its row lock, its place and one `UPDATE`.
2. **Low: the notes called the lineage lock merge identical.** Its two copies differed by one space; the placement decision says so now.
3. **Low: four joined reasons misdescribed their queries** (the sign-in failure read, the paused batch IDs, the stranded scan and its lock). Reworded against the statements.

Impact check of the fix:

- Equivalence: with `changed` false the old `CASE` left `refresh_requested_at` and `refresh_seq` as they were; `coalesce(col, NULL)` and `+ 0` do the same. With `changed` true both forms give `coalesce(col, now)` and `+ 1`. `generation_seq` steps by `moved` as before. The parameters are cast (`::timestamptz`, `::bigint`) so a null or a number binds with the column's type.
- Readers: `observeGenerationOn` is the only caller. The class rule: every `SET` in `model-catalog.repository.ts` now takes its value from a parameter, an own-counter step, `NULL`, or a shape the guideline names (listed in round 1's sibling search); no `CASE` on a parameter remains in the module's repositories.
- Gates on the fix: tsc and ESLint clean, ownership and shrink checks pass, fast suite 1269/1269, `test:policy`, and the model catalogue's functional test with the agent settings integration test: 56/56.

### PR-H: review round 3 (2026-12-15, GPT-6.2 Sol, `bd1e62454`)

Round 2's fix confirmed; no runtime regression found. One blocking finding and two Low.

1. **Blocking: `CLEAR_ANSWERED_REQUEST` clears `refresh_requested_at` by a `CASE` on the row's `refresh_seq`**, outside the written-values list. The statement is unchanged from the base and must stay one `UPDATE`, so a refresh requested during the read survives; the guideline now names the shape.
2. **Low: the group-withdrawal reason said the withdrawal and cursor commit together.** It only reads the cursor. Reworded.
3. **Low: the retained-work reason left out sessions waiting for capacity.** Reworded.

**This was the third round to find a written value outside the list**, each in the catalogue repository and each missed by the search before it: round 1's by not looking, round 2's by listing only what the review named, and round 3's because the search skipped lines that splice a constant. The rule the three share: every value a repository writes is a parameter or a shape the guideline names. So this round the check was made exhaustive instead of patching one more case. Every raw `INSERT`, `UPDATE` and `DELETE` in agents' repositories was printed with its constants expanded, and every Drizzle `.set`, `.values` and `onConflictDoUpdate` listed, and each written value classified:

| Written value                                                                                                                              | Where                                                                     | Class                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| A bound parameter, or a row object the service built                                                                                       | Most writes                                                               | Parameter                                                                 |
| `NULL`                                                                                                                                     | Slot release, capability revoke, catalogue clears                         | Listed                                                                    |
| `now()`                                                                                                                                    | `queuedSince`, `completed_at`                                             | Listed                                                                    |
| `<counter> + 1`, `<counter> + $n`                                                                                                          | `turn_count`, `refresh_seq`, `generation_seq`                             | Listed (own-counter step; the step is bound where the service decides it) |
| `coalesce($n, <column>)`                                                                                                                   | `latest_generation`                                                       | Listed                                                                    |
| `coalesce(<column>, $n)`                                                                                                                   | `refresh_requested_at`                                                    | Named in round 1                                                          |
| `attempt_in=reading_in` with `reading_in=NULL`                                                                                             | Catalogue failure                                                         | Named in round 1                                                          |
| `GREATEST(<column>, (SELECT max(revision) FROM pruned))`                                                                                   | Receipt prune                                                             | Named in round 1                                                          |
| `CASE WHEN refresh_seq=$6 THEN NULL ELSE <column> END`                                                                                     | `CLEAR_ANSWERED_REQUEST`, three updates                                   | Named now                                                                 |
| `excluded.<column>`                                                                                                                        | Group lane cursor and resume upserts                                      | Named now                                                                 |
| Rows of an `INSERT … SELECT`                                                                                                               | Instruction withdrawals, item releases, raw output                        | Named now                                                                 |
| What `request_model_catalog_refresh` writes (a seeded `refresh_seq`, a `CASE` step on `invalidation_seq`, `stale_sign_in OR p_invalidate`) | The stored function `selectCatalogRefreshRequest` calls, migration `0043` | Outside the rule (round 4): a stored function's body is its migration's   |

Nothing else is written. The last three rows were inherited from the base unchanged; splitting any of them would add a read and a window.

### PR-H: review round 4 (2026-12-15, GPT-6.2 Sol, `8c53f3b0c`)

No runtime regression found. One blocking finding and two Low.

1. **Blocking: the inventory missed what the stored function `request_model_catalog_refresh` writes.** `selectCatalogRefreshRequest` calls it, and its body (migration `0043`) seeds `refresh_seq`, steps `invalidation_seq` with a `CASE` and writes `stale_sign_in OR p_invalidate`. The migration is applied and stays byte for byte, and the function is the API role's one permitted write path to the table. Decision: the written-values rule covers the statements a repository writes out; a stored function's body is its migration's. The guideline says so, and the inventory table has the row.
2. **Low: the switched-child fence reason** said the fence is set when there is work to drain. Admission first requires the drain to be complete. Reworded.
3. **Low: the notes counted three zero-valued timeout sites merged.** Two were; the third zero is part of `updateSessionSettled`. Corrected.

This is the fourth round on the written-values class, and the first three and this one all concern SQL the change inherited unchanged. From round 5 the bar treats such a finding as pre-existing: it is reported and recorded, not fixed in the loop, as the review-loop rule already says for defects the change did not introduce. A written value this PR itself changed or added still blocks.

Impact check of round 4's changes:

- The stored-function scope: searched agents' repositories for calls to stored functions (`grep -rn "SELECT [a-z_]*(\$" --include='*.repository.ts'`): `request_model_catalog_refresh` is the only one. Migration `0043` is untouched, so the function, the API role's grant on it and its notification are as they were.
- The fence reason: checked against `admitSwitchedChild` in `vm-drain.service.ts`, which takes the exclusive key, requires the drain complete, then runs the insert.
- The timeout count: `updateStartupTimeouts` has three call sites in `session-runner.service.ts`, two passing `0` and one a variable; the third zero is `updateSessionSettled`'s argument.

### PR-H: review round 5 (2026-12-15, GPT-6.2 Sol, `b003a9783`)

No blocking findings. No undeclared change to bindings, connections, transaction boundaries or lock order.

1. **Low: the retained-work reason left out the target-wide scope** an effects switch adds. Reworded.
2. **Low: the cancellation-sweep reason hid its lot-group case.** It now lists the three cases the query selects.
3. **Low: round 4's impact check was missing.** Added above.
4. **Out of scope: concurrent raw-output inserts can pass the row cap.** Inherited from the base and already #685. Its `TODO(#685)` moved from the service's call to the statement in `raw-output.repository.ts`, where the defect now sits.

These are wording and one moved comment, so no further round.

### PR-I: placement decisions (2026-12-15)

- **The legacy list is empty and gone.** The 34 entries left after PR-H moved: 19 statements on `db`'s tables in capture, execution, operations, review, agents and `db/authority.ts`, five in `research`, four in `workers`, and six in `header`, `live` and `records`.
- **`db`'s repositories** are `command`, `outbox`, `stream` (streams and events), `idempotency` and `targets`. `db/authority.ts` keeps its API and calls them: its advisory lock is `lockIdempotencyScope`, the stream head step is `updateStreamHead` (own-counter step) and the event insert is `insertEvent`, in the same order as before. Any module's service may import `db`'s repositories, as the design allows, so `db` has no pass-through services.
- **Carry-overs that became `db` functions:**
  - `selectStreamHead` (capture) and `selectStreamHeadText` (review, which casts the head to text) stay two statements.
  - `selectTargetContext` serves capture and `header` (identical statements).
  - `lockTarget` merges execution's plan and run locks (identical after their arguments became `targetId`). `lockTargetRevision` and `lockTargetContext` keep their own selections.
  - `selectTargetOnContext` serves operations' readiness and the live projection (identical text). `selectCurrentContext` and `updateTargetProfile` come from operations; `operations/targets.repository.ts` is gone.
  - `insertCommand` merges processing's two identical command inserts with execution's apply command and review's recovery command, whose services now build the row. `insertOutbox` takes their outbox rows.
  - The delivery worker's four statements are `selectCommandById`, `selectDeliveryConflict`, `updateDeliveryConflict` and `updateDeliveryAcked`.
- **The three limits earlier PRs left for this one:**
  - Execution's apply command: `authority.service.ts` passes `APPLY_KIND`, `APPLY_QUEUE` and `applyWorkflowId(runId)`, and its check of a retained command uses the same three.
  - Review's recovery command: `review/recovery-command.ts` holds `RECOVERY_KIND`, `RECOVERY_QUEUE` and `recoveryWorkflowId`, used by `run-commands.service.ts` to write and `runner.service.ts` to check.
  - The designation profile: `designate.service.ts` passes `DESIGNATED_PROFILE` to `updateTargetProfile` (`profile = $2`). This is the PR's one raw SQL text change.
- **The command-scope condition** inside agents' `selectPendingLineages` is `db`'s `commandInScope`, a fragment producer extracted unchanged, which the shrink check counts as a move.
- **`research`** has `receipts.repository.ts`: the scoped reads, the budget read, the insert and the budget lock. `receipts.service.ts` keeps the transaction and the checks.
- **Joined reads in modules without tables** sit in their own repositories with reasons: `header/active-sessions.repository.ts` (its `51` became the service's `ACTIVE_SESSION_SCAN`), `live/projection.repository.ts` and `records/fills.repository.ts`.
- **The live projection's guard.** Every statement of a projection pass goes through a wrapper that refuses to start one after the pass is aborted. The wrapper is the repositories' connection (`db/statements.ts`, a type for anything with `query`), so `selectEventWindow`, `selectTargetOnContext` and `selectBatchHeads` still run behind it. `SET TRANSACTION` stays in the service.
- **Services.** 13 files became `*.service.ts`, with three colocated tests: `attention/reader`, `header/{active-sessions,binding,imports,processing,work}`, `inbox/projection`, `live/{projection,projection-gate}`, `records/{fills,reader}`, `research/receipts` and `workers/delivery`. Each holds its transaction control (`SET TRANSACTION` snapshots, savepoints, the gate's `BEGIN`/`COMMIT`/`ROLLBACK`).
- **Left as they are:** `dev/*` and the `grants.ts` files run only role, grant and catalogue commands, which the design exempts, and keep their names as `review/grants.ts` did in PR-C. `dev/local-writer.ts`'s session advisory lock moved to `dev/locks.repository.ts`. `main.ts` and the routes only pass pools on.
- **The map format.** `legacy` and `migratedModules` are removed from the map, its type and the analyser, which now refuses a map that carries either (`retired-key`). The legacy conditions went with them, which removes the code path of #821. `generateLegacy` became `unlistedEntries`, which `report` and the tests use. ESLint's rules now cover every module instead of the listed ones.
- **The written-values check** is in the policy test (`written-value`). For every `*.repository.ts` it reads each Drizzle `values`, `set` and `onConflictDoUpdate` and each raw `SET` and `VALUES` list, and fails a value that is not a parameter or one of the storage shapes the guideline names. It passes on the tree with no code change. Its limits, stated in the architecture: it does not look inside a spliced constant, a row object a service builds or a stored function's body, and it knows a counter by its column name (`version`, `revision`, `count`, `attempts`, `seq`, `sequence`, `generation`, `head`).
- **Policy cases retired** with the legacy rules: "a legacy entry admits its statement exactly", "migratedModules holds a module to its legacy conditions", "a legacy entry stops at its exact statement", "each legacy entry first fails at the owner PR the plan assigns it to", "a carry-over read, write or lock in a repository waits for its table owner's PR" and "a fragment producer's legacy entries wait for the producer's module". Three were converted to cases without a legacy list: the renamed-variables fingerprint, the foreign constant import and the positive count (now on a joined entry).

### PR-I: adversarial pass before round 1 (2026-12-15, by me)

- Raw SQL text: `rawsql2` against `main` differs in one statement, the designation update (`profile = $2`), and by two merges of identical text (the target-on-context read and the target lock).
- Statement order (`order-i`): 684 functions unchanged, 8 differ, each from where a function now lives: the command-scope condition and the stream-head and target reads are `db` functions the tool now expands or no longer double-counts by name, and the cutover functions reach the same `target` lock through the same service, whose import alone changed.
- `db/authority.ts`: `idempotent` still takes the scope lock, then reads, then runs the work and retains the record; `appendEvent` still steps the stream head and then inserts the event with the sequence the step returned. The advisory lock binds the same canonical identity.
- The command rows: execution's and review's services build the rows the repositories used to. Each field matches the base (`kind`, `queueName`, `workflowId`, `handlerVersion`, the payload and its digest), and the check of a retained command uses the same helpers as the write.
- The live guard: all three statements of a pass run through `db: Statements = { query }`, so an aborted pass still starts no further statement; `SET TRANSACTION` is still the pass's first statement.
- The delivery worker: read the command, read the conflict, enqueue, then one of the two updates, on the pool as before. `deliveryAttempts + 1` and `ackedAt = now()` are named storage shapes.
- Research receipts: the budget lock, prior read, budget read and insert keep their order inside the one transaction.
- Format change: a map with `legacy` or `migratedModules` fails (`retired-key`; seen failing first, then passing). With the keys gone a statement outside its owner's repository has no allowance left: the fixture case fails with `unlisted-statement`.
- The written-values check: mutation-checked eight ways (the counter rule for raw and Drizzle steps, copy-and-clear, the optional-parameter fallback, the repository-only scope, the retired-key rule, the `CASE` between parameters and `new` values); each mutation fails a case. It passes on the tree without a code change, and the seven statements a first prototype flagged are each a shape the guideline names.
- ESLint for every module: the real tree is clean, and the fixture now refuses a second module's repository import that the listed-modules rule had let through.
- Docs: searched Markdown outside archives and other changes' plans for the 13 renamed files and `operations/targets.repository.ts`; the architecture and research docs are updated.

### PR-I: gates before round 1 (2026-12-15)

- intake-server: tsc 0 errors, ESLint clean, fast suite 1266/1266 (three fewer than before: six legacy policy cases retired, two added, one renamed), `test:policy` passes, ownership check 0 failures.
- 18 PG files covering the moved statements (header, live, records, research, the delivery worker, designation, operations recovery and foundation, the database, execution, Match and agents): 159/159. The full PG and process tiers run in CI.
- `entries-shrink.cjs` and the clock-list check against `main`: pass. `pnpm test:tooling`: 47 of 47 files.
- Root: `lint:readability`, `lint:tests`, `lint:markdown`, `lint:unused` and `test:known-issues` pass.

### PR-I: review round 1 (2026-12-15, GPT-6.2 Sol, `1e4260407`)

No blocking behaviour or layer regression in the code moves. Five blocking findings, all in the new written-values check, and three Low.

1. **Blocking: raw `VALUES` checking read only the first row and missed an insert ending in `;`.**
2. **Blocking: Drizzle array and `.map()` inserts, a signed literal and a row built in the repository hid forbidden values.**
3. **Blocking: a cast pattern swallowed a following `OR`, and a Drizzle `sql` template hid an interpolated literal.**
4. **Blocking: the arithmetic exceptions were too loose**: a step on a column other than the one written, a delay with no counter, a watermark with no delete.
5. **Blocking: allowed writes were refused**: a tuple assignment, and `excluded.<column>` or a `CASE` inside a Drizzle `sql` template.
   - All five are one class: the check matched text with regular expressions. It now tokenises the SQL (a cast folds into the value before it) and tests each written value's tokens against the named shapes, and the raw and Drizzle paths share those shape tests. It reads every `VALUES` row, pairs a tuple assignment column by column, ends a `SET` list at `;` too, and walks arrays, mapper callbacks and rows built in the repository. A step, a `coalesce` and a `CASE` result must name the column being written; the watermark needs a `DELETE` in its statement; the delay needs a counter stepped by one. In a Drizzle template a schema table's property is a column and any other interpolation is a bound value, which must not be a literal.
   - One reviewer example is allowed on purpose: `revision = revision + $2`. PR-H's round 2 had the service bind a counter's step, so the guideline's list now says a counter may be stepped by an amount the service binds.
   - Cases for each reported form were added first and seen failing. Twelve mutations of the rewritten rules each fail a case, after three more cases were added for rules the first run could not isolate (the watermark's delete, the delay's counter and a tuple of unequal length).
6. **Low: task 9.5's ESLint rule for foreign table imports was missing.** Added: a file may import another module's `schema.ts` values only for the constants a `joined` or `fragments` entry names for it. The real tree is clean; the fixture has an allowed and a refused import, and two imports the old rules let through are now refused.
7. **Low: the runner checked the dispatch queue against its own literal.** `DISPATCH_QUEUE` in `review/recovery-command.ts` is now used by the recovery write, the runner's check and the runner's queue registration.
8. **Low: 16 changed files failed the formatting check.** My format pass had listed files with `git add -n` after they were already staged, so it formatted nothing. Formatted from the commit's file list; the moved SQL text is unchanged (the raw comparison still shows the one declared difference).

Impact check of the fixes:

- Readers of the rewritten check: `analyse` only; the real tree still has no `written-value` failure, so no repository changed for it.
- Siblings: the other map-driven ESLint allowance (fragment consumers) is built the same way and unchanged; the new rule covers `db/schema.ts` too, whose constants the joined entries already name.
- `DISPATCH_QUEUE`: searched `intake-server/src` for `'bench-apply'`: `review` has only the constant's definition left. Execution's `APPLY_QUEUE` is a separate constant with the same value, for the apply command its own service writes and checks.

### PR-I: review round 2 (2026-12-15, GPT-6.2 Sol, `dd5ce6abc`)

The code moves were confirmed again: SQL, bindings and order preserved, including both command rows, the authority lock and stream step, the live guard, delivery and research. Seven findings in the written-values check, and one Low.

1. An `INSERT` wrapped across lines, or with two spaces before `INTO`, skipped the check. Fixed.
2. A value computed inside an `sql` interpolation (`${new Date()}`, `${p.revision + 1}`), or a literal interpolated into a tagged statement, passed. Fixed: an interpolation the repository computed is a distinct token that no shape accepts.
3. A literal behind a local, a shorthand property, a member of a local row or a local upsert options object passed. Fixed.
4. A counter stepped from another row's alias passed. Not fixed: #908.
5. Some exception shapes were loose (a function used as arithmetic, a delay with no cap, a `CASE` that does not read the row, a watermark not tied to its delete). Not fixed: #908.
6. Drizzle's copy-and-clear was refused. Fixed.
7. Quoted identifiers, `CAST(x AS type)` and grouping parentheses were refused. Fixed.
8. Low: a scheduler fixture cited `src/workers/delivery.ts`. Fixed; the rename pass had not matched paths with a `src/` prefix, and this was the only one.

**The loop was not converging, and the cause was the bar I gave the reviewer.** Rounds 1 and 2 found twelve gaps of one class: a form of write the new check misreads. The briefs told the reviewer to block on any forbidden shape the check passes. The agreed bar for tooling is narrower: a finding blocks only if a file in the repository today, or a planned task, hits it, and a hypothetical form is a Low known issue. No repository in the tree uses any of the twelve forms, so under the agreed bar neither round had a blocking finding.

Decision: keep the fixes already made, since each was cheap and has a case, stop patching forms one at a time, and record the rest in #908 with a `TODO` at the check. #908 also lists one form I found myself: a literal in a raw statement's bound-value array. A scan of the 114 raw write statements that bind an array found none that passes a repository-decided value. The rule the cases share is that the check recognises forbidden forms instead of failing closed; #908's direction is the design that removes the class (strict shapes in code, every other written expression listed in the map by exact text, and values traced to a function parameter). Round 3's brief states the tooling bar.

Impact check of the fixes:

- Readers: `analyse` only. The real tree still has no `written-value` failure after each fix, so no repository changed.
- Siblings: the raw and Drizzle paths share `sqlTokens` and `storageShape`, so the tokeniser fixes (quoted identifiers, `CAST`, parentheses, the computed-value token) apply to both. The entry filter was the only place matching `insert into` as text.
- Order and state: none; the check holds no state between files.
- Gates on the fixes: tsc and ESLint clean, ownership, shrink and clock checks pass, tooling 47 of 47 files, policy, root lints, and the fast suite 1266/1266 on its second run. Its first run had one failure in `agents/raw-output.test.ts`, a file this change does not touch, which then passed 5 of 5 alone: the existing flake #777, where this occurrence is recorded.

### PR-I: review round 3 (2026-12-15, GPT-6.2 Sol, `6dd75eac7`)

No blocking behaviour or layer regression in the code moves, and no blocking tooling finding under the agreed bar.

1. **Blocking (docs): the guideline said every write outside the allowed shapes fails the check.** It does not: #908 lists forms it passes. The sentence now says the check is best effort, links the limits in the architecture, and says review still reads what a repository writes.
2. **Low: a parameter that shadows a file-level constant of the same name is traced to the constant and wrongly refused.** No file hits it; added to #908.

The fix is one sentence of documentation, so no further round.

### PR-Z: retire the shrink check and archive (2026-12-15)

- `tooling/data-layer/entries-shrink.cjs`, its tests and its lint step are removed. That closes #874, #875 and #876, whose `TODO`s went with the file.
- With it gone, the SQL PR-H had to repeat is shared again: `laneConditions` in `agents/session/group-lanes.repository.ts`, which uses `deliverableInboxItem`, and `MATCH_ITEMS` in `agents/tools/inbox.repository.ts`. The map lists the two as fragment producers, each used by two statements of its own file. The assembled statements are the text they were: the raw comparison against `main` shows each repeated literal once where it was twice, and nothing else.
- The guideline no longer says CI refuses growth in the map's lists. A new `exempt`, `joined` or `fragments` entry is a design change that review decides; the ownership check still fails until the map lists it.
- `pnpm openspec:overlap --change bi-052-intake-services-and-repositories`: no conflicts. The change declares `skip_specs: true`, so nothing is synced.

## Final open items

Known issues the change leaves open, each with a `TODO` at its site:

- \#816: a bare import passes ESLint's fragment allowance.
- \#817: a whole-module import of a file that re-exports `transaction` is not resolved.
- \#818: DDL on a non-public schema is read as a table named for the schema.
- \#823: a same-module copy of a fragment producer passes as the original.
- \#826: an import through a file that re-exports a repository function passes.
- \#908: the written-values check misses some forms of a repository-decided value.
- \#918: the ownership check lists no fragment edge for a producer called inside a helper's standalone condition, as `laneConditions` calls `deliverableInboxItem`. Found in PR-Z's review.

Closed by the change: #821 (PR-I), and #874, #875 and #876 (PR-Z).

Flaky tests seen in the change's local runs and filed, in files it does not change: #777 (a raw-output case, seen in PR-I) and #917 (`turn-keeper-install.test.cjs`'s install-lock case, seen in PR-Z).

Pre-existing issues the moves touched and left as they were: #685 (the raw-output row cap race, whose statement now sits in `agents/raw-output.repository.ts`) and #753 (the wake scan's order across profiles).

PR-B's pending decision, to build its three placement checks into the policy test, ended this way:

- services run no application SQL: checked, since a statement outside a repository has no allowance left;
- repositories bind only their parameters: checked as far as the written-values check reads, with the gaps in #908;
- a file that passes a connection to a service is a service: not checked. The owner PRs applied it by hand and review keeps it.

The design's follow-ups, with the item that owns each:

- module public surfaces: BI-053 (`bi-053-module-public-surfaces`);
- grouping the large module folders into subfolders: BI-063 (`bi-063-group-source-folders`), which starts on the intake modules once this change is archived;
- a schema-drift test comparing each `schema.ts` with the migrated database: no item registered;
- merging near-duplicate queries: no item registered;
- narrowing database grants by owner on top of BI-033's matrix: no item registered.

### PR-Z: review round 1 (2026-12-15, GPT-6.2 Sol, `dcc0953f2`)

The reviewer captured the statements at the PostgreSQL client and compared 74 executions with `main`: SQL text, values and binding order matched in all. Six findings, none in code.

1. `bi-055-inject-the-clock`'s active plan still told its PRs to run the removed script. Its verification line and two design sentences are corrected here, since this PR removes the script.
2. The archive move broke nine relative links in this change's `tasks.md`, `proposal.md` and `design.md`. Fixed.
3. BI-052's index entry described the old layout as current and claimed every statement moved unchanged. Reworded in the past tense, with the declared exceptions.
4. BI-055's index status lags #903. Out of scope: that entry belongs to `bi-055-inject-the-clock`, and `main` already has it.
5. The guideline said a new fragment consumer fails the check until listed, but a producer called inside a helper's standalone condition gets no edge. The sentence is qualified, and the gap is #918.
6. The final open items left out #917. Added, with #777.
