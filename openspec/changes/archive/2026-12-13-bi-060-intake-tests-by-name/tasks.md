# Implementation and delivery tasks

## Plan context

- [Proposal](proposal.md) and [design assessment](design.md). The reuse recommendation is to keep Node's test runner and select files by extglob on their names, with no new dependency.
- No delta specs: the change declares `skip_specs: true`, because it changes test layout and tooling, not product behaviour.
- Change name: `bi-060-intake-tests-by-name`. Every branch and commit or PR subject includes it.
- Linked item: BI-060 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md), which owns its status.
- Fixes #674, #657, #740, #658 and #798. Each PR closes only the issues it finishes, because CI refuses a closing reference while that issue's `TODO` remains:
  - PR-A says `Fixes #740` and `Fixes #658`, and `Related: #674, #657, #798`.
  - PR-B says `Fixes #674`, `Fixes #657` and `Fixes #798`.
  - PR-C and PR-Z use `Related:` only.
  - Before adding a closing reference, run `pnpm test:known-issues` and search every tracked file for the issue's marker, the plan's own files included. Plans and notes name a marker in words ("the #657 TODO marker"), never in its literal form, because both checks count a literal marker in any file.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing the work, and stage the `tasks.md` update in the same commit. Leave incomplete actions, and parents with unfinished subtasks, unchecked. Review, publication, CI and merge actions stay pending until they happen. The one later correction allowed is in the PR-Z sync-and-archive PR, which checks lines whose actions were done but left unticked.

## Task map and dependencies

| Task                                     | Type                   | Prerequisites                                 | Acceptance                                                                                                        |
| ---------------------------------------- | ---------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1. Placement by name                     | Tooling                | None                                          | Design: the kinds; names and selection; the guard and check by kind. Verification: guard, check and script rows   |
| 2. Tests in `src` and the `#test/` alias | Tooling, configuration | None                                          | Design: tests in `src`; the `#test/` alias; budgets and the impact tool. Verification: image and source-scan rows |
| 3. Classification and move tooling       | Tooling, test-only     | Tasks 1 and 2 for the rules the table follows | Design: location rules; moving the files; the classification fixes. Verification: name multisets                  |
| 4. The move                              | Test-only, docs        | Tasks 1–3 merged                              | Design: moving the files; names and selection. Verification: name multisets, references, budgets                  |
| 5. Every test inside a `describe()`      | Test-only, tooling     | Task 4 merged                                 | Design: every test inside a `describe()`. Verification: name multisets, ESLint rule                               |
| 6. Sync and archive                      | Docs                   | Tasks 1–5 merged                              | No unchecked box; overlap check; strict validation                                                                |

Tasks 1 and 2 are independent of each other. Task 3 builds on both.

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                                                                                                                            | Task/checklist coverage | Why this boundary is sensible                                                                           | Prerequisites and merge order             | Base, branch and subject                                                                                          | Verification and merge gates                                                                                                                                                                                                         |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | The guard, check, ESLint, budgets and impact tool understand kind suffixes alongside the old layout; the `#test/` alias, image ignore, lint exclusions and source-scan filters exist; the reviewed classification table, move script and wrap codemod; the #740 and #658 splits. No test file moves. | 1, 2, 3                 | Everything the move relies on, reviewable as tooling before any rename, so the move PR stays mechanical | None                                      | `main`, `test/intake-tests-by-name-rules`, `test(intake-tests-by-name): select intake tests by name`              | Tooling tests with RED evidence; `pnpm test`, `pnpm lint`, `pnpm lint:tests`, `pnpm typecheck`, `pnpm test:tooling`; the table reviewed; independent review; CI green                                                                |
| PR-B   | Every intake test renamed and moved by the table, imports and references rewritten, scripts switched to name patterns, the guides rewritten, budgets remeasured, the old intake layout refused                                                                                                       | 4                       | A rename-only diff keeps Git's rename detection and a mechanical review                                 | PR-A merged; merge on the day it is green | `main`, `test/intake-tests-by-name-move`, `test(intake-tests-by-name): move intake tests next to their code`      | Name multisets identical across the four owning scripts, all through `tier-baseline.yml` at the exact base and head, with `test:unit` and `test:policy` checked as projections; no old path referenced; independent review; CI green |
| PR-C   | Every file wrapped in a `describe()`, the rule enforced, the one-off scripts and table deleted, old-layout support removed for the intake server                                                                                                                                                     | 5                       | The reindent is separate from the renames, so neither breaks rename detection                           | PR-B merged                               | `main`, `test/intake-tests-by-name-describe`, `test(intake-tests-by-name): group every intake test in a describe` | Name multisets identical modulo the outer `describe()`; suite reporter fixtures through the real scripts; lint fixtures for editor feedback; independent review; CI green                                                            |
| PR-Z   | Reconcile tasks, record final open items, archive, update the index                                                                                                                                                                                                                                  | 6                       | Closes the change once its work has merged                                                              | PR-A, PR-B and PR-C merged                | `main`, `docs/intake-tests-by-name-archive`, `docs(intake-tests-by-name): sync specs and archive`                 | Overlap check; strict validation; no unchecked box in the archived `tasks.md`; review; CI green                                                                                                                                      |

