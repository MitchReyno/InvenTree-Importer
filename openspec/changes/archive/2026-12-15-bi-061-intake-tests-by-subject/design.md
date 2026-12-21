# Design assessment

## Context and grounding

The [proposal](proposal.md) sets the outcome: an intake test sits next to the code it tests, `tests/` holds only listed exceptions, and a test that assembles the HTTP app is an integration test.

What exists, on `main` at `7472713c8`:

- **363 test files**, 161 under `src/` and 202 under `tests/<area>/`, selected by suffix through six scripts in `intake-server/package.json`.
- **The static check** (`tooling/test-placement/check.cjs`) reads the kind from the suffix (`intake-kind.cjs`) and reports `legacy-location`, `missing-source`, `uncollected-test`, `wrong-tier-script` and the support-reach findings (`local-reaches-db`, `unit-imports-effectful-support`). It has no rule about why a file is under `tests/`.
- **The ESLint ban** (`tooling/test-placement/eslint.mjs`) refuses run-time imports of `node:child_process` and `@dbos-inc/dbos-sdk` in intake unit and policy files.
- **The runtime guard** limits each kind's effects. Integration allows everything unit allows, plus PostgreSQL.
- **The inventory reporter** (`tooling/test-placement/inventory-reporter.mjs`) writes one row per case with its file, name chain, type and outcome when `INTAKE_TEST_INVENTORY` is set. `tier-baseline.yml` runs the fast suite and both tiers at an exact SHA and collects those rows.
- **`#test/` and `#/` aliases.** A test imports source through `#/` and support through `#test/`, so neither import changes when the file moves. 50 files under `tests/` hold a relative import or read a path relative to themselves; nine of them are the VM smoke files.
- **BI-060's move.** It used a reviewed table, a one-off `intake-move.cjs` (181 lines, last present at `de8f5e6ee^`) and a case comparison before and after. This change reuses that method.

Complexity: moderate. The tooling is small. The work is deciding each file's subject, and keeping the move safe for the readers and for open branches.

## Goals and constraints

- A test of one module is found beside it.
- A new test under `tests/` needs a listed reason, so the directory cannot fill up again unnoticed.
- No case is lost, renamed or run twice.
- The move is rename-only, so Git follows each file and open branches merge cleanly.
- The full PostgreSQL and process tiers run in CI, never locally.

## Decisions and alternatives

### A test is placed by its subject

A test's **subject** is the module or modules whose exported behaviour its cases call and assert on. A module is not a subject when the test uses it only to:

- build an input or a fixture value, such as a constant, a model type or a config builder;
- stand in for a dependency;
- compare a result, such as a schema or an error class.

An **area** is a top-level directory of `src`. The modules directly under `src`, such as `config.ts` and `main.ts`, form one more area, written `.` in the register. A test of one of them alone sits beside it under rule 1.

Rules, applied in order:

1. **One subject module.** The test sits beside it, named for it: `sessions.test.ts` beside `sessions.ts`. When several test files cover one module, each adds a behaviour after the stem: `sessions.supported.test.ts`. The kind suffix follows, as today.
2. **Several subject modules in one area.** The test sits in the closest directory that holds all of them and keeps its name.
3. **Subjects in several areas, or outside `src`.** The test sits in `tests/<area>/`, in the area of its entry point, and is listed in the register. A test whose entry point is a module directly under `src` goes in `tests/app/`, as `cutover-phase` does.

How the subject is read for the common shapes:

| Shape                                                                        | Subject                  | Place                                      |
| ---------------------------------------------------------------------------- | ------------------------ | ------------------------------------------ |
| Calls one module's functions with built inputs                               | That module              | Beside it                                  |
| Calls one area's route handlers through the HTTP server                      | That area's route module | Beside `routes.ts`, as an integration test |
| Starts the app or a worker and asserts one area's behaviour                  | That area                | The area's `src` directory                 |
| Starts the app and asserts a journey across areas, or startup itself         | Several areas            | `tests/<area>/`, listed                    |
| Tests a script, a fixture, a support module, a recording or a built artefact | Outside `src`            | `tests/<area>/`, listed                    |
| Named by a deployment smoke script                                           | Any                      | `tests/agents/`, listed as mounted         |

