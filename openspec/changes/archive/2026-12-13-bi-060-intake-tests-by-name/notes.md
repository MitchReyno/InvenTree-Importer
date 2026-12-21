# Implementation notes

PR-A merged in #801 after round two on `9377fe221` found nothing new. PR-B merged in #802 after round four found no new blockers on `358eadcf0`. PR-C merged in #804 after round two found no blockers on `90f59a218`. The final verification is recorded on each PR.

## Final open items

The change closed #740 and #658 in #801 and #657, #674 and #798 in #802. No new defects remain untracked. Related: #643 tracks the slow files, #426 the existing provider-status listener race, and #634 and #635 the limits of the placement checks. Real VM and controlled-provider branches were outside this qualification. The move map on #802 and merge advice on #804 cover open branches.

## Archive review scope and impact

Check task evidence, the archive path, issue links, status and the BI-052 dependency. A broken active link, missed task, inaccurate completion claim or changed main spec blocks this review. Searched for active path references and stale TODOs, checked the three merged heads and compared the archive contents with the active directory. The change declares no spec deltas. Preserved historical notes and the change metadata. No application or test commands change.

## Implementation decisions and open items

- **2026-12-13T09:29+11:00, task 1.3.** Node passes numeric loopback binds through DNS lookup. The guard accepts those literal addresses as well as localhost. Loading SQLite through CommonJS first lets named ESM imports see the guarded constructor on the pinned Node.

- **2026-12-13T09:37+11:00, task 3.2.1.** A local rehearsal exposed temporary descriptor writes, deletion of dangling links and a replacement HTTP socket after cancellation. The guard tracks open scratch descriptors and checks the parent of a link being removed. The HTTP fixture waits for the disconnect and the preview fixture creates its staging directory under the host temporary root.

- **2026-12-13T09:39+11:00, PR-A.** The recording workflow needs a branch commit before the classification table exists. Record and fit are separate runs. The final head must be measured again before the move. PR-A owns #740 and #658. PR-B owns #657, #674 and #798.

- **2026-12-13T09:52+11:00, tasks 3.2–3.5.** Several rule 1 files would overwrite each other. Qualify those names by behaviour and check for duplicate sources and destinations before moving. Two files read fixtures or open a fake pool with top-level await. Keep that setup outside the suite when wrapping them by hand.

- **2026-12-13T09:58+11:00, tasks 1.3 and 3.8.** The seeded continuation tests and Match ordering case need their own deadlines. The group parent has to cover its subtests together. Keep the default elsewhere. Transport now labels its two ports by role.

- **2026-12-13T09:58+11:00, task 3.4.** The move rehearsal confirmed the media suite walkers and the negative policy-audit fixture need their PR-B changes. Keep the fixes with the move.

- **2026-12-13T10:15+11:00, tasks 3.1–3.5.** Discarded the partial recording after a cancelled shard. Checked every replacement record against the inventory from the same run and profile. Keep all real decoder starts, including setup. The connections besides PostgreSQL were fixture processes, fixture sockets and attempts against listeners the fixture had closed. Skipped VM smoke branches still require a guest or relay. No VM run is part of this change.

- **2026-12-13T10:15+11:00, task 3.4.** Run tooling separately from source scans. Its temporary frontend probes disappeared while lint and typecheck were reading them. A loaded run also hit the keeper fixture and navigation deadlines.

## PR-C review scope and impact

Block lost cases, changed assertions or deadlines, incorrect registration, missed enforcement through normal runner use, fixture interference and broken workflow or placement checks. VM and real-provider qualification stay outside this change.

Checked the two top-level awaits by hand. Put them inside async suite callbacks before their cases. Checked all test scripts, the hooks that count functional cases, the optional inventory and JUnit flags and their destinations. The reporter checks events independently of import style. Tried a bare case, dynamic import, a support helper and a wrapped control with both optional reports. Checked aliases, shadowed suite names and subtests. Traced the two workflows and removed the one-off recording and fit inputs together with their readers. No application lifecycle or persisted state changes.

The impact pass compared each wrapped body with its parent commit by syntax tree, excluding the outer suite, the named test import and redundant parentheses. Checked hooks, timeouts, cross-checkout selectors, private dispatcher restoration, and every remaining script reference to the one-off tooling. The budget fixture exposed an old tier directory being counted as a unit area. The classifier now rejects reserved names and nested cross-area paths before reading the suffix.

### PR-C implementation review 1 on `ab4a861c9`

Independent review found no blockers. The separate formatting CI fixture copied the root ESLint config without its new rule. Added that rule to the fixture. For the next review, searched for each consumer of `test-placement/eslint.mjs` and checked the other config copies and dependencies. Only the formatting checkout copied the root config with this list. Tested config loading and the hook in its isolated checkout. The new rule is self-contained and has no further imports. No test command or application state changes.

## PR-B review scope and impact

Block ordinary missing or duplicate tests, wrong runner or deadline, changed assertions, imports or case outcomes, broken mounts and selectors. The outer suite and its enforcement belong to PR-C. Enabled VM runs remain outside this change.

- **2026-12-13T18:52+11:00.** The base still had the same 358 tests. The move recomputes relative assets and retains smoke-relative imports. Searched active files for all old paths, including fragments without the tests prefix. Updated abbreviated references in the intake guide and three active changes. The archive keeps historical paths. Only the comparison table retains full source paths.