## 1. Placement by name

- PR delivery: PR-A.

- Outcome: The placement guard, the static check, the ESLint unit ban and the test scripts' expectations know the new kinds by suffix. They also accept the old layout until PR-B. Each kind's limits are enforced as the design's table sets out.

- Scope and approach:
  - `tooling/test-placement/guard.mjs` and `coverage.cjs`: modes chosen from the file name for the intake server. Unit and policy get the temporary-directory write allowance and may connect only to servers they bound themselves (loopback TCP or a Unix socket under the temporary directory), with `localhost` lookups allowed. A recording mode (`INTAKE_TEST_CAPABILITY_LOG`) blocks nothing and writes each file's capability use, and an assigned-kind mode (`INTAKE_TEST_KIND_TABLE`) holds each file to the kind the table gives it, whatever its path. File-backed SQLite is allowed under the temporary directory. Integration blocks only process capabilities. Functional records child-process and worker starts and fails a file that ran a test without starting either. Old-layout files keep today's directory rule until PR-C.
  - `intake-server/package.json`: `test:pg`, `test:process:parallel` and `test:process:serial` load the guard with `--import`.
  - `check.cjs`: kind from suffix for the intake server, in `src/` and `tests/`; `TIER_SCRIPTS` and `collectedPatterns` read the new patterns, including `src/` tokens, matched with Node's `path.matchesGlob` instead of the hand-written matcher; support-reach rules per kind; layout chosen per package.
  - `eslint.mjs`: the unit import ban by name, without its `pg` entry.
  - `tooling/tests/test-scripts.test.mjs`: expectations for name patterns.

- Prerequisites: None.