Alternative considered: keep the closest-common-import rule and add a list of imports to ignore. Rejected, because the list would grow with every model or config file and a test that drives the app through HTTP imports nothing from `src`.

### The register of tests under `tests/`

`intake-server/tests/placement.json` is an array with one entry per test file under `tests/`:

| Field     | Meaning                                                                                                                                |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `file`    | The path, relative to `intake-server`                                                                                                  |
| `reason`  | `cross-area`, `outside-src` or `vm-mounted`                                                                                            |
| `areas`   | For `cross-area`: at least two areas, each a top-level directory of `src` or `.` for the modules directly under `src`                  |
| `subject` | For `outside-src`: the path of what is tested, relative to the repository, which must exist and must not be under `intake-server/src/` |
| `why`     | One line a reviewer can check against the file                                                                                         |

The static check gains four findings for the intake server:

- `unlisted-tests-file`: a test under `tests/` with no entry;
- `stale-placement-entry`: an entry whose file is missing;
- `invalid-placement-entry`: an unknown reason, fewer than two existing areas, a missing subject path or a subject under `src`;
- `unmounted-vm-entry`: a `vm-mounted` entry that no deployment smoke script names.

The register is not a one-off: it stays after the change. Adding a test under `tests/` means adding a line, which review sees.

The check cannot judge whether a reason is true. That stays with review, as the [proposal](proposal.md#reuse-and-dependency-assessment) explains.

### Integration includes the assembled app

| Kind               | Needs                                                                             | Change                         |
| ------------------ | --------------------------------------------------------------------------------- | ------------------------------ |
| Unit               | Only the test process, with one module or a small group and everything else faked | May no longer assemble the app |
| Policy             | Source or configuration read as data                                              | None                           |
| Integration        | A real isolated PostgreSQL, or the assembled HTTP app                             | Gains the app-assembling tests |
| Functional, serial | Real child processes or workers                                                   | None                           |

"Assembles the app" is defined by imports so that it can be checked: a run-time import of `src/api/server.ts`, or of a registration function (a name starting `register`) from a route module (`src/**/routes.ts` or `src/**/*-routes.ts`). A route module also exports pure helpers, and importing only those does not assemble the app: `src/media/media-renditions.test.ts` loads `matchesEntityTag` from `media/routes.ts` and stays a unit test.

- **The check** reads the names of a static named import and of a destructured literal `import()`. An import of a route module whose names it cannot read, such as a namespace import, counts as assembling. It reports `unit-assembles-app` for a unit or policy file with such an import, either directly or through a support module on a named list.
- **`pg-without-db`** today fails an integration file that reaches no database support. The check's condition becomes `capabilities.has('db') || assemblesApp`, so it keeps counting a direct database import as well as database support, and still fails a file with neither. The list is how the check already treats database and process support. Task 2 fills the list from the support modules that import the server or a route module.
- **ESLint** adds the same specifiers to the intake unit ban, for feedback in the editor. Type-only imports stay allowed.
- **The guard** needs no change, because integration already allows what unit allows.
- A test that uses Fastify alone, without the server or a route module, stays a unit test. `src/events/event-log.test.ts` is the one such file.

An integration file that needs no database runs in `test:pg` with the others. Its global setup sweeps stale databases and needs the test server's admin URL, so the file cannot run without that server. This is the cost of one meaning for integration.

Alternative considered: a separate script for integration tests without a database. Rejected for the reason in the [proposal](proposal.md#open-decisions-and-assumptions).

### The subject table

`tooling/test-placement/intake-subjects.json` is a one-off, deleted in the last delivery PR. It has one row per intake test file, in both roots. The 161 tests already under `src/` were placed by the old rule too, so each is read against the subject rules as well. `src/agents/session-resume-ended.test.ts` is one that moves: every case asserts a function of `src/agents/session/turn-error.ts`. A file already in the right place has `from` equal to `to`.

| Field        | Meaning                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------- |
| `from`, `to` | Old and new path. Equal when the file stays                                                       |
| `subjects`   | The subject modules, or the outside-`src` path                                                    |
| `rule`       | 1, 2 or 3                                                                                         |
| `drives`     | How the test reaches a subject it does not import: a support helper, a worker program or a script |
| `kind`       | The new kind when it changes                                                                      |
| `register`   | The register entry, for rule 3                                                                    |
| `split`      | For a file to split: each part's cases, subject, kind and destination                             |

It is made in two steps:

1. **A proposal script** (`intake-subjects.cjs`) parses each file with the TypeScript compiler and counts, per imported module, the references its cases make to names imported at run time. It proposes the most-used module as the subject and marks each row as clear or needs a look.
2. **A hand review of every row** against the file's cases. The script's proposal is a starting point; the reviewer's reading of the cases decides.

A tooling test checks the table for consistency, which catches slips but not judgement:

- every test file in both roots has exactly one row, and no two rows share a `to`;
- rule 1: `to` is in the subject's directory and starts with the subject's stem;
- rule 2: `to` is in the closest directory that holds every subject;
- rule 3: the register entry is valid by the check's own rules;
- each subject is imported at run time by the file, directly or through a module that re-exports the name from the subject, or the row has `drives`. `session-resume-ended.test.ts` imports its subject's function through `session-adapters.ts`, which re-exports it;
- a `vm-mounted` file has `from` equal to `to`;
- a row with a new kind names a file that imports the server or a route module's `register` function, directly or through listed support;
- each part of a `split` row has its own kind, checked like a file's: a part that neither assembles the app nor reaches a database is not integration.

The test has two modes, because it runs in the tooling suite before and after the move. It reads which one applies from the tree:

- **before the move**, every row's `from` exists and the rules above hold;
- **after the move**, every row's `to` exists, no changed `from` remains, and the register equals the rule 3 rows. For a `split` row, either the whole file exists or every part does, never both, and the register follows whichever is present.

A tree that matches neither fails.

These rules describe the files as read so far. The table is data about 363 real files, and the rules must fit it, so the test runs on the real table in PR-A. When a rule rejects a row whose reading is right, PR-A changes the rule, adds the shape as a fixture and records the change in `notes.md`. It does not bend the row to fit.

### Moving the files

`intake-move.cjs` is restored from `de8f5e6ee^` and reduced to what this move needs. It reads the table and:

- renames each file with `git mv`, including the kind suffix where the kind changes;
- recomputes literal relative imports and literal paths built from `import.meta.dirname` or `import.meta.url`, and lists every non-literal one for a hand fix;
- rewrites each reader in the [table below](#every-reader-of-test-paths);
- writes `tests/placement.json` from the rule 3 rows;
- refuses to run when two rows share a source or a destination, or when a `vm-mounted` file would move. For a row whose path changes, it also refuses when the destination exists. A row with `from` equal to `to` is checked and listed in the register, and nothing else is done to it.

A file marked `split` is placed whole in the move PR, by rule 2 or 3 like any other file, so its place and any register entry are valid on their own. The split PR then places each part and updates the register.

The move PR contains renames, the path rewrites and the switch that turns the two new checks on. It changes no case.

### Splitting files with several subjects

A file is split only when all of these hold:

- every case has one subject;
- at least two subjects would be placed in different directories;
- the setup the cases share is small enough to pass as arguments or already lives in `tests/support/`.

A file that fails any of them stays whole and is placed by rules 2 or 3. So does a pinned file, as below. Splitting is done by hand. Each part gets its own outer `describe()` named for its subject, and helpers that two parts need move to `tests/support/`.

A file that a reader names by path is **pinned**: the lists in `run-media-pg.cjs` and their copy in `test-scripts.test.mjs`, `deep.yml`, `test_ci_paths.py`, the smoke scripts, and the two stems `host-decoder-contention` searches for. The consistency test finds the pinned paths by the same search as the reader table.

- A pinned file that moves keeps its base name, or its row names the reader edit.
- A pinned file is never split. A reader that names one file runs every case in it, and a split would leave the reader running only some of them while the full tier still passed. Such a file stays whole and is placed by rule 2 or 3.

The split PR also deletes the table and the two one-off scripts.

### Every reader of test paths

Found by searching every file outside archives for an intake test path (`tests/<area>/<name>.test.ts`), and for code that enumerates test files.

| Reader                                                                                                                    | What it reads                                                                                                           | Update                                                                                                                                                                                                                                                       | Task |
| ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| `intake-server/scripts/run-media-pg.cjs`                                                                                  | About 35 listed paths, including the `formerPg` set that keeps some functional files in `all-pg`, and nine named suites | Rewritten by the move script. No listed file is split. `all-pg` and `all-process` are otherwise found by suffix in both roots, so they follow the kind changes                                                                                               | 3    |
| `tooling/tests/test-scripts.test.mjs`                                                                                     | The real tree for `all-pg` and `all-process`, by suffix, with its own copy of the `formerPg` set                        | The copy is rewritten with the runner's by the move script                                                                                                                                                                                                   | 3    |
| `tooling/tests/intake-runners.test.mjs`                                                                                   | Deep's named entries: exactly five, with the 60 s deadline only on the entry whose base name is `child-differential`    | Also asserts that every matrix path exists. Pinning keeps that base name, or the row that renames the file names this assertion as a reader edit. The count changes only if the table finds a kind-changing file that reads the run profile; none does today | 1, 3 |
| `.github/workflows/deep.yml`                                                                                              | Five named files in its matrix, two under `tests/` and three under `src/`                                               | Paths rewritten for any that move; all five are pinned. A file joins the named list only if it reads the run profile and leaves the fast suite                                                                                                               | 3    |
| `.github/scripts/test_ci_paths.py`                                                                                        | `REQUIRED_AUDITS` by path                                                                                               | Rewritten by the move script; the negative case is kept                                                                                                                                                                                                      | 3    |
| `tooling/test-budgets/allow.json`                                                                                         | Entries keyed by path                                                                                                   | Keys rewritten by the move script                                                                                                                                                                                                                            | 3    |
| `tooling/deployment/tests/dispatch/smoke.sh`, `live-tools.sh`                                                             | Nine paths under `tests/agents/`                                                                                        | None: those files do not move, and the register and the table both enforce it                                                                                                                                                                                | none |
| `intake-server/tests/qualification/host-decoder-contention.ts`, `decoder-selector.ts`                                     | Finds two files by the stems `inbox` and `media-executor` in each checkout                                              | None while those base names stay, which pinning enforces                                                                                                                                                                                                     | none |
| `tooling/tests/intake-placement.test.mjs`, `test-placement.test.mjs`, `test-budgets.test.mjs`, `impact-analysis.test.cjs` | Fixture paths, not real files                                                                                           | New cases for the register and the app-assembly rule                                                                                                                                                                                                         | 1    |
| Tests that read `src` by position (`session-failures`, `event-kinds`, `event-log`)                                        | Paths relative to themselves                                                                                            | Recomputed by the move script if they move                                                                                                                                                                                                                   | 3    |
| Active OpenSpec changes, the testing guides, the native-session qualification README                                      | Paths in prose                                                                                                          | Rewritten by the move script                                                                                                                                                                                                                                 | 3    |

A search can miss a reader. The gate behind the table is the rehearsal in task 2: the move runs on a scratch copy of the tree and the selected checks run on the result.

### CI checks named by kind

Added with PR-A2. Before it, the intake server's tests reported under two groups and three naming schemes: `Test / Intake unit`, `Test / Intake policy`, a summary named `Test / Intake contracts and HTTP`, and `Intake database / Intake integration 1/4` with rollups named for PostgreSQL and process. The kinds are now the tiers and the file suffixes, so the checks use the same words:

| Check                                                               | What runs                                                        |
| ------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `Intake Tests / Unit`                                               | `test:unit`, one job                                             |
| `Intake Tests / Policy`                                             | `test:policy`, one job                                           |
| `Intake Tests / Integration (1/4)` to `(4/4)`                       | `test:pg` in four shards                                         |
| `Intake Tests / Integration`                                        | Rollup: the combined report; fails unless every shard passed     |
| `Intake Tests / Functional (1/4)` to `(4/4)`, `Functional (serial)` | `test:process:parallel` in four shards and `test:process:serial` |
| `Intake Tests / Functional`                                         | Rollup, as above                                                 |
| `Test / Packages and tooling`                                       | Contracts, tooling, test kit and media decoder                   |

- **One reusable workflow, always called.** `ci.yml` calls `intake-tests.yml` on every run and each job skips itself. A required check inside a workflow that was not called would never report, and would block the merge.
- **A selected rollup always gives its verdict.** A skipped required check passes, so a rollup skips only on the condition that skips its shards: intake not selected, or a draft. Otherwise it runs whatever happened to them, and its report step runs whatever happened before it. A cancelled or half-run group then fails the required check instead of skipping it.
- **A rollup counts its shards.** It is told how many rows its matrix has and fails unless that many reports arrived. GitHub can give the shard jobs a combined result of success when one leg never ran, so the combined result alone is not enough.
- **A rollup only where there are shards.** A shard's name changes with the shard count, so the required name is the rollup's. Unit and Policy are required directly; the summary job that stood in for them is removed. A skipped job counts as passed for a required check, as before.
- **Shard count follows the time.** A shard that passes ten minutes is split. The two parallel functional shards took about 15 minutes each, so there are four. Integration's slowest shard takes about nine, and stays at four.
- **Packages stay under Test.** They are not intake-server tests. The job is renamed because it is now required by name.
- **Alternative: require every shard by name.** Rejected. Changing a shard count would then need a ruleset change.
- **Deep and the tier baseline keep their own names.** They are separate workflows, and neither is required. The baseline runs the shards only.

## State, authority and failure behavior

No runtime state, stored data, authority or external effect changes. Failure behaviour is the tooling's:

- A test added under `tests/` without a register entry fails the static check, which names the file and the register.
- A unit file that imports the server or a route module fails the static check and ESLint.
- An open branch that edits a moved file merges through Git's rename detection. One that adds a test under `tests/` fails the check after the move and either moves the file or lists it.
- The register can hold a wrong reason. Review is the only guard, and a wrong entry costs a misplaced test, not a missed case.

## Verification strategy

| Claim                                             | Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Boundary it establishes                               |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Every case still runs once, with the same outcome | `tier-baseline.yml` is dispatched with `fast` set, at the move PR's exact base and head, with the inventory reporter. Every report manifest, the nine shards and the fast suite, must name the expected SHA. The rows of type `case` from the four owning scripts, with each file mapped through the table, are equal as a multiset over all scripts together, so a file that changes script is still matched. For the split PR the split map gives each part's original file, and only the outer suite name is left out of the key | Node's test events on Ubuntu at two exact SHAs        |
| The comparison is stable                          | Two runs at the base are compared first. A name that differs between them is listed and left out by exact name                                                                                                                                                                                                                                                                                                                                                                                                                      | The named exclusions                                  |
| Each file runs in the script its name selects     | The existing `uncollected-test` and `wrong-tier-script` findings on the moved tree                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Static rules on the real tree                         |
| Each moved file passes under its kind             | The guard runs in every script; CI's unit, policy, integration and functional jobs pass on the head                                                                                                                                                                                                                                                                                                                                                                                                                                 | The guard's limits                                    |
| Seeded harnesses run the same cases               | No file that changes kind reads the run profile, so Deep's coverage is unchanged. `request-recorder-sequence` runs its own fixed 25 seeds wherever it runs, and the case comparison covers it. Task 2.4 checks this for every file whose kind changes                                                                                                                                                                                                                                                                               | The run profile's readers                             |
| The register is enforced                          | Fixture cases, each seen failing first, with a valid control: an unlisted file, a stale entry, one area, a subject under `src`, a missing subject, an unmounted `vm-mounted` entry                                                                                                                                                                                                                                                                                                                                                  | The four findings                                     |
| App assembly is refused in unit files             | Fixture cases for the check and ESLint: a direct import of the server, a route module, an import through listed support, a type-only import that passes, and Fastify alone that passes                                                                                                                                                                                                                                                                                                                                              | The import forms listed; #634 and #635 cover the rest |
| The table is consistent                           | The tooling test in [the subject table](#the-subject-table), for PR-A and PR-B. PR-C deletes the table and that test; both are in the repository at `591ed052b`                                                                                                                                                                                                                                                                                                                                                                     | Slips, not judgement                                  |
| Every reader accepts the new layout               | The rehearsal in task 2 runs `pnpm test`, `pnpm test:tooling`, `pnpm test:deployment`, `pnpm lint`, `pnpm typecheck`, `pnpm test:openspec` and the Python unit tests on the moved scratch tree. The move PR's CI runs the remaining checks and every tier                                                                                                                                                                                                                                                                           | Every reader those checks exercise                    |
| References resolve                                | A search for every `from` path in non-archived files finds none outside the table; Markdown link checks pass                                                                                                                                                                                                                                                                                                                                                                                                                        | Docs and scripts                                      |

Commands per PR: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm lint:tests`, `pnpm test:tooling` and `pnpm test:policy`. Locally, only the PostgreSQL and process files a PR changes beyond renames; the full tiers run in CI.

## Migration, rollout and recovery

No runtime migration. Order:

1. **Rules and table (PR-A).** The register findings and the app-assembly rule exist with fixtures, switched off for the real tree. The proposal script, the reviewed table, its consistency test, the move script and the rehearsal. No test file moves.
2. **The move (PR-B).** Renames, rewrites, the register, the two checks switched on, and the guides rewritten. The table is regenerated first if `main` gained or lost test files.
3. **The splits (PR-C).** The marked files split and placed, then the table and one-off scripts deleted.

Each PR can be reverted on its own until the next merges. A revert of PR-B restores the old paths with Git's rename detection.

## Risks and open decisions

- **Subject judgement.** 363 rows are decided by reading cases. The consistency test catches slips. A wrong call misplaces a test without losing it, and a later move is one `git mv`.
- **Local runs of route tests need the test database server.** The files that become integration tests no longer run in `pnpm test`. `pnpm db:intake test` forwards no file argument and runs the whole tier, so PR-B adds `pnpm db:intake test:files <file>...`, which runs named integration and functional files against the test server, and the intake guide gives it (task 3.4).
- **Lost fast-suite coverage.** The route tests include the contract examples in `api.test.ts`. CI's integration job runs them on every pull request that selects the intake checks.
- **Open branches.** #576, #813, #822 and #828 touch files under `tests/`. Each takes a merge of `main` after PR-B; the move PR's body lists the mapping.
- **BI-052.** An owner PR open when PR-B merges takes a merge of `main`. If an owner PR merges first, PR-B regenerates the table.
- **The register can go stale in meaning.** A test's cases can change until its listed reason no longer holds. Nothing detects that. It is a review matter, and the cost is a misplaced test.
- **Required check names change in PR-A2.** The ruleset changes at that merge. A pull request opened before it reports the old names, and merges only after it takes `main`.
- No decision needs Mitch.