- Checked each named runner with a repository search for `--test`. Deep adds child-differential with the old fast timeout. The media helper keeps the historical PG journeys disjoint from the process list. The two smoke scripts and the mixed-checkout contention runner retain their watchdogs. Tested a missing Deep flag, wrapped and unwrapped name chains, disjoint tier lists and a missing policy audit. Each contention checkout resolves its own source before launch.

- Tried the old directory shape, stale destination references, duplicate destinations, the empty smoke selector and a pre-alias package image. The impossible selector loads the module and skips its cases. The added read-only mount supplies the checkout's test kit. Support, startup, assertions, application state, retries and persistent storage do not change.

- **Type selection impact.** Searched for `test:unit`, `test:policy`, `INTAKE_TEST_JUNIT` and `collectedPatterns`. Traced each root command to the server and each CI step to its report. Checked that a combined local script cannot mask a missing owner, that a policy script collecting unit files fails placement, and that the serial phase follows a successful parallel run. Checked both profile settings against the same selectors. The workflow routing tests distinguish policy-only comment changes from code changes running both commands. Historical inventories retain the combined entry point.

### PR-B implementation review 1 on `b77ef8a10`

The reviewer found abbreviated old filenames in the O2 and L1 instructions, the capture guide and the session architecture. The original search covered full paths. Added a regression for retired basenames in intake and deployment guides, then corrected the guides and active plan references. Historical notes and fixtures keep their examples.

For round two, compared each retired basename to the destination list and checked path prefixes in the diff. Resolved collisions using the specific operation, credential and failure assertions. Left the contracts live test and historical notes alone. Tried the shorter capture name and a stale smoke selector against the inventory check. Checked guide readers, the temporary migration check and the order of its removal in PR-C. No command, test selection, state or timing changes in this correction.

### PR-B review 2 on `34824702f` and pre-review impact for round 3

Round two found nothing new. The first hosted inventory exposed two differences. Related: #426, the existing provider-status listener race, left for its issue. A crop test could share the decoder process another file started, making the functional guard fail even though the case passed. This is a departure from a pure rename. The case now owns a private dispatcher that launches the real pinned decoder, like media-backfill. The existing guarded crop case is the regression. There is no guard exemption.

Traced `decodeQueuedMedia` through admission, local owner election and the private dispatcher. Checked siblings using the image and the shared owner. Only the crop case installs the dispatcher and its test cleanup restores the socket even after a failure. The file retains the same assertions and deadline. Tried existing-owner and skipped-run reasoning against the functional guard. Checked the two JUnit feeds and replayed the speed report against the updated gate and per-file allowances. Related: #643 tracks all eight newly over-budget files. Other packages' gates and the shared unit threshold stay unchanged.

### PR-B review 3 and CI jobs

Review 3 found no new blockers on `170a144f3`. Mitch requested separate CI jobs by type. The repository ruleset requires the existing contracts and HTTP, PostgreSQL and process names. Keep those names for summaries, with distinct jobs doing the work. Keep the baseline script keys stable across checkouts.

For round four, traced `ci.yml` inputs into the test and database jobs and compared required names to the live ruleset. Checked routing on drafts, comment-only and code changes, the timer’s JUnit environment, unique artifact names, each suffixed Deep harness and the baseline manifest keys. Tried failure, cancellation and skips in the required summary. Only three successes pass when selected. No changes to inventory selection, database allocation, deadlines or application state.

## PR-A review scope and impact

Block on a reachable placement error, an omitted or duplicated test, an unintended outcome change, a broken reader or shipping test files. Product behaviour and real VM qualification are outside PR-A. The move and wrap are rehearsals only.

- Searched `git grep -nE 'INTAKE_TEST_KIND_TABLE|intake-classification'` outside OpenSpec. The database workflow passes the table to the guard. The guard requires one matching row. The placement test uses its own fixture. The move and wrap scripts consume the same table in order, then PR-C removes it.
- Checked both directory and suffix readers, the six selecting scripts, the media runner, policy inventory and the separate fast and database manifests. Only the intake package switches to suffixes. Other packages keep their directory selectors and allowances. The package keeps the old selectors during PR-A.
- Tried duplicate destinations, missing assignments, unresolved paths, skipped cases, workers without children, a failing parent after a passing child, late socket cleanup, scratch links and stale descriptors. Checked the three seeded case deadlines against both the default and Deep counts. No persistent application state changes. Capability and inventory output belongs to one invocation and is never reused on retry.
- Rehearsed active and archived references, relative assets, the smoke import exception and the two top-level awaits. Checked the old and new file sets for collisions. The two directory readers identified above remain PR-B work.

### Implementation review 1, 2026-12-13T10:31+11:00, on `82d508a2d`

- Dynamic fixture imports could pass source lint. Check literal and template prefixes under the same exclusions as static imports.
- A failed launch counted towards functional placement. Check permission before invocation, then record a child only with a PID or a successful synchronous exec and a worker only after construction. Store whether the file started one, without counting the same child through multiple API layers.
- Pre-review impact check for round 2. Searched `rg 'block\(state|launch\(|wrapClass\(' tooling/test-placement`. The function wrapper and class constructor enforce before calling, and observe the outcome afterwards. Promisified and ordinary asynchronous child calls share the prototype observation. FileHandle and SQLite wrappers still check before use. The workflow and assigned guard consume the kind, with no dependency on evidence counts. Searched `rg 'no-restricted-imports|no-restricted-syntax' eslint.config.mjs tooling/test-placement`. Only the production intake source block needs a dynamic fixture ban. The existing unit ban and other packages keep their scope. Tried missing executables, nonzero exits, invalid worker construction and dynamic fixture imports beside permitted source, test and fake entry-point imports. Recording state lives for one file and is discarded at exit.

