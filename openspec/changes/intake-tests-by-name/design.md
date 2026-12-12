# Design assessment

## Context and grounding

The [proposal](proposal.md) sets the outcome: the intake server's test kinds become what a test needs to run, the kind goes in the file name, tests sit next to the code they cover, and every test is inside a `describe()`.

What exists, measured on `main` at `6aecdb76c`:

- **355 test files** under `intake-server/tests/<kind>/<tier>/<area>/`, run by Node's test runner through `tsx` 4.23.15 on Node 24.22.2.
- **Six scripts select them by directory** (`intake-server/package.json:13–19`). CI calls the scripts by name: `test.yml`, `intake-database.yml`, `deep.yml`, `lint.yml` and `.github/scripts/tier_baseline.py`.
- **Placement tooling reads the path:**
  - the runtime guard (`tooling/test-placement/guard.mjs:27`);
  - the static check (`check.cjs`: kinds and tiers from path segments, `TIER_SCRIPTS`, `uncollected-test`, the support-reach rules);
  - the ESLint unit import ban (`eslint.mjs:16`);
  - the budget report (`tooling/test-budgets/report.cjs:52`).
- **Other path readers:**
  - `run-media-pg.cjs` walks `tests/<kind>/<tier>/`;
  - the impact tool finds a file's tests by import or by a `${stem}.test.` name;
  - knip's intake entries;
  - `smoke.sh` and `live-tools.sh` run named VM smoke files. Some run from the checkout; three (`shared-vm`, `shared-vm-cancellation` and `session-worker`) run inside an app container that mounts `intake-server/tests` over a caller-supplied app image (`smoke.sh:474`, `:509–514`);
  - `host-decoder-contention.ts` names two test paths;
  - about 160 references in active OpenSpec changes and the docs.
- **What `src` gets:**
  - the app image copies all of it (`tooling/deployment/images/app.Dockerfile:41`);
  - `lint:readability` and its typed rules lint all of it;
  - three tests scan it by relative depth (`session-failures`, `event-kinds`, `event-log`);
  - the dev watcher already ignores `*.test.*` (`tooling/dev/watch.cjs:8`).