- Acceptance: [The kinds](design.md#the-kinds-are-what-a-test-needs-to-run), [names and selection](design.md#names-and-selection), [the guard and check by kind](design.md#the-guard-and-check-by-kind).

- TDD approach: each new rule is tooling behaviour. A fixture case is written first and seen failing against the current guard or check (RED), then implemented (GREEN). Each refusal has a valid control next to it.

- Verification: `pnpm test:tooling`, `pnpm lint:tests` on the real tree (unchanged layout still passes), `pnpm test`.

- Risks and decisions: Resolving `os.tmpdir()` symlinks (macOS `/var` and `/private/var`) before comparing paths; tested on both forms.

- [x] 1.1 Confirm on the current `main` that `tsx --test` passes extglob patterns through unchanged: run the `test` script's two patterns over a scratch tree under `tsx`, and record that exactly the plain and `.policy.test.ts` files ran.

- [x] 1.2 RED: add guard fixture cases and see them fail against the current guard.
  - [x] 1.2.1 A unit file writing under `os.tmpdir()`, or opening a SQLite file there, passes (fails today); a unit file writing or opening a SQLite file in the package fails.
  - [x] 1.2.2 A unit file that starts a server on `127.0.0.1`, `::1`, `localhost` or a Unix socket under `os.tmpdir()` and connects to it passes (fails today). One connecting to a loopback port or socket it did not bind fails, as does one connecting to a non-loopback address, one binding a socket outside the temporary directory, and a `dns.lookup` of any name but `localhost`.
  - [x] 1.2.6 With `INTAKE_TEST_CAPABILITY_LOG` set, a file that spawns, binds, connects elsewhere and writes outside the temporary directory passes, and its record lists each of those and its run and skipped case counts.
  - [x] 1.2.7 With `INTAKE_TEST_KIND_TABLE` set, an old-layout file is held to the kind the table gives it: a file in `tests/integration/local/` assigned unit fails when it spawns, and one assigned functional fails when it starts nothing.
  - [x] 1.2.3 An integration file spawning a child fails; one opening a PostgreSQL connection and writing a file passes.
  - [x] 1.2.8 A well-formed `test-placement-allow: process` directive in an intake integration file does not let it spawn: the guard still fails the file and the check reports the directive. The same directive in a contracts fixture still works. The existing directive fixtures in `test-placement.test.mjs` (`allowed-write`, `split-allow` and the quoted case) move to a non-intake fixture tree, so they keep testing the directive.
  - [x] 1.2.4 A functional file that runs a test and starts no process fails; one whose tests all skip passes; one that spawns passes, and so does one that starts only a worker.
  - [x] 1.2.5 With the guard loaded, a `--test-global-setup` that spawns a process still runs, and an old-layout `tests/system/process/` file that spawns still passes.

- [x] 1.3 GREEN: implement the guard modes and allowances, and add the guard to the PostgreSQL and process scripts, and `--test-timeout=60000` to them and `test:policy`, with a test that all six test-selecting scripts pass it. Each existing case or hook that PR-A's full-tier CI shows needing longer gets an explicit `timeout` option. A stalled `before()` hook fixture and a stalled case fixture each fail at the deadline through `test:process:parallel`. The directive keeps working in other packages and is refused for intake test files (task 1.2.8).

- [x] 1.4 RED then GREEN for the check: suffix kinds in `src/` and `tests/`, `uncollected-test` and `wrong-tier-script` against name patterns, per-kind support reach, and the old layout still accepted for contracts. One sample tree (a plain, policy, integration, functional and serial file in each of `src/` and `tests/`) is run through the check's collector and through `node --test` with each script's patterns, and both collect the same files.

- [x] 1.5 Update the ESLint unit ban to name-based globs and drop its `pg` entry for the intake server only, with fixture cases for a `src/` unit file and a `tests/` policy file, an intake unit file importing `pg` that lint accepts, and the existing frontend case, a unit file importing `pg`, still refused.

- [x] 1.6 Update `test-scripts.test.mjs` so it accepts either the directory patterns or the name patterns, and add cases for the name patterns.

- [x] 1.7 Run `pnpm test:tooling`, `pnpm lint:tests`, `pnpm test` and `pnpm typecheck`; record the results in the PR body.

## 2. Tests in `src` and the `#test/` alias

- PR delivery: PR-A.

- Outcome: A test file can live in `src` without shipping, being linted as source, being reported unused or being read by a source scan. Tests can import support and fixtures through `#test/`. Budgets and the impact tool read kinds and subjects from names.

- Scope and approach:
  - `intake-server/package.json`: `"#test/*": "./tests/*"`.
  - `tooling/deployment/images/app.Dockerfile.dockerignore`: exclude `intake-server/src/**/*.test.ts`.
  - `eslint.config.mjs`: exclude `src/**/*.test.ts` from the readability and typed rules; refuse `#test/` in non-test `src` files except `src/dev/fake-main.ts`.
  - `knip.json`: add `src/**/*.test.ts` to the intake entries.
  - The source scans in `session-failures`, `event-kinds` and `event-log` skip `*.test.ts`.
  - `tooling/test-budgets/report.cjs`: intake kind from the suffix, with the directory form kept until PR-C.
  - `tooling/impact-analysis/report.cjs`: match `${stem}.*.test.` names; `graph.cjs` resolves `#test/`.
  - `tooling/test-placement/check.cjs`: its import resolver (`check.cjs:372–390`) resolves `#test/` through the package's import map, so support reach still follows aliased imports.
  - `CODE_GUIDELINES.md` import paths: tests import support and fixtures through `#test/`.

- Prerequisites: None.

- Acceptance: [Tests in `src` stay out](design.md#tests-in-src-stay-out-of-the-image-and-the-source-tools), [the `#test/` alias](design.md#a-test-alias-for-support-and-fixtures), [budgets and the impact tool](design.md#budgets-and-the-impact-tool).

- TDD approach: the ignore rule, the lint rules, the budget kind and the impact match each get a tooling test seen failing first (RED). For example, a sample tree's `src/a.test.ts` is found in the image list before the ignore line is added. The scan filters are shown by a scratch `src/x.test.ts` the scan would have read.

- Verification: `pnpm test:tooling`, `pnpm lint`, `pnpm lint:unused`, `pnpm test:policy`, and one local build of the app image listing no `*.test.ts` under `intake-server/src`.

- Risks and decisions: knip and TypeScript resolving `#test/`: both read `package.json` `imports`; confirmed with one converted import in the PR.

- [x] 2.1 Add the `#test/` alias and convert one support import, to show that `tsx`, `tsc` and knip resolve it.

- [x] 2.2 RED then GREEN: the image ignore rule, with a tooling test over a sample tree; build the app image once and record that no test file is in it.

- [x] 2.3 RED then GREEN: the ESLint exclusion of `src/**/*.test.ts` from source rules, and the `#test/` import refusal in non-test `src`, with fixture cases and the `fake-main.ts` exception.

- [x] 2.4 Add `src/**/*.test.ts` to knip's intake entries.

- [x] 2.5 RED then GREEN: the three source scans skip `*.test.ts`, each still asserting a non-empty file list.

- [x] 2.6 RED then GREEN: `report.cjs` reads the intake kind from the suffix (a `src/x.integration.test.ts` row is `integration`, not `unclassified`); `test-budgets.test.mjs` updated.

- [x] 2.7 RED then GREEN: the impact tool lists `x.integration.test.ts` for `x.ts`, and follows a `#test/` import in its graph; `impact-analysis.test.cjs` updated.

- [x] 2.10 RED then GREEN: the check's resolver follows `#test/`. An integration fixture that reaches database support only through `#test/support/…` passes `pg-without-db`, and a unit fixture that reaches database or process support only through the alias is refused, from both `src/` and `tests/`.

- [x] 2.8 Update the import-path rule in `CODE_GUIDELINES.md`, with its two exceptions: support and fixture modules, and the VM smoke files.

- [x] 2.9 Run `pnpm test:tooling`, `pnpm lint`, `pnpm test:policy` and `pnpm test`; record the results.

## 3. Classification and move tooling

- PR delivery: PR-A.

- Outcome: A reviewed table gives every intake test file its new kind, taken from what the file did when it ran, and its new path. A script can apply it, and a codemod can wrap every file in a `describe()`. The two classification splits are done in place.

- Scope and approach:
  - `.github/workflows/tier-baseline.yml` and `intake-database.yml`: an input on the first, passed through the second's `workflow_call` inputs, that sets `INTAKE_TEST_CAPABILITY_LOG` (or `INTAKE_TEST_KIND_TABLE`) for each shard, with each shard's records in its artifact; and an option that also runs the intake fast job on Ubuntu for the requested SHA. Every baseline comparison in tasks 4 and 5 uses it at both SHAs. The fast job takes the same `ref` input as the database workflow, checks it out, and uploads a manifest of `git rev-parse HEAD` beside its JUnit. `tier_baseline.py` checks that manifest with the shard manifests, with a case where the workflow ref and the measured SHA differ.
  - `tooling/test-placement/inventory-reporter.mjs`: a reporter each intake script adds when `INTAKE_TEST_INVENTORY` is set, as it adds JUnit when `INTAKE_TEST_JUNIT` is set, and which the baseline dispatch sets. It writes each test event's file, name chain, type (suite or case) and outcome as JSON lines. The case comparison reads it instead of JUnit, which reports a parent that fails after a passing child as a suite with no failure. A fixture with a passing child and a failing parent checks it. PR-C's suite check reuses the module. `tier_baseline.py` requires an inventory beside each SHA-checked manifest for a SHA whose scripts read `INTAKE_TEST_INVENTORY`. For an older SHA it records JUnit only and refuses to treat that as an inventory, with a control that measures a checkout without the reporter.
  - `tooling/test-placement/intake-classification.json`: the kind derived from the recording as the design sets out, the location from each file's `#/` imports and name, then the location corrected by hand. Each row: old path, kind, new path, rule (1, 2 or 3), subject file for rule 1, the recorded evidence for its kind, and any review flag.
  - `tooling/test-placement/intake-move.cjs`: `git mv`; relative `support/` and `fixtures/` imports to `#test/`, except in the VM smoke files; every other path a file computes from its own location (`new URL('…', import.meta.url)`, `import.meta.dirname`, `__dirname`) recomputed to the same target from the new place, and any it cannot resolve statically listed for a hand fix; the package scripts switched to name patterns; every reference to a moved path in non-archived files rewritten.
  - `tooling/test-placement/intake-wrap.cjs`: wraps each file's statements after its imports in `describe('<subject>', () => { … })`, using the TypeScript compiler API. It lists the files it cannot wrap safely: those with a top-level `await`, an `export` or a local `describe`.
  - The splits:
    - \#740: `event-log`'s two source-text guards move to a policy file.
    - \#658: the media-decoder logo matcher's asset audit moves to `media-decoder/tests/policy/local/`.
  - `fourth-effects-sequence`'s local `describe` function is renamed.

- Prerequisites: tasks 1 and 2. The recording needs task 1's recording mode and the move script needs task 2's alias. They can be developed together in PR-A, with the recording run on PR-A's head.

- Acceptance: [Location rules](design.md#location-rules), [moving the files](design.md#moving-the-files).

- TDD approach:
  - The scripts are one-off tooling. Each gets tests on a scratch tree: a moved file's imports resolve, a reference is rewritten, a wrapped file runs the same cases, and a refused file is listed.
  - The splits keep every case: the case-name multiset across the old and new files is unchanged.

- Verification: the scripts' tests; a dry run of the move and the wrap on a scratch copy of the tree passes `pnpm test`, `pnpm lint:tests` and `pnpm typecheck`. The table is reviewed row by row in the PR.

- Risks and decisions:
  - Rule 1 against rule 2 is judgement, so the table records the subject so review can check it.
  - A file whose kind changes in either direction is flagged in the table for review, and so is any file with skipped cases.
  - \#674's `shared-vm-terminal` is functional (its fixture starts `openssl`), and #657's test is unit.

- [x] 3.1 Record every intake test file's capability use on PR-A's head: the fast suite locally, and `test:pg` and both process scripts through `tier-baseline.yml` with the recording input. Check every file has exactly one record.

- [x] 3.2 Generate the table: the kind from the records, and the location from imports and names. Then review it by hand.
  - [x] 3.2.1 Each flagged file is resolved. A file with skipped cases has its kind confirmed from the code. A would-be unit file writing outside the temporary directory is changed in PR-A to write under it, before the fit run in task 3.7. A connection to anything but the test database is explained or the file is fixed.
  - [x] 3.2.2 Each PostgreSQL test the recording shows starting the host decoder only as setup is left functional, or noted to switch to pre-decoded fixtures. The `inbox` and `media-executor` cases that `host-decoder-contention` runs keep their real decodes, because that command needs both to reach the decoder.
  - [x] 3.2.3 Every file `smoke.sh` and `live-tools.sh` name (the `shared-vm-*` files and `session-worker`) stays under `tests/agents/`.
  - [x] 3.2.4 Rule 1 subjects and rule 2 areas are recorded.

- [x] 3.3 Split #740's and #658's policy cases into policy files, and rename `fourth-effects-sequence`'s local `describe`. Check that the case-name multiset is unchanged. Remove the #658 TODO marker from `logo-match.test.ts` with the split, and reword the archived BI-041 notes' prose quote of that marker (it counts as a marker in both known-issue checks).

- [x] 3.4 Write `intake-move.cjs` with tests on a scratch tree, and dry-run it on a copy of the real tree. The dry run is a rehearsal of PR-B: the script also switches the package scripts, as it will there. On the result, run the selected move checks: `pnpm test`, `pnpm test:tooling`, `pnpm test:deployment`, `pnpm lint`, `pnpm typecheck`, `pnpm test:openspec` and `python3 -m unittest discover -s .github/scripts -p 'test_*.py'`. The other dedicated CI checks and the database and process tiers run in PR-B's CI. Each reader that fails is added to the design's reader table and fixed in PR-B's scope.

- [x] 3.5 Write `intake-wrap.cjs` with tests on a scratch tree, and dry-run it after the dry-run move. It lists the files it refuses, and each of those is wrapped by hand in the dry run. It also rewrites default `node:test` imports to unrenamed named imports.

- [x] 3.6 Record the table's summary (counts per old and new kind, files whose kind changed) in the PR body.

- [x] 3.7 Prove the fit: on PR-A's head, run the fast suite locally and `test:pg` and both process scripts through `tier-baseline.yml`, with `INTAKE_TEST_KIND_TABLE` set to the table. Every file passes under its assigned kind. Fix each failure in PR-A, by changing the fixture or the kind's rule, and update the design to match.

- [x] 3.8 Check the comparison is stable. Two independent `tier-baseline.yml` dispatches of PR-A's base SHA, which predates the inventory reporter, show from their JUnit names which case names differ between runs, such as the `transport` subtests that name their assigned ports. Rename each in PR-A by role (`bound port`, `different port`), keeping the numbers in the assertions. Then two independent dispatches of PR-A's head SHA must give equal inventories.

## 4. The move

- PR delivery: PR-B.

- Outcome: Every intake test sits where the location rules put it, named by its kind. The scripts select by name and the guides describe the new layout. The old intake layout is refused.

- Scope and approach:
  - Run `intake-move.cjs`.
  - Switch the six scripts to the design's patterns, and update `run-media-pg.cjs`, `host-decoder-contention.ts` (each run finds its file in its own checkout by stem, with a fixture of one pre-move and one post-move checkout), `smoke.sh`, `live-tools.sh` and the deployment README.
  - Rewrite `intake-server/TESTING.md` (layout, kinds, tiers) and the root `TESTING.md` (the intake server's kinds and the guard's allowances).
  - Root `lint:tests` passes `intake-server/{src,tests}/**/*.test.ts` to ESLint in place of the intake server's old directories.
  - `deep.yml`: its named files rewritten, and every seeded harness that leaves the fast suite (such as `child-differential`, which starts real children) added to its named list under `TEST_PROFILE=deep`.
  - Remeasure the unit file budget and the `test:unit` elapsed gate from the CI speed artifact of the reclassified set, and add `allow.json` entries for files over budget, each with an issue.
  - The check refuses the intake server's old layout.
  - BI-052's plan paths are rewritten with the other active changes, and its standard owner move step widens from unit tests to every colocated kind.

- Prerequisites: PR-A merged.

- Acceptance: [Moving the files](design.md#moving-the-files), [names and selection](design.md#names-and-selection), the verification table's first, second and last rows.

- TDD approach: a move preserves behaviour, so verification is by comparison rather than a new failing test. The before and after name multisets, keyed through the rename map, must be identical, and each file must be collected by exactly its kind's script.

- Verification:
  - `pnpm test`, `pnpm lint:tests`, `pnpm typecheck` and `pnpm lint`, plus the PostgreSQL and process files whose content changed beyond renames.
  - `tier-baseline.yml` dispatched at the exact base and head, with every shard manifest naming its SHA.
  - A search finds no old intake test path outside archives.

- Risks and decisions: open PRs #793 and #576 touch intake tests; the PR body's mapping table tells their authors where files went. Merge on the day it is green.

- [x] 4.1 Run the move script on the current `main`. Regenerate the table first if `main` gained or lost test files since PR-A, and review the difference.

- [x] 4.2 Switch the scripts and every reader in the design's table, including `test-scripts.test.mjs`'s real-tree `all-pg` and `all-process` assertions (enumerated by suffix in both roots, serial last) and `test_ci_paths.py`'s required audits. `run-media-pg.cjs`'s suites follow the kinds and stay disjoint: `all-pg` is the integration files plus the generated list of files that moved from the PostgreSQL tier to another kind, and `all-process` is the functional and serial files minus that list, serial last. A test checks that together they cover every file of the two pre-move suites mapped through the move, and that they share no file. Rewrite every fixed `--test-name-pattern` (six in `smoke.sh`, two in `host-decoder-contention`) to the design's `^(?:.+ )?<case>$` form, and add the selector test: each selects exactly the case its caller expects (for `smoke.sh`, the name its `passed()` check reads), in its target file and in a wrapped copy of it. Extend `host-decoder-contention`'s mixed-checkout fixture to run its selectors against a wrapped and an unwrapped file. Update `run-media-pg.cjs`'s usage text to say a pattern matches the whole name chain.

- [x] 4.3 Rewrite the testing guides for the new layout and kinds.

- [x] 4.4 Keep the shared unit file budget, and add `allow.json` entries, each with an issue, for intake unit files over it. Remeasure the `intake-server test:unit` elapsed gate, which is intake's own, and update it in `budgets.json`.

- [x] 4.5 Make the check refuse the intake server's old layout.

- [x] 4.6 Compare name multisets across the four owning scripts, all on Ubuntu (`test` from the fast job that `tier-baseline.yml` dispatches for each exact SHA, never the pull request's own run, which checks out a merge ref; `test:pg` and both process scripts through `tier-baseline.yml`), at the exact base and head, keyed through the rename and split map under one `TEST_PROFILE`. Cases whose outcome depends on the platform, such as the macOS ACL cases in `inventory-credential`, are compared again by running their files on macOS at both SHAs. Check `test:policy` and `test:unit` collect disjoint policy and plain unit file sets whose union equals `test`. Record both in the PR body.

- [x] 4.7 Search for old intake test paths outside archives and record that none remain. The `from` fields of `intake-classification.json` are exempt, because the comparison maps old paths through them until PR-C deletes the file. The scan's fixture accepts an old path in a `from` field and refuses it anywhere else, including the same file's `to` field.

- [x] 4.8 Fix #798: `smoke.sh` also mounts the checkout's `test-kit` package read-only where Node resolves it from `/app/intake-server`. Then mount this branch's `intake-server/tests` and `test-kit` as `smoke.sh` does, over an app image built from this branch and over one built from `main` before PR-A. Run the three in-container smoke files with `--test-name-pattern='(?!)'` in each, so every import resolves and no case runs (`^$` matches the root and selects every case). A fixture file that prints from its module body and from a case checks this: the module output appears, and the case output does not. Record the result.

- [x] 4.13 Remove the #657 TODO marker from the raw output deadline test as it moves to unit, and reword the archived BI-041 notes' prose quote of that marker, and check no the #674 TODO marker, the #657 TODO marker or the #798 TODO marker remains.

- [x] 4.14 Expose unit, policy, integration and functional commands at the root and in intake-server. Separate unit and policy in CI and placement. Verify suffix selection, functional phase ordering, and optional deep profile coverage while retaining the aggregate and sharded entry points.

- [x] 4.15 Split intake CI into independently rerunnable jobs by test type, preserve all required checks, separate reports, shard isolation and draft and path selection, and verify the workflow routes and failure handling.

- [x] 4.9 Widen root `lint:tests` to the intake server's new test roots, and show that it lints a test file in `src/` and one in `tests/<area>/`.

- [x] 4.10 Add every seeded harness that leaves the fast suite to `deep.yml`'s named list, and show from one dispatched Deep run that each still runs under `TEST_PROFILE=deep` with its tuples reported. Entries moved from Deep's fast run carry a 60-second `timeout` in the matrix, and existing entries keep none. Give `run-media-pg.cjs` `--test-timeout=60000`. Add the runner test from the design, which finds every `--test` runner of intake test files and fails on one missing from the design's list. It also checks the arguments each runner builds: a moved Deep entry's invocation passes `--test-timeout=60000`, an existing entry's passes none, and a negative control that drops the flag from a moved entry fails. PR-B's change to `deep.yml` triggers Deep on the PR, which runs the moved entries under the new invocation.

- [x] 4.11 Widen BI-052's standard owner move step to every colocated kind.

- [x] 4.12 List in the PR body each moved file whose enabled branch CI skips (the VM smoke files' VM and controlled modes) as moved but not run from its new path, since a real VM run needs Mitch's approval and is outside this change.

## 5. Every test inside a `describe()`

- PR delivery: PR-C.

- Outcome: Every intake test file holds its tests inside one outer `describe()`, and every intake script fails a run that registers a case outside one. The lint rule gives the same feedback in the editor. The one-off tooling is gone.

- Scope and approach:
  - Run `intake-wrap.cjs`, and wrap its listed files by hand.
  - Add the binding-aware local ESLint rule from the design for intake test files, registered beside the other test-placement rules in the root ESLint config.
  - Delete `intake-classification.json`, `intake-move.cjs` and `intake-wrap.cjs`, the guard's recording and assigned-kind modes, and the workflow inputs that set them.
  - Remove the old intake layout from the guard, check, budgets and `test-scripts.test.mjs`.

- Prerequisites: PR-B merged.

- Acceptance: [Every test inside a `describe()`](design.md#every-test-inside-a-describe).

- TDD approach:
  - The ESLint rule is new: its fixture cases are seen failing first (RED). A top-level `test()` with the rule off passes lint, and with it on fails. A `test()` inside a loop inside a `describe()` passes, and so does `t.test()`.
  - The wrap itself is verified by comparison: name multisets identical once the outer `describe()` is removed from each name chain, and outcomes equal.

- Verification: as PR-B, with the multiset keyed on the name chain without its outer suite; `pnpm lint` on the real tree.

- Risks and decisions: open branches merge `main` with `-Xignore-all-space`; the PR body says so.

- [x] 5.1 Run the wrap codemod, and wrap the files it lists by hand.

- [x] 5.1.2 Check that the selector test from task 4.2 passes on the wrapped tree, with no selector changed.

- [x] 5.1.1 RED then GREEN: the suite reporter, tested by running the real `test` script on fixture files: a top-level `test()`, a dynamic import and a support helper called at top level each fail the run, and a wrapped file passes. In the same task, change `scriptRunnerArguments()` in `check.cjs` to replace the script's reporter flags as a group, so `runControl()` in `test-placement.test.mjs` and `collected()` in `test-scripts.test.mjs` run fixtures with TAP alone. Controls written with top-level cases then still run, and the reporter and destination counts stay equal.

- [x] 5.2 RED then GREEN: the ESLint rule with fixture cases, then on the real tree. The cases are:
  - a top-level `test()` refused;
  - a top-level `test.test()`, `const check = test` and `test` passed as an argument refused;
  - a `test()` in a loop inside a `describe()` accepted;
  - `t.test()` accepted;
  - a renamed, default or namespace `node:test` import refused;
  - a dynamic `import('node:test')` and a `require('node:test')` refused;
  - a local `describe` refused.

- [x] 5.3 Delete the one-off table and scripts, and remove old-layout support for the intake server from the guard, check, budgets and script tests.

- [x] 5.4 Compare name multisets as in 4.6, keyed without the outer `describe()`; record both in the PR body.

## 6. Sync and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Every `tasks.md` box is checked, the final open items are in `notes.md`, the change is archived, and BI-060's index entry points to the archive.

- Prerequisites: PR-A, PR-B and PR-C merged.

- Verification: `pnpm openspec:overlap --change bi-060-intake-tests-by-name`, strict validation, and no unchecked box in `tasks.md`.

- [x] 6.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask Mitch.

- [x] 6.2 Run `pnpm openspec:overlap --change bi-060-intake-tests-by-name`. The change declares `skip_specs: true`, so there is nothing to sync.

- [x] 6.3 Record the final open items in `notes.md`, archive the change, and update BI-060's status and links in the functionality index.

## Delivery evidence and lifecycle follow-up

For each bundle, the PR body records the reviewed commit, the check results and the merge. Evidence (name multiset diffs, the table summary, budget measurements) goes in the PR body, not the repository. Each PR is reviewed on its exact head until a round finds nothing new, then marked ready and merged once CI is green. BI-060 becomes Done only after PR-C merges and its acceptance is shown.