## Review rounds

Scope: the plan's artifacts (proposal, design, tasks) and the BI-060 and BI-052 index entries. A blocking finding is one where following the plan would fail, break a check or a run that exists today, or deliver something other than what Mitch agreed: kinds by need, the kind in the name, the three location rules, every test in a `describe()`. Wording and doc drift do not block, and nor do speed findings.

### Adversarial pass before round 1 (2026-12-13T01:41+11:00, on `ceeb4d47`)

Tried the plan's claims against the code. Found and fixed before review:

1. **The guard blocks `localhost` connects through DNS.** `net` resolves names with `dns.lookup`, which the guard wraps. Fixed: a `localhost` lookup is allowed, with a fixture case.
2. **`test:pg` and the process scripts do not load the guard today.** Fixed: PR-A adds `--import`. The guard acts only when `argv[1]` is a test file, so global setup and the runner's parent are untouched; fixture cases cover both.
3. **The smoke exception missed `session-worker`.** `smoke.sh` runs it inside the app container with `shared-vm` and `shared-vm-cancellation`. Fixed: the exception is every file the smoke scripts name.
4. **The container resolves `#test/` through the app image's `package.json`.** An image built before PR-A cannot load the moved smoke files. Fixed: recorded in the design, and task 4.8 loads the three files in a freshly built image.
5. **#658 is a media-decoder test.** Fixed: its split stays in media-decoder's existing layout, named as the one piece outside the intake server.
6. **The functional rule counted only child processes.** App workers are threads. Fixed: a worker counts as a start.
7. **Two design references pointed at the wrong task.** The selector check is task 5 and the budget remeasure task 4. Also added: the `describe()` selector covers `test.skip`, `test.only` and `it` forms, and a helper outside the `describe()` that calls `test()` is refused.

Checked and found sound:

- CI selects intake checks by the `intake-server/` prefix, so tests in `src` still trigger the intake jobs.
- `tier-baseline.yml` exists.
- \#740's HTTP case needs no move under the new kinds; the proposal already says so.
- `test:unit` becoming the same as `test` only adds the former local integration and functional files.

### Round 1 (2026-12-13, GPT-6.2 Sol, reviewed `2322330f`)

Nine blocking findings and two minor, all accepted. They fell into two classes, and the fixes address each class, not only its cases.

**Class 1: existing tests that fit no kind under the new rules.** Findings 1 (`shared-vm-terminal`'s fixture starts `openssl`), 2 (`pg` imported only to stub), 3 (a Unix-socket server in the test process) and 7 (`child-differential`'s seeded harness leaves Deep). The adversarial pass's DNS finding was the same class. The shared cause was classifying by reading code.

- Fixed by design: the kind now comes from what each file does when it runs. The guard gains a recording mode, every tier runs with it on PR-A's head, and the table derives the kind from the records ([design](design.md#classifying-by-observed-behaviour)).
- The cases:
  - `shared-vm-terminal` is functional, which also settles #674.
  - Unit tests may connect only to servers they start, TCP or Unix socket. That makes the `pg` import ban unnecessary, so it is dropped and #657 is fixed.
  - Deep's named list gains every seeded harness that leaves the fast suite.

**Class 2: readers of paths and names left on the old layout.** Findings 4 (the check's glob matcher), 5 (the check's resolver and `#test/`), 6 (root `lint:tests`) and 9 (smoke files over an older app image).

- Fixed by design: an inventory of every reader, from a recorded search, with each one's update and task ([design](design.md#every-reader-of-test-paths-and-names)).
- The cases:
  - the check collects with Node's `path.matchesGlob`, and a sample tree is run through both the check and `node --test`;
  - both resolvers learn `#test/`;
  - `lint:tests` is widened;
  - the smoke files keep relative imports, and task 4.8 loads them over old and new images.

**Finding 8.** The case-preservation gate counted `test:unit` twice and assumed JUnit from scripts without it. Fixed: compare across the four owning scripts under one profile, and check `test:unit` and `test:policy` as projections.

**Minor:**

- Finding 10: the 57 s `test:unit` elapsed gate is remeasured in task 4.
- Finding 11: PR-B widens BI-052's owner move step to every colocated kind. The proposal now names PR-B, not the last delivery PR.

### Impact check before round 2 (on the round 1 fixes)

