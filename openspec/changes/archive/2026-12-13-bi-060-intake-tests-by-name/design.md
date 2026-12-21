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
- **The previous move.** BI-041 moved the same files with a reviewed classification table and a one-off `move.cjs`, and proved each move kept every test by comparing test names before and after ([archived design](../2026-12-12-bi-041-test-kinds-and-test-kit/design.md#moving-the-files)). This change reuses that method.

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
| Unit | The test process: fakes, fixture reads, writes under the OS temporary directory, servers it starts itself (loopback TCP, or a Unix socket under the temporary directory) and connections to them, driver modules such as `pg` imported to stub or construct, file-backed SQLite under the temporary directory | Child processes, workers, a connection to anything it did not start (PostgreSQL, development services, the network), DNS beyond `localhost`, writes outside the temporary directory, including SQLite files | `.test.ts` | `test:unit` |
| Policy | As unit; it reads source, configuration or generated files as data | As unit | `.policy.test.ts` | `test:policy` |
| Integration | As unit, plus a real isolated PostgreSQL and writes anywhere the test owns | Child processes and workers | `.integration.test.ts` | `test:pg` |
| Functional | Anything: child processes, app workers, the decoder, Docker, agent children, with or without PostgreSQL | – | `.functional.test.ts` | `test:process:parallel` |
| Functional, run alone | As functional, with the machine to itself | – | `.functional.serial.test.ts` | `test:process:serial` |

- **Rationale.** One question places a test: what must be running for it? The answer picks the runner too.
  - The old "functional" (reaches an entry point) and "system" (several processes) kinds disappear.
  - A test that drives the HTTP app in-process is unit when it needs nothing else, integration with PostgreSQL, and functional when it starts a worker.
- **Unit tests may write under the temporary directory and talk to servers they start themselves.** Without this, the 71 `integration/local` files would need a database runner they do not use, and the fast suite would lose them.
  - "Started by the test" rather than "on loopback" keeps a unit test away from a PostgreSQL or development service that happens to listen locally. The guard records each server the test process listens on, and refuses a connect to any other address or socket path.
  - Because a real database connect is refused at run time, importing `pg` is no longer banned in intake-server unit tests. A test that stubs `pg.Client` (#657) or inspects a constructed client is unit. The frontend shares the ESLint rule (`frontend/eslint.config.js:29`) and has no such guard, so it keeps the ban.
  - The limits keep a unit test from changing the checkout or the host, or reaching the network.
- **Integration tests start no child processes**, so the PostgreSQL tier keeps its four-at-a-time concurrency without the process tier's real deadlines.
  - A PostgreSQL test that uses the host test decoder only as setup becomes functional, or switches to pre-decoded fixtures. Each case is decided in the classification table. The `inbox` and `media-executor` cases that `host-decoder-contention` runs keep their real decodes, because that command waits for both to reach the decoder.
- **`test:process:parallel` keeps its global setup,** and `test:process:serial` keeps running without one, as today. A functional test with no database pays only the setup's sweep.
- **Rejected: a separate "local integration" kind** for tests with temporary files and sockets. It keeps the two-axis problem the change removes.
- **Rejected: unit tests strictly mocked.** Those 71 files would move to the PostgreSQL tier, slowing it and the inner loop, for no gain in what they check.
- **Accepted trade-off:**
  - About 20 tests that start processes leave the fast suite and run in the process tier, which CI runs on every intake PR. Locally, a developer runs the file directly.
  - The repository's other packages keep the old kind meanings. The root guide says so and points to the intake guide.

### Names and selection

Each script passes two quoted globs, one for `src` and one for `tests`, rather than a brace pattern. Python's `Path.glob`, which `test_ci_paths.py` uses to expand `test:policy`, has no brace expansion:

| Script | Patterns (each for `src/**/` and `tests/**/`) |
| --- | --- |
| `test` | `!(*.integration\|*.functional\|*.functional.serial).test.ts` (unit and policy) |
| `test:unit` | `!(*.policy\|*.integration\|*.functional\|*.functional.serial).test.ts` |
| `test:policy` | `*.policy.test.ts` |
| `test:pg` | `*.integration.test.ts` |
| `test:process:parallel` | `*.functional.test.ts` |
| `test:process:serial` | `*.functional.serial.test.ts` |

- **Proof of fit.** On Node 24.22.2, `node --test` with an extglob that excluded the other suffixes ran exactly the plain `*.test.ts` files across `src/` and `tests/`, and none of the suffixed ones (probe, 2026-12-12). The `test` pattern above excludes only the integration and functional suffixes, so it also runs policy files; task 1.1 confirms that under `tsx`.
  - `*.functional.test.ts` cannot match `*.functional.serial.test.ts`, because the ending differs.
  - Task 1 confirms that `tsx --test` passes the patterns through unchanged.
- **Run by type.** Root `test:intake:<type>` calls the intake server's `test:<type>`. Unit and policy have separate CI steps and reports. Placement checks each as the sole owner of its files. The aggregate `test` remains for convenience and historical inventory comparison. `test:integration` delegates to `test:pg` and `test:functional` to `test:process`, which runs parallel then serial on success. CI can shard those phases independently. The optional `TEST_PROFILE=deep` increases seeded coverage within the selected type. It never selects files.
- **`tests/qualification/`** holds opt-in checks with no `.test.ts` names, and stays out of every pattern, as now.
- **Rejected: a selector script** listing files by suffix. It is not needed once extglob works, and it would make every script two steps.

### CI jobs by type

Run intake unit and policy as independent jobs with their own reports and artifacts. Time the same unit invocation that emits JUnit. Run contracts, tooling and the other packages independently. The required `Test / Intake contracts and HTTP` job checks that all three selected jobs succeeded, including when a dependency failed. Keep the draft and path filters. Comment-only source audits stay in the static path.

Label each database shard by type. The four integration jobs and the two parallel functional jobs plus the isolated serial job retain their existing scripts and artifact keys for exact-commit comparisons. Preserve the required PostgreSQL and process summaries. Deep uses separate jobs for the local types and labels each named harness by type. Historical comparison workflows still select the same combined inventory on both commits.

### Location rules

1. **A test of one source file sits next to it**, named after it: `src/capture/repository.ts` gets `src/capture/repository.test.ts` and `src/capture/repository.integration.test.ts`.
   - When multiple files test the same module under the same kind, qualify the stem by behaviour, for example `synthetic-lead.checkpoints.test.ts`. This preserves separate files and lets the impact tool find each one by module stem.
2. **A test of several files in one area sits in that area's directory**, named after the behaviour it covers: `src/capture/capture-flow.functional.test.ts`.
   - It goes in the area's top directory, unless every file it covers shares a sub-directory, as `src/agents/shared-vm/` files do.
3. **A test spanning several areas, or the whole app, sits in `tests/<area>/`.** The area is the one its behaviour belongs to, flat, with no kind or tier directories.

Exceptions and fixed places:

- **The VM smoke files stay under `tests/agents/`.** These are every file `smoke.sh` and `live-tools.sh` name: the `shared-vm-*` files and `session-worker`. Three of them run inside an app container that mounts `intake-server/tests` over an image whose `src` deliberately has no test files, so they cannot sit in `src`. The others stay with them so the smoke scripts name one directory.
  - That container resolves package imports through the caller-supplied app image's `package.json`, which may predate the `#test/` alias. So these files, and the support modules they load, keep relative imports to support and fixtures; see [the alias](#a-test-alias-for-support-and-fixtures).
- **Support code stays put:** `tests/support/`, `tests/support/workers/`, `tests/fixtures/` and `tests/qualification/`.

What "covers" means: the location is generated from each file's `#/` imports and its name, then reviewed by hand. The kind is not judged this way; it comes from what the file did when it ran (see [classifying by observed behaviour](#classifying-by-observed-behaviour)).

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

- **Exceptions.**
  - Support and fixture modules do not move, so they keep relative imports among themselves.
  - The VM smoke files keep relative imports, because a smoke run may mount them over an app image built before the alias existed.
- **Every reader of import specifiers learns `#test/`:** the placement check's resolver (`check.cjs:372–390`), which follows support reach; the impact tool's graph (`graph.cjs:112`); TypeScript and knip, which read `package.json` `imports` already.

- **Rationale.** With tests at many depths in `src` and `tests`, relative paths to support break on every move. 229 files import support relatively today, and 50 build depth-based URLs.
  - Node resolves subpath imports natively, as it does `#/`.
- **The import-path rule** in the [shared guidelines](../../../../CODE_GUIDELINES.md#import-paths) changes from "tests keep relative paths to their own support" to "tests import support and fixtures through `#test/`", naming the two exceptions.
- **Rejected: rewriting relative depths on each move**, as BI-041's `move.cjs` did. It works once, but every later move, including BI-052's, would repeat it.

### The guard and check by kind

The guard is the runtime check. Today only `test`, `test:policy` and `test:unit` load it; PR-A adds `--import ../tooling/test-placement/guard.mjs` to `test:pg` and both process scripts. It acts only in a process whose `argv[1]` is a test file (`guard.mjs:418–419`), so the runner's parent process and `--test-global-setup` are untouched. It picks its mode from that file's name, and keeps today's directory rule for old-layout files until PR-C.

- **Unit and policy** keep today's capability table, with three narrowings:
  - a filesystem write, and opening a file-backed SQLite database, is allowed when its resolved path, symlinks resolved, is under `os.tmpdir()`. An in-memory SQLite database stays allowed, as today;
  - `net` and `dgram` listen and bind are allowed on a loopback address, `localhost`, or a Unix socket path under the temporary directory. The guard records each bound address, port and path;
  - a connect is allowed only to an address, port or socket path the same process bound.

  The `dns` module stays blocked, except a lookup of `localhost`: Node's `net` resolves a host name through `dns.lookup`, so without that exception a connect by name to the test's own server would be refused.
- **Integration** blocks the process capabilities (`child_process`, `cluster`, `worker_threads`, `process.execve`) and allows the rest.
- **Functional** blocks nothing. It records whether the file started any child process or worker. A functional file that ran at least one test without skipping it, and started neither, fails with `test_placement_guard: functional file started no process`.
  - This catches #674's kind of drift at run time. A file whose tests all skip, such as a VM smoke file without its mode set, passes.
- **The `// test-placement-allow:` directive** no longer applies to intake-server test files. The kinds are the limits, and a test that needs more takes the kind that allows it. The guard ignores a directive in an intake test file, and the check reports it as an error. Other packages keep the directive as it is today. No test file in any package uses it now.
- **A recording mode.** With `INTAKE_TEST_CAPABILITY_LOG` set to a directory, the guard blocks nothing and writes one JSON record per test file: the child processes and workers it started, the servers it bound, the connections it made to anything it did not bind, its DNS lookups, its writes outside the temporary directory, and how many of its cases ran or were skipped. The classification uses it.
- **An assigned-kind mode.** With `INTAKE_TEST_KIND_TABLE` set to the classification table, the guard enforces each file's assigned kind whatever its path, so PR-A can prove every file fits before any file moves.

The static check (`check.cjs`):

- **Kind from the name.** It reads each intake file's kind from its suffix, in `src/` and `tests/`. Old-layout files (`tests/<kind>/<tier>/`) are refused once the move lands.
  - Contracts, media-decoder and test-kit keep the directory layout. The check chooses the layout per package.
- **`uncollected-test` and `wrong-tier-script`** read the new patterns, matched with Node's own glob engine (`path.matchesGlob`, which `fs.globSync` and `node --test` use), not the check's hand-written matcher. That matcher reads only tokens that start with `tests/` (`check.cjs:549–552`) and treats `|` inside `!(…)` as a literal (`check.cjs:492`). Each file must be collected by exactly its kind's script, and a tooling test runs the same positive and negative samples through the check and through `node --test`.
- **Support reach:**
  - unit and policy files reach no database or process support;
  - an integration file reaches database support (the old `pg-without-db`) and no process support;
  - functional files may reach anything.
- **A test outside the location rules** (under `tests/` but in a kind or tier directory, or in `src` with no sibling source file and no area match) is reported, so stray placements are visible. The rule 1 and 2 choice itself is review's.

### Every test inside a `describe()`

- **The outer `describe()`.** Each file has one, named for what it covers: the module for rule 1, the behaviour for rules 2 and 3.
  - Its callback holds everything after the imports: helpers, hooks, loops and cases.
  - `before`/`after` hooks keep their scope. Node runs a suite's cases in order, as it runs top-level cases now.
- **Enforcement.** A local ESLint rule in `tooling/test-placement/` works on bindings, not spellings. It finds the `node:test` imports with ESLint's scope analysis and checks every reference to a case function (`test`, `it`). A reference is accepted only as a call, or a call of `.skip`, `.only` or `.todo` on it, made inside the callback of a suite function (`describe`, `suite`) imported the same way. Any other reference is refused, top-level or not: `test.test()`, `const check = test`, `test` passed as an argument.
  - Intake test files import `node:test` only by unrenamed named imports (`import { describe, test } from 'node:test'`). The rule refuses a default, namespace or renamed import, and a local declaration or parameter named `describe`, `suite`, `test` or `it`. The codemod rewrites today's default imports (`import test from 'node:test'`) to named ones.
  - Subtests through `t.test()` use the context argument, not the import, and are unaffected.
  - The rule also refuses every other way to reach the module: a dynamic `import('node:test')` and a `require('node:test')`.
  - Task 5 checks the rule against fixtures before relying on it.
  - A helper declared outside the `describe()` that calls `test()` is refused even when it is only called inside one. The codemod moves such helpers inside, and new files keep them there.
- **A runtime check backs the lint rule.** Three rounds of review each found a registration form the lint rule missed, so the rule's coverage is not the gate. The test reporter is.
  - Every intake script runs with a small reporter in `tooling/test-placement/` beside the existing ones. It reads Node's test events and fails the run when an event at nesting 0 is a case rather than a suite (Node marks suites with `details.type: 'suite'`). The failure names the file and the case.
  - Today the scripts name reporters only when `INTAKE_TEST_JUNIT` is set, and naming any reporter replaces Node's default. So every script now always names `spec` to stdout and the suite check to stderr, and adds JUnit when that variable is set.
  - This catches every form, whatever spelling, alias, dynamic import or support helper registered the case, because it checks what Node ran.
  - The lint rule stays, for feedback in the editor.
  - The guard's own tests and `test-scripts.test.mjs`'s `collected()` run fixture files through a script's arguments and add a TAP reporter. They replace the script's reporter flags as a group, through `scriptRunnerArguments()` in `check.cjs`. Otherwise the suite check would fail guard controls written with top-level cases, and Node refuses unequal reporter and destination counts.
- **A codemod wraps the files.** It is a one-off script using the TypeScript compiler API, which the repository already has. It lists every file it cannot wrap safely, and those are wrapped by hand:
  - a top-level `await`;
  - an `export`;
  - a local `describe` (`fourth-effects-sequence.integration.test.ts:418` today, renamed first).
- **Names in reports.**
  - JUnit's `classname` becomes the suite name, so `shard_report.py` prints `suite / name`.
  - `--test-name-pattern` matches a case's name chain and every ancestor's, so after the wrap a pattern that matches the outer `describe()` name selects every case in the file. On Node 24.22.2, `^outer a$` selected only case `a` inside `describe('outer')`.
  - Every fixed selector in the repository therefore becomes `^(?:.+ )?<escaped case name>$` in PR-B: the case's own name, with any suite chain before it. It selects the same one case before and after the wrap, so a checkout on either side of PR-C runs the intended case, which `host-decoder-contention` needs when its other checkout predates the wrap. On Node 24.22.2 this form selected exactly the intended case in a wrapped and an unwrapped file. The selectors are the six in `smoke.sh` and the two in `host-decoder-contention`, found by searching for `test-name-pattern` outside archived plans.
  - A tooling test, which needs no VM, reads each selector and its target file, and takes the case names from the file's syntax tree as the codemod does. It asserts the selector selects exactly the case its caller expects, such as the name `smoke.sh`'s `passed()` check reads, and still does on a wrapped copy of the file. PR-B adds the test, and PR-C keeps it. The mixed-checkout fixture for `host-decoder-contention` also runs Node with its selectors against one wrapped and one unwrapped file, and asserts exactly the intended case runs on each side.
  - `run-media-pg.cjs` passes a pattern the caller types. Its usage text says the pattern matches the whole name chain.
  - `allow.json` keys on files, not names, so nothing that matches names breaks.
- **The wrap is its own PR, after the moves merge.** The wrap reindents every file. Combined with the rename in one squash-merged commit, Git's rename detection could fail on files whose content changed that much, and an open branch's edit would conflict as modify/delete. Kept apart, the move PR is a clean rename. The wrap PR is then a same-path change, which `git merge -Xignore-all-space` resolves for open branches.
  - Mitch agreed to wrapping "as part of these changes". Doing it in the following PR, rather than the move PR itself, is this design's choice for the reason above.

### Classifying by observed behaviour

A file's kind is what it did when it ran, not what a search suggests. Reading the code missed starts made by fixtures (`openssl` in `vm-pairing.ts`), sockets that are not TCP, and imports that never connect, so the table takes the kind from the guard's recording mode:

1. **Record.** On PR-A's head, every intake test runs once with `INTAKE_TEST_CAPABILITY_LOG` set:
   - the fast suite locally;
   - `test:pg` and both process scripts through `tier-baseline.yml`. The shards run in `intake-database.yml`, so the input passes through its `workflow_call` inputs, each shard sets the variable to a directory of its own, and each shard's artifact carries its records.

   Every collected file must have exactly one record, made at the measured SHA.
2. **Derive the kind:**
   - a file that started a child process or worker is functional, and serial if it is serial today;
   - otherwise, a file that connected to a server it did not start is integration, and that server must be the test PostgreSQL;
   - otherwise it is unit, or policy where it is policy today or is split out as policy.
3. **Flag for review:**
   - any file with skipped cases, since a skipped case records nothing. Its kind is set from the code. A VM smoke file whose enabled branch needs a guest or relay started outside the test process is functional. The smoke scripts run it without the guard, and CI, where its cases skip, passes it under the functional rule. Its enabled branch is not run by this change, and PR-B's body says so;
   - any would-be unit file that writes outside the temporary directory, which is changed in PR-A to write under it, before the fit run;
   - any connection to something other than the test database;
   - every file whose kind changes.

4. **Prove the fit.** Still on PR-A's head and its old paths, every file runs again with `INTAKE_TEST_KIND_TABLE` pointing at the table. The guard then enforces each file's assigned kind, whatever its path. This covers all four owning scripts and every shard, through the same workflow input. Every file must pass. A file that fits no kind fails here, before anything moves, and is fixed in PR-A: either its fixture changes or the kind's rule does, and the design is updated to match.

This gate tests the rule "every existing file passes under its assigned kind" directly. Reviews found cases of it twice, by reading code; the gate finds them all, by running. The derived kinds are then what the guard enforces in PR-B, so a file fails there only if its behaviour changed since the gate.

The recording and assigned-kind modes turn the normal rules off while their variables are set. PR-C removes them, and the workflow inputs, with the other one-off tooling.

### Moving the files

As BI-041 did, a reviewed table and a one-off script do the move. Both are deleted in the wrap PR.

1. **`tooling/test-placement/intake-classification.json`** has one row per file: old path, new kind and new path, with the rule (1, 2 or 3) and, for rule 1, the subject file.
   - The kind comes from the recording; the location from imports and names, corrected by hand.
   - The classification fixes go in it:
     - #674's `shared-vm-terminal` is functional, because its fixture starts `openssl`, and so is correctly placed by the new definition;
     - #657's test is unit;
     - #740's policy cases are split out before the move.

     #658's split is in media-decoder, in that package's existing layout.
2. **`tooling/test-placement/intake-move.cjs`:**
   - runs `git mv` for each row;
   - rewrites relative `support/` and `fixtures/` imports to `#test/`, except in the VM smoke files;
   - recomputes every other path a file builds from its own location, so it names the same target from the new place. These are `new URL('…', import.meta.url)`, `resolve`/`join` on `import.meta.dirname` or `__dirname`, and their equivalents; 62 test files have one today, such as `concurrent-relay-turns`' paths to `tooling/deployment/bridge/relay.mjs`. Any such expression it cannot resolve statically, because its path is not a literal, is listed and fixed by hand;
   - switches the package scripts to the name patterns, so its dry run is a full rehearsal of PR-B;
   - rewrites every reference to a moved path in non-archived files: code, scripts, docs and active OpenSpec changes, the BI-052 plan included.
   - Archived changes keep their historical paths.
3. **The move PR is rename-only plus those rewrites.** It merges on the day it is green, and its body lists the old-to-new mapping.

### Budgets and the impact tool

- **One deadline for every script.** Today only the fast scripts pass `--test-timeout=60000`, which bounds every case and hook. A test leaving the fast tier would lose that bound, so every intake script now passes the same flag. PR-A adds it to the PostgreSQL and process scripts, so PR-A's full-tier CI shows any existing case or hook that needs longer. Each one gets an explicit `timeout` option in PR-A. A test's deadline then no longer depends on its script.
  - **Every other runner of intake test files states its deadline,** because a file that changes runner must not lose a default its old runner gave it. A search for `--test` invocations outside the package scripts found these runners:
    - Deep's named matrix (`deep.yml`) gets a per-entry `timeout`. Entries moved from Deep's fast run carry 60 s. The existing PostgreSQL harness entries keep none, because their deep-profile runs never had one.
    - `run-media-pg.cjs` passes 60 s, matching the PostgreSQL and process scripts, whose files it runs.
    - `smoke.sh`, `live-tools.sh` and `host-decoder-contention` keep their own outer watchdogs. The VM files they run never had the fast default.
  - A tooling test finds every runner the same way and fails on any runner missing from this list, so a new runner states its deadline.
- **Budgets.** `report.cjs` reads an intake file's kind from its suffix.
  - The unit file budget (2.6 s, enforced) is shared with the other packages, so it does not change. Intake unit files over it, such as former local integration files, go in `allow.json` with an issue.
  - The enforced elapsed gate for `intake-server test:unit` (57 s, `budgets.json:20`) times the whole command, which now runs only plain unit files. Task 4 remeasures it the same way.
  - A file still over a budget goes in `allow.json` with an issue. Speed findings do not block.
- **The impact tool** matches `${stem}.test.` and `${stem}.*.test.` names, so `repository.integration.test.ts` is found as `repository.ts`'s test without relying on the import graph.

### Every reader of test paths and names

Found by two searches over every file outside archives and Markdown:

- for the intake layout (`tests/{unit,…}`, `tests/*/local`, tier directory names) and the `#/` specifier;
- for code that parses the test scripts' contents rather than their names (`check.cjs`, `test-scripts.test.mjs`, `test_ci_paths.py`, `run-media-pg.cjs`).

Each reader, its update and the task that makes it:

| Reader | What it reads | Update | Task |
| --- | --- | --- | --- |
| `intake-server/package.json` scripts | Directory globs | Name patterns; the guard on every script | 1, 4 |
| Root `lint:tests` (`package.json:53`) | ESLint over `{…}/tests/{unit,policy}/**` | Adds `intake-server/{src,tests}/**/*.test.ts`; other packages unchanged | 4 |
| `tooling/test-placement/check.cjs` | Kind and tier from directories; script tokens starting `tests/`; its own glob matcher; `#/` resolver | Kinds from names; Node's glob engine; `#test/` resolved | 1, 2 |
| `tooling/test-placement/guard.mjs`, `coverage.cjs`, `allow.cjs` | The `tests/(unit\|policy)/` path rule | Modes from names; recording mode | 1 |
| `tooling/test-placement/eslint.mjs` | Unit and policy directories; the `pg` ban, shared with the frontend | Name-based globs; the `pg` ban dropped for the intake server only | 1 |
| `eslint.config.mjs` | `packageSources` includes `src/**` | Excludes `src/**/*.test.ts`; `#test/` refused in source | 2 |
| `tooling/test-budgets/report.cjs`, `budgets.json`, `allow.json` | Kind from path; keys by path | Kind from name; remeasured budgets; keys rewritten by the move | 2, 4 |
| `tooling/impact-analysis/report.cjs`, `graph.cjs` | `${stem}.test.` names; `#/` | `${stem}.*.test.`; `#test/` | 2 |
| `knip.json` | Intake entries | `src/**/*.test.ts` | 2 |
| `tooling/deployment/images/app.Dockerfile.dockerignore` | `!intake-server/src/**` | Excludes `src/**/*.test.ts` | 2 |
| `.github/workflows/deep.yml` | Three named PostgreSQL files; the fast script | Paths rewritten; every seeded harness that leaves the fast suite is added to its named list | 4 |
| `.github/workflows/tier-baseline.yml` | The tier scripts | The recording input | 3 |
| `intake-server/scripts/run-media-pg.cjs` | `tests/<kind>/<tier>/` walk; `all-pg` is every file in a `pg` directory | Both helper suites follow the kinds and stay disjoint. `all-pg` is the integration files plus a named list of the files that leave the PostgreSQL tier for another kind (such as `operations`, whose dump and restore case runs `docker exec`). `all-process` is the functional and serial files minus that list, serial last. The move script writes the list from the table. A file may join a suite (`child-differential` joins `all-process`) or move between them. A test checks that the two suites together cover every file of the pre-move `all-pg` and `all-process` mapped through the move, so no file is dropped, and that they share no file | 4 |
| `intake-server/tests/qualification/host-decoder-contention.ts` | Two test paths, the second resolved inside `OTHER_CHECKOUT`, which may predate the move | Each run finds its file inside its own checkout by stem (`inbox`, `media-executor`), accepting the old and new names and requiring exactly one match, so either checkout may be on either layout. Covered by a fixture with one pre-move and one post-move checkout | 4 |
| `tooling/deployment/tests/dispatch/smoke.sh`, `live-tools.sh`, deployment README | Smoke file paths | Rewritten by the move | 4 |
| `tooling/tests/test-placement.test.mjs`, `test-budgets.test.mjs`, `impact-analysis.test.cjs` | Fixtures at old paths | Cases for both layouts, then names only | 1, 2, 5 |
| `tooling/tests/test-scripts.test.mjs` | Fixture paths; `scriptGlobs()` reading only quoted `tests/` tokens; `collected()` appending TAP through `scriptRunnerArguments()`; and `intakeTier()` walking the real checkout by directory for the `all-pg` and `all-process` assertions | `scriptGlobs()` reads both roots; `collected()` replaces the reporter group as `runControl()` does; the real tree is enumerated by suffix in both roots, independently of `run-media-pg.cjs`, serial files still last | 1, 4, 5 |
| `.github/scripts/test_shard_rollups.py` | Counts four `--test-reporter=junit` flags in the intake package | Unchanged: JUnit stays conditional on the same four scripts | none |
| `.github/scripts/test_ci_paths.py` | `audit_inventory` expands the real `test:policy` script with `Path.glob`; `REQUIRED_AUDITS` names three audit files by old path | The two-glob form needs no brace expansion; the negative fixture globs follow the moved audits and the required paths are rewritten by the move, and the negative case (dropping an audit fails) is kept | 4 |
| Active OpenSpec changes, guides, `docs/tech-debt.md` | Paths in prose | Rewritten by the move | 4 |

A search finds readers by their text, so it can miss one. The table is backed by a gate that runs them: PR-A's dry run rehearses PR-B on a scratch copy of the tree (the move, the rewrites and the script switch), then runs the selected move checks listed below. The other dedicated CI checks, such as `test:readability`, `test:unused` and `test:formatting`, and the database and process tiers, run in PR-B's CI. That means `pnpm test`, `pnpm test:tooling`, `pnpm test:deployment`, `pnpm lint`, `pnpm typecheck`, `pnpm test:openspec`, and `python3 -m unittest discover -s .github/scripts -p 'test_*.py'` as `ci.yml` runs it. A reader left on the old layout, including a test that walks the real checkout, fails there. Readers that only a PostgreSQL or process test exercises, such as a path a process test hands to a child, are gated by PR-B's own CI, which runs every tier from the final paths before the PR merges.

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
| Every test still runs, once, with the same outcome | Before and after the move PR and the wrap PR, collect each test's name, file, type and outcome from Node's test events through an inventory reporter added in PR-A. JUnit is not used for this, because it reports a parent test that fails after a passing `t.test()` child as a suite with no failure across the four owning scripts (`test`, `test:pg`, `test:process:parallel`, `test:process:serial`), summing the PostgreSQL and process shards, under one `TEST_PROFILE`, all on Ubuntu. Before relying on the comparison, two runs of PR-A's base show, from their JUnit names because that commit has no inventory reporter, which case names differ between runs, such as the `transport` subtests that put assigned port numbers in their names. PR-A renames them, and two runs of PR-A's head must then give equal inventories. Every later comparison is between commits that have the reporter. Every report, the fast one included, comes with a manifest of the SHA it measured, and the comparison refuses a report whose manifest does not name the expected SHA. The multiset keyed by (file through the rename and split map, name chain without the new outer `describe`) must be identical. Each file is collected by exactly one owning script, the one its suffix names. `test:policy` and `test:unit` are checked separately, as disjoint policy and plain unit file sets whose union equals `test`. | The fast scripts through the fast job `tier-baseline.yml` dispatches for each exact SHA, never a pull request's own run, which checks out a merge ref; PostgreSQL and process scripts through `tier-baseline.yml` dispatched for the exact base and head, with every shard manifest naming its SHA. Cases whose outcome depends on the platform, such as the macOS ACL cases in `inventory-credential`, are compared again on macOS by running their files at both SHAs |
| Seeded harnesses run the same cases | Executed tuples under `TEST_PROFILE=ci` equal the base, and every harness Deep ran before still runs in Deep under `TEST_PROFILE=deep` | Harness logs; `deep.yml` |
| The kinds match behaviour | The recording's derived kinds equal the table's. On PR-A's head, every file passes all four owning scripts with the guard enforcing its assigned kind. On PR-B's head, the guard passes every file by name. | Recording and assigned-kind artifacts; CI |
| Every reader accepts the new layout | Task 3.4's selected move checks pass on PR-A's dry-run moved tree, and PR-B's CI runs the remaining checks and every tier | Every reader those checks exercise; the table for the rest |
| The guard enforces each kind | `tooling/tests/test-placement.test.mjs` cases with valid controls: a unit write under the temporary directory passes and one outside fails; a connect to the test's own TCP or Unix-socket server passes, and one to a loopback port it did not bind fails; an integration spawn fails; a functional file with no process fails, and one whose cases all skip passes. Each new rule is first seen failing against the old guard (RED). | Guard behaviour on fixture files |
| The check reads names | Check cases for each kind's script, `uncollected-test` in `src`, the old layout refused in the intake server and accepted in contracts, and the support-reach rules | Static rules on fixtures and on the moved tree |
| Tests stay out of the image | A tooling test applies the ignore file to a sample tree and finds no `*.test.ts` under `intake-server/src`; a build of the app image lists none | Docker's ignore semantics, and one real image build |
| `describe()` is enforced | Reporter fixture files: a top-level `test()`, one registered through a dynamic import, and one registered by a support helper called at top level each fail the run; a file whose cases all sit in a `describe()`, including one built in a loop, passes. Lint fixture cases: a top-level `test()`, `test.test()`, an alias, a renamed, default or namespace import, a dynamic import and a `require()` fail; a `test()` in a loop inside a `describe()` and `t.test()` pass | What Node ran, through the reporter on every intake script; the lint rule for editor feedback |
| Source scans still see source | Each scan asserts a non-empty file list without `*.test.ts` | The three scanning tests |
| References resolve | A search for every old intake test path in non-archived files finds none; Markdown link checks pass | Docs and scripts |

Commands per PR: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm lint:tests`, `pnpm test:tooling`, `pnpm test:policy`. Locally, only the PostgreSQL and process files a PR changes beyond renames; the full tiers run in CI.

## Migration, rollout and recovery

No runtime migration. Order:

1. **Rules and tooling (PR-A).** The guard and check accept both layouts during the change, the guard loads in every script and has its recording mode, and the scripts' selections are unchanged. The `#test/` alias, the ignore and lint exclusions, budgets, the impact tool, the recording, the classification table, the move script, the wrap codemod and the #740 and #658 splits.
2. **The move (PR-B).** Rename-only plus rewrites, the scripts switched to name patterns, and the guides rewritten for the new layout. The check stops accepting the old intake layout.
3. **The wrap (PR-C).** Every file wrapped, the `describe()` rule enforced, the one-off scripts and table deleted, and the old-layout support removed from the guard, check and budgets for the intake server.

Each PR can be reverted on its own until the next merges. A revert of PR-B restores the old paths with Git's rename detection.

## Risks and open decisions

- **Classification judgement.** The kind comes from recorded behaviour, so it is not a judgement except for files with skipped cases, which the table flags. Choosing between rules 1 and 2 stays a reviewed call per file. After the move, the guard catches a test that does more than its kind allows, and the functional-without-process rule catches the other direction for functional files. A new integration test that could be unit is not caught; review reads it.
- **Lost fast-suite coverage.** Process-starting tests leave the every-save suite. CI still runs them on every intake PR.
- **Open branches.** Two open PRs touch intake tests today: #793 (2 files) and #576 (18 files). Each needs a merge of `main` after PR-B and PR-C; the move PR's mapping table and `-Xignore-all-space` cover it.
- **BI-052.** If it starts before PR-B merges, this change pauses and regenerates its table on BI-052's result.
- No decision needs Mitch.