- **The previous move.** BI-041 moved the same files with a reviewed classification table and a one-off `move.cjs`, and proved each move kept every test by comparing test names before and after ([archived design](../archive/2026-12-12-test-kinds-and-test-kit/design.md#moving-the-files)). This change reuses that method.

Complexity: moderate. It is mechanical across many files, with a few real decisions: what each kind may do and how that is enforced, where a test goes, how `src` keeps tests out of the image and the source lints, and how the moves stay safe for open branches.

## Goals and constraints

- One axis: a file's suffix decides its kind and the script that runs it, wherever the file is.
- Location follows coverage: one file, one area, or several areas.
- Every case keeps its name and outcome, apart from the added `describe()` level.
- The guard and check enforce the new kinds as strictly as the old, and catch a misclassified file in both directions where they can.
- Test files never ship in the app image, and source-only tools do not treat them as source.
- The script names stay, so CI and the root commands do not change.
- Open branches survive the moves with Git's rename detection.

## Decisions and alternatives

### The kinds are what a test needs to run

| Kind | May use | May not use | Suffix | Script |
| --- | --- | --- | --- | --- |
| Unit | The test process: fakes, fixture reads, writes under the OS temporary directory, loopback sockets | Child processes, workers, PostgreSQL, non-loopback network, DNS, writes outside the temporary directory, file-backed SQLite | `.test.ts` | `test` |
| Policy | As unit; it reads source, configuration or generated files as data | As unit | `.policy.test.ts` | `test` (and `test:policy`) |
| Integration | As unit, plus a real isolated PostgreSQL and writes anywhere the test owns | Child processes and workers | `.integration.test.ts` | `test:pg` |
| Functional | Anything: child processes, app workers, the decoder, Docker, agent children, with or without PostgreSQL | – | `.functional.test.ts` | `test:process:parallel` |
| Functional, run alone | As functional, with the machine to itself | – | `.functional.serial.test.ts` | `test:process:serial` |

- **Rationale.** One question places a test: what must be running for it? The answer picks the runner too.
  - The old "functional" (reaches an entry point) and "system" (several processes) kinds disappear.
  - A test that drives the HTTP app in-process is unit when it needs nothing else, integration with PostgreSQL, and functional when it starts a worker.
- **Unit tests may write under the temporary directory and use loopback sockets.** Without this, the 71 `integration/local` files would need a database runner they do not use, and the fast suite would lose them.
  - The limits keep a unit test from changing the checkout or the host, or reaching the network.
- **Integration tests start no child processes**, so the PostgreSQL tier keeps its four-at-a-time concurrency without the process tier's real deadlines.
  - A PostgreSQL test that uses the host test decoder only as setup becomes functional, or switches to pre-decoded fixtures. Each case is decided in the classification table.
- **The process-tier scripts keep their global setup.** A functional test with no database pays only the setup's sweep.
- **Rejected: a separate "local integration" kind** for tests with temporary files and sockets. It keeps the two-axis problem the change removes.
- **Rejected: unit tests strictly mocked.** Those 71 files would move to the PostgreSQL tier, slowing it and the inner loop, for no gain in what they check.
- **Accepted trade-off:**
  - About 20 tests that start processes leave the fast suite and run in the process tier, which CI runs on every intake PR. Locally, a developer runs the file directly.
  - The repository's other packages keep the old kind meanings. The root guide says so and points to the intake guide.

### Names and selection

The scripts select by extglob over `src` and `tests`:

| Script | Patterns |
| --- | --- |
| `test` | `'{src,tests}/**/!(*.integration\|*.functional\|*.functional.serial).test.ts'` (unit and policy) |
| `test:unit` | the same as `test` |
| `test:policy` | `'{src,tests}/**/*.policy.test.ts'` |
| `test:pg` | `'{src,tests}/**/*.integration.test.ts'` |
| `test:process:parallel` | `'{src,tests}/**/*.functional.test.ts'` |
| `test:process:serial` | `'{src,tests}/**/*.functional.serial.test.ts'` |

- **Proof of fit.** On Node 24.22.2, `node --test` with the unit pattern ran exactly the plain `*.test.ts` files across `src/` and `tests/`, and none of the suffixed ones (probe, 2026-12-12).
  - `*.functional.test.ts` cannot match `*.functional.serial.test.ts`, because the ending differs.
  - Task 1 confirms that `tsx --test` passes the patterns through unchanged.
- **`test:unit` follows `test`.** Today it differs only in leaving out local integration and functional files, which no longer exist.
- **`tests/qualification/`** holds opt-in checks with no `.test.ts` names, and stays out of every pattern, as now.
- **Rejected: a selector script** listing files by suffix. It is not needed once extglob works, and it would make every script two steps.

### Location rules

1. **A test of one source file sits next to it**, named after it: `src/capture/repository.ts` gets `src/capture/repository.test.ts` and `src/capture/repository.integration.test.ts`.
2. **A test of several files in one area sits in that area's directory**, named after the behaviour it covers: `src/capture/capture-flow.functional.test.ts`.
   - It goes in the area's top directory, unless every file it covers shares a sub-directory, as `src/agents/shared-vm/` files do.
3. **A test spanning several areas, or the whole app, sits in `tests/<area>/`.** The area is the one its behaviour belongs to, flat, with no kind or tier directories.

Exceptions and fixed places:

- **The VM smoke files stay under `tests/agents/`.** These are every file `smoke.sh` and `live-tools.sh` name: the `shared-vm-*` files and `session-worker`. Three of them run inside an app container that mounts `intake-server/tests` over an image whose `src` deliberately has no test files, so they cannot sit in `src`. The others stay with them so the smoke scripts name one directory.
  - That container resolves `#test/` through the app image's own `package.json`, so a smoke run after the move needs an app image built from a checkout that has the alias. PR-B checks the three files' imports resolve in a freshly built image.
- **Support code stays put:** `tests/support/`, `tests/support/workers/`, `tests/fixtures/` and `tests/qualification/`.

What "covers" means: the classification is generated from each file's `#/` imports and its name, then reviewed by hand.

- On `main`:
  - 31 of 81 unit files and 35 of 71 local integration files import exactly one `src` module;
  - most others import two or three;
  - most PostgreSQL functional files import four or more.
- A test importing one subject plus helpers is a rule 1 test of the subject.

**Rejected: rule 1 only, with every multi-file test under `tests/`.** It is simpler, but it parts area-level tests from the code they cover; Mitch chose to keep rule 2.

### Tests in `src` stay out of the image and the source tools

- **The app image ignore file** (`app.Dockerfile.dockerignore`) adds `intake-server/src/**/*.test.ts` after its `src` allow line, so no test file ships. A tooling test builds the ignore list and checks it.
- **ESLint.**
  - The readability and typed rules exclude `src/**/*.test.ts`, as they exclude `tests/**` today, so the moves stay renames. Linting tests for readability is a possible follow-up, not part of a move.
  - The unit import ban applies to every unit and policy file by name.
  - A new `no-restricted-imports` rule refuses `#test/` in non-test `src` files, with `src/dev/fake-main.ts` as the one listed exception. It imports a fixture today.
- **knip** adds `src/**/*.test.ts` to the intake entries.
- **Source scans.** `session-failures`, `event-kinds` and `event-log` skip `*.test.ts`. Each scan already must assert it found files.

### A `#test/` alias for support and fixtures

`package.json` `imports` gains `"#test/*": "./tests/*"`. Tests import `#test/support/…` and `#test/fixtures/…`, and fixture URLs use the same base through `tests/support/paths.ts`, not `new URL('../../../fixtures', import.meta.url)`.

- **Rationale.** With tests at many depths in `src` and `tests`, relative paths to support break on every move. 229 files import support relatively today, and 50 build depth-based URLs.
  - Node resolves subpath imports natively, as it does `#/`.
- **The import-path rule** in the [shared guidelines](../../../CODE_GUIDELINES.md#import-paths) changes from "tests keep relative paths to their own support" to "tests import support and fixtures through `#test/`".
- **Rejected: rewriting relative depths on each move**, as BI-041's `move.cjs` did. It works once, but every later move, including BI-052's, would repeat it.

### The guard and check by kind

The guard is the runtime check. Today only `test`, `test:policy` and `test:unit` load it; PR-A adds `--import ../tooling/test-placement/guard.mjs` to `test:pg` and both process scripts. It acts only in a process whose `argv[1]` is a test file (`guard.mjs:418–419`), so the runner's parent process and `--test-global-setup` are untouched. It picks its mode from that file's name, and keeps today's directory rule for old-layout files until PR-C.

- **Unit and policy** keep today's capability table, with two narrowings:
  - a filesystem write is allowed when its resolved path is under `os.tmpdir()`;
  - `net` listen and connect are allowed on loopback addresses and `localhost` only.

  The `dns` module stays blocked, except a lookup of `localhost`: Node's `net` resolves a host name through `dns.lookup`, so without that exception a loopback connect by name would be refused.
- **Integration** blocks the process capabilities (`child_process`, `cluster`, `worker_threads`, `process.execve`) and allows the rest.
- **Functional** blocks nothing. It records whether the file started any child process or worker. A functional file that ran at least one test without skipping it, and started neither, fails with `test_placement_guard: functional file started no process`.
  - This catches #674's kind of drift at run time. A file whose tests all skip, such as a VM smoke file without its mode set, passes.
- **The `// test-placement-allow:` directive** keeps working, and gains `fs-write` and `network` meanings that now apply only beyond the new allowances.

The static check (`check.cjs`):

- **Kind from the name.** It reads each intake file's kind from its suffix, in `src/` and `tests/`. Old-layout files (`tests/<kind>/<tier>/`) are refused once the move lands.
  - Contracts, media-decoder and test-kit keep the directory layout. The check chooses the layout per package.
- **`uncollected-test` and `wrong-tier-script`** read the new patterns. Each file must be collected by exactly its kind's script.
- **Support reach:**
  - unit and policy files reach no database or process support;
  - an integration file reaches database support (the old `pg-without-db`) and no process support;
  - functional files may reach anything.
- **A test outside the location rules** (under `tests/` but in a kind or tier directory, or in `src` with no sibling source file and no area match) is reported, so stray placements are visible. The rule 1 and 2 choice itself is review's.

### Every test inside a `describe()`

- **The outer `describe()`.** Each file has one, named for what it covers: the module for rule 1, the behaviour for rules 2 and 3.
  - Its callback holds everything after the imports: helpers, hooks, loops and cases.
  - `before`/`after` hooks keep their scope. Node runs a suite's cases in order, as it runs top-level cases now.
- **Enforcement.** ESLint `no-restricted-syntax` refuses a `test()` or `it()` call that is not inside a `describe()` callback, in every intake test file. Subtests through `t.test()` are member calls and unaffected.
  - The selector also catches `test.skip`, `test.only`, `test.todo` and the `it` forms. Task 5 checks it against fixtures before relying on it.
  - A helper declared outside the `describe()` that calls `test()` is refused even when it is only called inside one. The codemod moves such helpers inside, and new files keep them there.
- **A codemod wraps the files.** It is a one-off script using the TypeScript compiler API, which the repository already has. It lists every file it cannot wrap safely, and those are wrapped by hand:
  - a top-level `await`;
  - an `export`;
  - a local `describe` (`fourth-effects-sequence.integration.test.ts:418` today, renamed first).
- **Names in reports.**
  - JUnit's `classname` becomes the suite name, so `shard_report.py` prints `suite / name`.
  - `--test-name-pattern` still matches the leaf name; this was checked on Node 24.22.2.
  - `allow.json` keys on files, not names, so nothing that matches names breaks.
- **The wrap is its own PR, after the moves merge.** The wrap reindents every file. Combined with the rename in one squash-merged commit, Git's rename detection could fail on files whose content changed that much, and an open branch's edit would conflict as modify/delete. Kept apart, the move PR is a clean rename. The wrap PR is then a same-path change, which `git merge -Xignore-all-space` resolves for open branches.
  - Mitch agreed to wrapping "as part of these changes". Doing it in the following PR, rather than the move PR itself, is this design's choice for the reason above.

### Moving the files

As BI-041 did, a reviewed table and a one-off script do the move. Both are deleted in the wrap PR.

1. **`tooling/test-placement/intake-classification.json`** has one row per file: old path, new kind and new path, with the rule (1, 2 or 3) and, for rule 1, the subject file.
   - It is generated from the import and process-start signals, then corrected by hand.
   - The classification fixes go in it: #674, plus the policy cases split out for #740 before the move. #658's split is in media-decoder, in that package's existing layout.
2. **`tooling/test-placement/intake-move.cjs`:**
   - runs `git mv` for each row;
   - rewrites relative `support/` and `fixtures/` imports to `#test/`, and depth-based URLs to `tests/support/paths.ts`;
   - rewrites every reference to a moved path in non-archived files: code, scripts, docs and active OpenSpec changes, the BI-052 plan included.
   - Archived changes keep their historical paths.
3. **The move PR is rename-only plus those rewrites.** It merges on the day it is green, and its body lists the old-to-new mapping.

### Budgets and the impact tool

- **Budgets.** `report.cjs` reads an intake file's kind from its suffix.
  - The unit file budget (2.6 s, enforced) now covers former local integration and functional files. Task 4 remeasures the unit kind on CI over the reclassified set, and `budgets.json` takes twice its 95th percentile, as before.
  - A file still over it goes in `allow.json` with an issue. Speed findings do not block.
- **The impact tool** matches `${stem}.test.` and `${stem}.*.test.` names, so `repository.integration.test.ts` is found as `repository.ts`'s test without relying on the import graph.

## State, authority and failure behavior

No runtime state, stored data, authority or external effect changes. Failure behaviour is the tooling's:

- **Misclassification:**
  - a misplaced file fails the guard (an effect beyond its kind, or a functional file that starts nothing) or the static check (wrong script, wrong support reach, old layout);
  - a file no script collects fails `uncollected-test`.
- **A new or moved test** in an open branch at an old path fails the check after the move. Its author renames it using the table in the move PR's body.
- **The guard is not a sandbox**, as today. Node's internal bindings and the forms in #634 stay outside it.

## Verification strategy

| Claim | Check | Boundary it establishes |
| --- | --- | --- |
| Every test still runs, once, with the same outcome | Before and after the move PR and the wrap PR, collect each case's name, file and outcome from JUnit across all six scripts, summing the PostgreSQL and process shards. The multiset keyed by (file through the rename map, name chain without the new outer `describe`) must be identical. Each file is collected by exactly one script, the one its suffix names. | Fast scripts locally; PostgreSQL and process scripts through `tier-baseline.yml` dispatched for the exact base and head, with every shard manifest naming its SHA |
| Seeded harnesses run the same cases | Executed tuples under `TEST_PROFILE=ci` equal the base | Harness logs |
| The guard enforces each kind | `tooling/tests/test-placement.test.mjs` cases with valid controls: a unit write under the temporary directory passes and one outside fails; loopback passes and a non-loopback address fails; an integration spawn fails; a functional file with no process fails, and one whose cases all skip passes. Each new rule is first seen failing against the old guard (RED). | Guard behaviour on fixture files |
| The check reads names | Check cases for each kind's script, `uncollected-test` in `src`, the old layout refused in the intake server and accepted in contracts, and the support-reach rules | Static rules on fixtures and on the moved tree |
| Tests stay out of the image | A tooling test applies the ignore file to a sample tree and finds no `*.test.ts` under `intake-server/src`; a build of the app image lists none | Docker's ignore semantics, and one real image build |
| `describe()` is enforced | ESLint fixture cases: a top-level `test()` fails, one inside a loop inside a `describe()` passes, `t.test()` passes | The esquery selector |
| Source scans still see source | Each scan asserts a non-empty file list without `*.test.ts` | The three scanning tests |
| References resolve | A search for every old intake test path in non-archived files finds none; Markdown link checks pass | Docs and scripts |

Commands per PR: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm lint:tests`, `pnpm test:tooling`, `pnpm test:policy`. Locally, only the PostgreSQL and process files a PR changes beyond renames; the full tiers run in CI.

## Migration, rollout and recovery

No runtime migration. Order:

1. **Rules and tooling (PR-A).** The guard and check accept both layouts during the change; the scripts are unchanged. The `#test/` alias, the ignore and lint exclusions, budgets, the impact tool, the classification table, the move script, the wrap codemod and the #740 and #658 splits.
2. **The move (PR-B).** Rename-only plus rewrites, the scripts switched to name patterns, and the guides rewritten for the new layout. The check stops accepting the old intake layout.
3. **The wrap (PR-C).** Every file wrapped, the `describe()` rule enforced, the one-off scripts and table deleted, and the old-layout support removed from the guard, check and budgets for the intake server.

Each PR can be reverted on its own until the next merges. A revert of PR-B restores the old paths with Git's rename detection.

## Risks and open decisions

- **Classification judgement.** Choosing between rules 1 and 2, and between unit and functional where a helper starts a process, is a reviewed call per file, not provable. The runtime guard makes a wrong kind fail in one direction: a test that does more than its kind allows. The functional-without-process rule covers the other direction for functional files only. A test placed as integration that could be unit is not caught; review reads the table.
- **Lost fast-suite coverage.** Process-starting tests leave the every-save suite. CI still runs them on every intake PR.
- **Open branches.** Two open PRs touch intake tests today: #793 (2 files) and #576 (18 files). Each needs a merge of `main` after PR-B and PR-C; the move PR's mapping table and `-Xignore-all-space` cover it.
- **BI-052.** If it starts before PR-B merges, this change pauses and regenerates its table on BI-052's result.
- No decision needs Mitch.