- **Readers of the changed rules:**
  - The own-server rule allows in-process fixture servers (the inventory fake, `dispatcher-client`'s socket) because they bind in the test process.
  - Servers started by `--test-global-setup` run in the parent, which only the PostgreSQL and process scripts use, and those scripts allow connections.
- **Siblings:**
  - `dgram` bind and send follow the same own-address rule as `net`.
  - Old-layout files keep today's rules until PR-C.
- **What the recording changes:** it disables enforcement while set. Fixed in the same commit: PR-C removes it and the workflow input.
- **Order:** the recording runs on PR-A's head before the table is generated. PR-B regenerates the table if `main` gained test files since.
- **Glob engine:** `path.matchesGlob` exists on Node 24.22.2 without a warning. It returned true for `src/a/x.test.ts` and `tests/a/x.policy.test.ts`, and false for the integration and serial samples, under the `test` pattern.

### Round 2 (2026-12-13, GPT-6.2 Sol, reviewed `56ca9844`)

Six blocking findings and one minor, all accepted.

**The loop was not converging.** Round 2 found more members of both round 1 classes, so I stopped patching cases and made each class a gate that runs, rather than a list that reviews check:

- **Class 1, tests that fit no kind.** Findings 1 (the recording input stopped at `tier-baseline.yml`, while the shards run in `intake-database.yml`) and 2 (`shared-vm-credential-import` opens a scratch SQLite file).
  - Fixed by a gate: task 3.7 runs every file, on PR-A's head and old paths, with the guard enforcing its table-assigned kind across all four owning scripts and every shard. A misfit fails before anything moves.
  - The cases: the inputs pass through `workflow_call` to each shard; SQLite files under the temporary directory are allowed in unit.
- **Class 2, readers left on the old layout.** Findings 3 (`test_ci_paths.py` expands `test:policy` with `Path.glob`, which has no braces, and names three audits by old path), 4 (the `pg` lint ban is shared with the frontend) and 5 (`test-scripts.test.mjs` walks the real tree by directory).
  - Fixed by a gate: task 3.4's dry-run move runs every check CI runs short of the database and process tiers on the moved tree, including `.github/scripts` unit tests. A reader the searches miss fails there.
  - The cases:
    - scripts pass one glob for `src` and one for `tests`, with no braces;
    - the `pg` exemption is intake-only and the frontend negative case stays;
    - `test-scripts.test.mjs` enumerates by suffix;
    - the reader search also covers code that parses script contents.

**Finding 6.** The `describe()` selector matched spellings. Fixed: intake test files may import `node:test` only by unrenamed named imports, local `describe`, `test` and `it` declarations are refused, and the codemod normalises today's default imports.

**Minor, finding 7.** The proposal still put the wrap in the rename PR. Fixed: PR-B renames and PR-C wraps, as the design and tasks say.

### Impact check before round 3 (on the round 2 fixes)

- **The two-glob scripts:**
  - `check.cjs` now reads `src/` and `tests/` tokens;
  - `test_ci_paths.py` expands only `test:policy`, whose glob has no extglob;
  - `run-media-pg.cjs` keeps its own enumeration, which task 4.2 checks against `test-scripts.test.mjs`.
- **The assigned-kind mode:**
  - it keys on old paths, so it runs before the move;
  - a unit-assigned file still in a PostgreSQL directory runs under `test:pg`, with the database up, but is held to unit rules, so a connect to it fails as it should.
- **SQLite:** the `:memory:` form stays allowed; a path is checked as a write.
- **Support helpers that call `test()`** are not test files, so the binding rule does not apply to them. Called inside the wrapped `describe()`, they register as before.
- **Modes off:** both one-off modes disable the normal rules while set. PR-C removes both, with their workflow inputs.

### Round 3 (2026-12-13, GPT-6.2 Sol, reviewed `1b976a27`)

Four blocking findings and one minor, all accepted. They are gaps in round 2's gates, not further cases the gates would catch.

1. **The reader gate ran before the scripts switched.** Fixed: the move script switches the package scripts too, so the dry run rehearses all of PR-B.
2. **Moved files hold their own path readers.** `concurrent-relay-turns` builds paths from `import.meta.dirname`, and 62 test files do something similar.
   - Fixed: the move script recomputes every literal self-relative path to the same target, and lists any non-literal one for a hand fix.
   - PR-B's CI runs every tier from the final paths before it merges, which gates the paths only a process test exercises.
3. **VM smoke files need a guest started outside the test process.**
   - Fixed: such files are functional, set from the code because their cases skip in CI.
   - The smoke scripts run them without the guard, and CI passes them under the functional rule.
   - Their enabled branches are not run by this change. Task 4.12 lists them in PR-B's body.
4. **The `describe()` rule missed `test.test()` and aliases.** Fixed: a scope-aware local ESLint rule accepts a reference to an imported case function only as a call inside a suite callback, and refuses every other reference.
5. **Minor:** the proposal's and task 1.1's fast pattern now include policy files, as the design's does.

### Impact check before round 4 (on the round 3 fixes)

- **Path recomputation** keeps each target, so a file's behaviour is the same at its new place. Its readers are the files themselves, run by the dry run's fast checks and by PR-B's full tiers.
- **The script switch moved into the move script.** Task 4.2 still owns every other reader, and PR-B's diff shows the switch.
- **The binding-aware rule's siblings:** hooks (`before`, `after`) are not case functions and stay unrestricted, and `t.test()` is a context call. Support files are not test files, so the rule does not apply to them.

### Round 4 (2026-12-13, GPT-6.2 Sol, reviewed `da477f58`)

Two blocking findings and one minor, all accepted.

1. **The smoke image cannot load the smoke files that import the test kit.**
   - This is a defect on `main` since #733: the app image has no dev dependencies and the smoke run mounts only the tests. Filed as #798 (Medium).
   - PR-B fixes it (task 4.8), because PR-B's smoke load check needs it, and adds `Fixes #798` to the change.
2. **The case comparison mixed a macOS fast run with Ubuntu shards.** `inventory-credential` becomes functional, so its macOS ACL cases would run on Linux, where they skip.
   - Fixed: every owning script is compared on Ubuntu at both SHAs.
   - Cases whose outcome depends on the platform are compared again on macOS.
3. **Minor:** task 5 and the verification table now name the binding-aware rule.

### Impact check before round 5 (on the round 4 fixes)

- **The smoke mount** adds a read-only test-kit path. It changes only the container run, not the image, so the shipping image stays free of test code.
- **The Ubuntu comparison** reads the intake fast job's existing `test-speed-intake` JUnit artifact. CI's path selection can skip that job on a `main` push that changes no intake file. So the base's fast run is dispatched through `tier-baseline.yml`, which task 3 already extends with an input.

### Round 5 (2026-12-13, GPT-6.2 Sol, reviewed `041ad89e`)

Three blocking findings and one minor, all accepted.

1. **The fast baseline could measure the wrong commit.** The fast job had no `ref` input and no SHA manifest.
   - Fixed: the job takes a `ref` input and uploads a manifest.
   - The baseline verifier refuses a report for another SHA, with a case where the workflow ref and the measured SHA differ.
2. **`all-pg` would lose files that move from the PostgreSQL tier to functional**, such as `operations`. This is class 2.
   - Fixed: `all-pg` keeps its members through a generated list.
   - A test checks the suite equals the mapped pre-move list.
3. **The `describe()` lint rule missed dynamic imports.**
   - This is the third round in a row to find a form the rule misses, so the loop was not converging on that class. I stopped extending the rule.
   - A reporter on every intake script now fails a run when a case sits at nesting 0, whatever registered it. The lint rule stays for editor feedback, and also refuses dynamic imports and `require()`.
4. **Minor:** the probe text now says which suffixes the probe excluded, and that task 1.1 checks the `test` pattern including policy.

### Impact check before round 6 (on the round 5 fixes)

- **The reporter:**
  - Naming a reporter replaces Node's default, and today the scripts name reporters only when `INTAKE_TEST_JUNIT` is set. So the scripts now always name `spec` and the suite check, and add JUnit when the variable is set. Local output stays the same.
  - The budget tooling reads the JUnit reporter only, so it is unaffected.
  - Interactive `node --test` runs without the script lose only this check. CI and the scripts keep it.
- **`all-pg`'s list** is written by the move script from the table, and its equality test runs in `test:tooling`, which the dry-run gate includes.
- **The fast manifest** follows the shard manifest format already in `tier_baseline.py`.

### Round 6 (2026-12-13, GPT-6.2 Sol, reviewed `d9039ffc`)

Two blocking findings and one minor, all accepted.

1. **The fast comparison had no SHA-checked report for the head.** A pull request's own fast run checks out a merge ref. Fixed: the baseline dispatch runs the fast job at both exact SHAs, every time, and the comparison uses only those runs.
2. **The always-on reporters broke the guard's test harness.** `runControl()` appends TAP to the script's arguments, so the counts of reporters and destinations would differ, and the suite check would fail controls with top-level cases.
   - Fixed: `scriptRunnerArguments()` replaces the reporter flags as a group, so controls run with TAP alone.
   - The suite reporter is tested separately through the real script.
3. **Minor:** PR-C's delivery row and outcome name the runtime reporter as the gate.

### Impact check before round 7 (on the round 6 fixes)

- **Other readers of the script's reporter flags:**
  - I searched `tooling`, `.github` and `intake-server/scripts` for `test-reporter` and `scriptRunnerArguments`. There were four matches:
    - `check.cjs` holds the parser.
    - `runControl()` in `test-placement.test.mjs` and `collected()` in `test-scripts.test.mjs` both append TAP. Both now replace the reporter group. `collected()`'s `scriptGlobs()` also read only `tests/` tokens, and now reads both roots. Both are added to the reader table.
    - `test_shard_rollups.py` counts four JUnit flags. That still holds, because JUnit stays conditional on the same four scripts.
  - The budget tooling reads JUnit files, not flags.
- **The fast dispatch at both SHAs** replaces the conditional one, so PR-B's and PR-C's comparisons each take four dispatched inputs per SHA.

### Round 7 (2026-12-13, GPT-6.2 Sol, reviewed `cb1dfa8c`)

Two blocking findings and one minor, all accepted.

1. **Case names that change between runs.** The `transport` subtests put assigned port numbers in their names, so two runs of the same SHA would not compare equal.
   - Fixed: task 3.8 runs the comparison on two dispatches of one SHA and renames every unstable name until they match. This catches the whole class, not just this file.
2. **`host-decoder-contention` resolves a test path inside another checkout,** which may predate the move. This is class 2.
   - Fixed: each run finds its file in its own checkout by stem, accepting either layout, with a fixture of both.
3. **Minor:** the PR-B row names the four owning scripts and the two projections, as task 4.6 does.

### Impact check before round 8 (on the round 7 fixes)

- **Renaming unstable cases changes names before the base is measured.** PR-A's renames land before PR-B's base SHA, so PR-B's comparison sees stable names at both ends.
- **Lookup by stem** matches the exact stem followed by `.test.ts` or a kind suffix, and needs exactly one match per checkout. `inbox` and `media-executor` each have one test file today. A split that produced two would fail loudly, not pick one.
- **Other readers of a second checkout:** I searched `intake-server`, `tooling` and `.github` for `OTHER_CHECKOUT` and `otherCheckout`. Only this command and its `tests/qualification/README.md` matched; the README's paths are rewritten with the other guides.

### Round 8 (2026-12-13, GPT-6.2 Sol, reviewed `4ccff2b2`)

Two blocking findings and one minor, all accepted.

1. **Task 3.8 reran the base, which keeps its unstable names.** Fixed: base runs find the unstable names, and two runs of PR-A's head, after the renames, must compare equal.
2. **Pre-decoded fixtures could remove the decodes `host-decoder-contention` waits for.** Fixed: its `inbox` and `media-executor` cases keep real decodes, in the design and task 3.2.2.
3. **Minor:** BI-060's index entry counts workers with child processes.

### Impact check before round 9 (on the round 8 fixes)

- **The head-run check** uses the same dispatch and SHA manifest as task 4.6, so it needs no new workflow input.
- **Readers of `INTAKE_TEST_DECODER_RENDEZVOUS`:** I searched `intake-server` and `tooling`. It matched four files: the contention command, its README, `tests/support/host-decoder.ts`, which holds the rendezvous, and `host-decoder.test.ts`, which tests it. Any case that decodes through that support takes part when the variable is set, and the command selects only the two pinned cases, which keep real decodes.

### Round 9 (2026-12-13, GPT-6.2 Sol, reviewed `080cf2b3`)

One blocking finding and one minor, both accepted. Round 9 confirmed round 8's fixes.

1. **Closing references would fail CI.** PR-B would close #657 while PR-A's tree still held its `TODO`, or PR-A would close it before the test moved.
   - Fixed: each PR closes only what it finishes. PR-A closes #740 and #658 and removes the #658 TODO marker with the split. PR-B closes #674, #657 and #798, and removes the #657 TODO marker (task 4.13).
   - This was a new class, so it got a direct fix.
2. **Minor:** the design says only the parallel process script has global setup.

### Impact check before round 10 (on the round 9 fixes)

- I searched the tree for the `TODO`s of all five issues. Only #657 and #658 have one, and both are now removed in the PR that closes the issue.
- The archived BI-041 notes quote both markers in prose (`notes.md` lines 1031 and 1041). The closing-references check and the known-issue check scan every tracked file for the literal marker, so those quotes would block closing. The PR that closes each issue rewords its quote (tasks 3.3 and 4.13).

### Round 10 (2026-12-13, GPT-6.2 Sol, reviewed `39b4c923`)

One blocking finding and one minor, both accepted. Round 10 confirmed round 9's other fixes.

1. **The plan's own files quoted the literal markers,** so they would block closing as the archived notes did. This is the same class as round 9, with the same cause: the checks count a literal marker in any tracked file.
   - Fixed at the class: this change's files name markers in words.
   - Before adding a closing reference, each PR scans the whole tree for the issue's marker and runs `pnpm test:known-issues`.
2. **Minor:** a would-be unit file that writes outside the temporary directory gets its fixture fixed in PR-A, before the fit run, as task 3.7 needs.

### Impact check before round 11 (on the round 10 fixes)

- I searched this change's files and the index for the literal marker form. None remain.
- The rule against quoting a marker literally binds this change's files, and they are the only active files that name these issues' markers.

### Round 11 (2026-12-13, GPT-6.2 Sol, reviewed `e966edc0`)

Two blocking findings, both accepted. Round 11 confirmed round 10's fixes.

1. **The smoke load check ran case bodies.** `^$` matches the root's empty name chain, so it selects every case.
   - Fixed: the check uses `(?!)`. I checked it on Node 24.22.2: the module loaded and no case ran.
   - A fixture confirms the module body runs while the case does not.
2. **Wrapping would widen fixed name filters,** because Node matches ancestors' names too. This is class 2, readers of test names.
   - Fixed at the class: every fixed selector in the repository becomes an anchored full name chain, and a VM-free test asserts each matches exactly one case. I checked on Node 24.22.2 that `^outer a$` selects one case.
   - The search was `git grep test-name-pattern` outside archived plans and Markdown. It found six selectors in `smoke.sh`, two in `host-decoder-contention` and the caller-typed pattern in `run-media-pg.cjs`.

### Impact check before round 12 (on the round 11 fixes)

- **The selector test** reads names statically, so it needs no VM and runs in `test:tooling`. A selector built at run time, such as `host-decoder-contention`'s `run.name`, is read from its literal in the `runs` table.
- **The order between PRs.** PR-B adds the selector test for today's selectors, which each select one case today, since the smoke runs rely on it. PR-C rewrites them to anchored full chains in the same commit as the wrap, so the test passes at every commit.

### Round 12 (2026-12-13, GPT-6.2 Sol, reviewed `6677cc7a`)

One blocking finding, accepted. Round 12 confirmed round 11's two fixes with probes.

1. **PR-C's full-chain selectors would miss in an older `OTHER_CHECKOUT`.** This is class 2, readers of test names, where the caller assumed the target checkout uses its own naming.
   - Fixed: one selector form, `^(?:.+ )?<case>$`, selects the intended case both before and after the wrap. I checked it on Node 24.22.2 against a wrapped and an unwrapped file.
   - PR-B writes the selectors in this form, and PR-C changes none.
   - The selector test checks each selector on the target file and on a wrapped copy. The mixed-checkout fixture runs them on both forms.

### Impact check before round 13 (on the round 12 fixes)

- **Moving the rewrite from PR-C to PR-B** puts it beside the path rewrites, which already touch those lines. PR-C's task 5.1.2 now only checks the test.
- **What the form can still match wrongly:** a suite whose name ends with the case's name. The selector test would catch that, because it asserts exactly one match on the wrapped copy.

### Round 13 (2026-12-13, GPT-6.2 Sol, reviewed `1627104e`)

One blocking finding and one minor, both accepted. Round 13 confirmed round 12's selector form against all six target names.

1. **The placement directive could waive the integration limits.** No intake test uses it today.
   - Fixed: intake test files may not use the directive. The guard ignores it there, and the check reports it.
   - Other packages keep it. A fixture proves a well-formed directive cannot let an integration file spawn (task 1.2.8).
2. **Minor:** the selector test checks which case each selector picks, against the name the caller's pass check reads, not only that it picks one.

### Impact check before round 14 (on the round 13 fixes)

- **Users of the directive:** `git grep test-placement-allow` found only the tooling and its tests (`allow.cjs`, `guard.mjs`, `test-placement.test.mjs`). The existing directive fixtures in `test-placement.test.mjs` model the intake tree, so task 1.2.8 moves them to a non-intake fixture tree. The `header()` parser cases are unaffected.
- **The guard's early return** for an allowed capability stays for other packages. For intake files it is skipped before the kind check.

### Round 14 (2026-12-13, GPT-6.2 Sol, reviewed `7624aa82`)

One blocking finding and one minor, both accepted. Round 14 confirmed round 13's fixes.

1. **Files leaving the fast tier would lose its 60-second per-case timeout,** such as `child-differential`'s real-child case.
   - Fixed: the move script adds `{ timeout: 60_000 }` to each case without one in those files.
   - A stalled fixture proves the deadline holds through `test:process:parallel`.
   - The reverse case is already caught. A file entering the fast tier gains the default, and PR-B's CI fails any case that needs longer.
2. **Minor:** task 1.3 says the directive stays for other packages and is refused for intake files.

### Impact check before round 15 (on the round 14 fixes)

- **Rename detection:** the timeout edits make PR-B's diff more than a rename for the affected files. Git still detects a rename when the content stays above 50% similar, and a one-line option per case is far under that.
- **Other per-file options:** `--test-concurrency` and global setup belong to the destination script by design, and the design states each. The per-case timeout was the one flag carried only by `test`.

### Round 15 (2026-12-13, GPT-6.2 Sol, reviewed `32aa6c44`)

One blocking finding and one minor, both accepted.

1. **Setup hooks in files leaving the fast tier would lose the 60-second default.** This is round 14's class again: a test loses a default that only its old script set.
   - Two rounds in a row found the same class, so I stopped annotating cases and removed the class.
   - Every intake script now passes `--test-timeout=60000`. PR-A adds it to the PostgreSQL and process scripts, so its full-tier CI shows any existing case or hook that needs longer, and those get explicit timeouts in PR-A.
   - The move script no longer edits timeouts.
   - Stalled-hook and stalled-case fixtures prove the deadline holds through a process script.
2. **Minor:** the unit file budget is shared with other packages. It stays unchanged, and intake files over it go in `allow.json`. Only intake's own elapsed gate is remeasured.

### Impact check before round 16 (on the round 15 fixes)

- **Scripts with a different deadline:** I listed every `--test-*` flag in the intake scripts. After this change none differs in timeout. Concurrency, shards and global setup stay per script by design.
- **Existing long cases:** a PostgreSQL or process case that needs over 60 s without its own `timeout` would fail in PR-A's CI. That is the intended gate, and the fix is an explicit timeout.
- **Budget files:** `allow.json` already takes intake entries keyed by path, and PR-B rewrites those keys with the move.

### Round 16 (2026-12-13, GPT-6.2 Sol, reviewed `d7438a94`)

One blocking finding and one minor, both accepted. Round 16 confirmed round 15's fix for the package scripts.

1. **Deep's named matrix has no timeout,** so `child-differential` would lose its 60-second default when it moves there. This is the third round of the same class: a file that changes runner loses its old runner's default.
   - Round 15's fix covered the package scripts only. This round extends it to every runner, with a test, so the class is closed rather than the case.
   - A tooling test finds every `--test` runner of intake test files and fails on any runner the design does not list with its deadline.
   - Deep's matrix gets a per-entry timeout. Moved entries carry 60 s, and the existing deep-profile PostgreSQL entries keep none.
   - `run-media-pg.cjs` passes 60 s. The VM smoke runners and the contention command keep their own watchdogs.
2. **Minor:** task 1.3 adds the flag to `test:policy` too, and asserts it on all six scripts.

### Impact check before round 17 (on the round 16 fixes)

- **The runner search** was `git grep` for `tsx` or `node` followed by `--test`, and for a quoted `'--test'` argument, outside plans and Markdown.
  - Intake runners: the six package scripts, `deep.yml:109`, `run-media-pg.cjs:95`, `host-decoder-contention.ts:43`, `live-tools.sh:105`, and `smoke.sh` lines 289, 509, 513 and 514.
  - The other matches are root tooling, `e2e` and other packages, which the runner test ignores.
- **Deep coverage:** `deep.yml` triggers on pull requests that change it. PR-B changes it, so Deep runs the moved entries before merge.

### Round 17 (2026-12-13, GPT-6.2 Sol, reviewed `bf4a23fb`)

One blocking finding and two minor, all accepted. Round 17 confirmed the runner inventory covers every current runner.

1. **PR-B's stale-path scan would reject the move map,** which must keep old paths for the comparison. This is class 2, with historical data treated as a live path. Fixed: the map's `from` fields are exempt, with a fixture that refuses an old path anywhere else.
2. **Minor:** the runner test also checks the arguments each runner builds, with a negative control for Deep.
3. **Minor:** JUnit hides a parent test that fails after a passing child. Fixed: the comparison reads Node's test events through an inventory reporter added in PR-A, with a fixture for that case. PR-C's suite check reuses the module.

### Impact check before round 18 (on the round 17 fixes)

- **The inventory reporter** is enabled only by the baseline dispatch, so the ordinary scripts' reporter flags are unchanged in PR-A. PR-C's always-on suite check is the same module in another mode, so the reporter-group rule from round 6 applies to it.
- **The exemption** covers one field of one file, which PR-C deletes. After PR-C, no exemption remains.

### Round 18 (2026-12-13, GPT-6.2 Sol, reviewed `b2e2a446`)

One blocking finding and one minor, both accepted. Round 18 confirmed round 17's fixes, and a probe confirmed the reporter sees a parent fail after a passing child.

1. **Task 3.8's base runs predate the inventory reporter.** This is the baseline class of rounds 5 and 6: the measured commit lacks what the workflow expects.
   - Fixed: the base runs compare JUnit names only, which is enough to find unstable names. The head runs compare inventories.
   - The scripts add the reporter when `INTAKE_TEST_INVENTORY` is set, like JUnit.
   - The verifier requires an inventory only for commits whose scripts read that variable, and refuses JUnit in its place, with a control on a checkout without the reporter.
   - PR-B's and PR-C's bases are `main` after PR-A, so they have the reporter.
2. **Minor:** the move rehearsal also runs `pnpm test:deployment`.

### Impact check before round 19 (on the round 18 fixes)

- **Commits measured, and whether each has the reporter:**
  - PR-A's base: no. Names only, for task 3.8.
  - PR-A's head: yes. Tasks 3.7 and 3.8.
  - PR-B's base and head: yes, since PR-A has merged. Task 4.6.
  - PR-C's base and head: yes. Task 5.
- **The reporter's flags** follow the JUnit pattern, so the reporter and destination counts stay equal, and the round 6 group rule covers it.

### Round 19 (2026-12-13, GPT-6.2 Sol, reviewed `f6d840a0`)

One blocking finding and one minor, both accepted. Round 19 confirmed round 18's fixes.

1. **`all-pg` and `all-process` would both run files that move from the PostgreSQL tier to functional.** This is round 5's helper-membership case again: the round 5 fix kept `all-pg` whole but did not keep `all-process` disjoint from it.
   - Fixed: `all-process` excludes `all-pg`'s named list.
   - The test checks both suites against their mapped pre-move lists and checks that they share no file. Together those pin both memberships.
2. **Minor:** the design's rehearsal list includes `pnpm test:deployment`, as task 3.4 does.

### Impact check before round 20 (on the round 19 fixes)

- **Other suites in `run-media-pg.cjs`** name single files, which the move rewrites. Only the two `all-` suites are derived.
- **Later files:** a new functional file joins `all-process`, and a new integration file joins `all-pg`. The named list holds only files moved by this change.

### Round 20 (2026-12-13, GPT-6.2 Sol, reviewed `0d31ffc6`)

One blocking finding and one minor, both accepted.

1. **`all-process` would gain `child-differential`, which the equality check forbids.** This was round 19's class again, two rounds in a row, so I changed the rule instead of the formula.
   - The helper suites follow the kinds. The check guards only against what would hurt: a file dropped from both suites, or a file in both.
   - A file joining a suite or moving between them is intended. The test checks that the two suites together cover the mapped pre-move union, and that they share no file.
2. **Minor:** the rehearsal is called the selected move checks, and the design and task 3.4 say which CI checks remain for PR-B's CI.

### Impact check before round 21 (on the round 20 fixes)

- **What the coverage check allows:** a pre-move `pg` file that becomes unit would leave both suites. It would fail the check, and the fix is to add it to the named list. A process file that becomes integration moves to `all-pg`, which is allowed.
- **Order:** `all-process` keeps serial files last, as `suiteFiles()` does today.

### Round 21 (2026-12-13, GPT-6.2 Sol, reviewed `129ca91f`)

No blocking findings. Round 21 confirmed round 20's helper-suite rule.

- **Minor, fixed:** the verification table's reader row names task 3.4's selected move checks, and says PR-B's CI runs the rest.

The loop stops here: round 21 found nothing blocking within the agreed scope and bar. Rounds 1 to 20 found the same few classes more than once: tests that fit no kind, readers of paths and names, defaults lost when a file changes runner, and helper membership. Each time a class came back in two rounds in a row, it was closed by a gate or a rule change rather than another case fix:

- the assigned-kind fit run;
- the full rehearsal of PR-B;
- the runtime suite reporter;
- one deadline for every runner, with a runner test;
- kind-derived helper suites checked for loss and overlap.

Known issue filed during the loop: #798, the app-image smoke run missing the test kit, which PR-B fixes.

## PR-B selection by type

After PR-A merged, Mitch requested separate commands for each test type with deep as an optional profile. Unit timing now excludes policy. Keep the combined local command for existing callers and comparisons with PR-A, and retain the sharded database scripts so parallel and serial execution keep their isolation. The full integration and functional runs stay on CI.
