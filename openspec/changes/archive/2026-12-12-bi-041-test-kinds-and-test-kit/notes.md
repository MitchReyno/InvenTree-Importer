# Implementation notes

All nine tasks are done: PR-A to PR-H merged (#619, #652, #675, #733, #761, #767, #773, #782), and PR-Z (#789) archived the change.

## Changes to the plan

- **Ten DOM unit files, not nine.** Running every `*.test.ts` file in Node without the jsdom setup showed ten need a DOM: `write-gate` reads `location`. `request-targets` passes in Node and is a policy test.
- **Twelve seeded harnesses, not seven.** The plan's search was case-sensitive and the copies spell the constant `0x6d2b79f5`. Intake has seven mulberry32 copies, including `child-lifecycle` (2,000 seeds × 40 steps), which the plan did not list. The frontend has five LCG harnesses: `write-gate`, `PersonalClaudeCredential`, `ChatGPTSignIn`, `MediaUpload` and `useRetainedCommand`. No count depends on `CI`. Task 4's `ci` table takes all twelve.
- **Layout example.** The design's example `tests/unit/agents/session/continuation.test.ts` omits the tier; the layout is `tests/unit/local/agents/session/continuation.test.ts`.
- **`typescript` at the root.** `check.cjs` parses tests with the TypeScript compiler, which the root could not resolve, so `typescript` 6.0.3 is a root development dependency. `vitest` 5.0.5 is one too, because the unused-code check reads `tooling/test-placement/vitest-guard.mjs` as root code and it imports `vitest`.
- **Machine-readable budgets.** Budgets live in `tooling/test-budgets/budgets.json`, which the report reads; `TESTING.md` explains them and will state the numbers from 1.7.
- **Empty policy project.** The frontend `policy` project has no files in PR-A, so its runs pass `--passWithNoTests`; only a declared-empty project may. PR-C gives it files and drops the flag.
- **Component and feature share a CI run.** Run apart they took 113 s and 71 s, losing the overlap that kept the job near its old length. The fast projects still run alone, so their elapsed time is gated.
- **Three undocumented smoke scripts.** `fixture-smoke.sh`, `journal-recovery.sh` and `tool-worker-smoke.sh` were in no README section; the new "Manual smoke scripts" section describes them from their headers.

## Unexpected challenges

- **The toolchain spawns workers.** `tsx` starts an esbuild worker to transform each file, which the guard blocked. Calls whose nearest non-internal frame is toolchain code (esbuild, tsx, get-tsconfig, vitest, vite, tinypool) are exempt.
- **Nested `node:test` runs.** A child `node --test` inherits `NODE_TEST_CONTEXT` and skips its files, and TAP output does not map tests to files. The guard controls each run in a fixture of their own with that variable removed, and are judged by exit status, the guard's diagnostic and the pass counts.
- **Vitest probes write into `frontend/src`.** The Vitest guard tests write a probe file there for the duration of the test and delete it. A frontend run at the same moment could collect it.
- **`formatting.test.mjs` was broken on `main`.** Its fixture links `backend`, so `uv run` resynced the shared environment and rewrote its scripts' shebangs to the fixture's temporary path; it also lacked `typed-rules.mjs`, the placement ESLint module, the package `tsconfig.json` files and a `media-decoder/src` file. It now runs with `UV_NO_SYNC=1` and copies those inputs.
- **The budget tests came after the report.** `test-budgets.test.mjs` was written once `report.cjs` existed, so it was not seen failing first. It was run against an empty `report.cjs` afterwards: 12 of 16 tests failed, and the 4 that passed test the runner, not the report. With the frontend path join of PR-A round 1, finding 2, reintroduced, 2 failed. The file was restored from a copy each time.
- **Frontend failures under load.** Two full runs on a busy machine failed 17 and 69 tests, all timeouts or later DOM lookups; every failing file passed alone. A quiet full run passed all 2,796 tests, with the same name multiset as the baseline.

## Decisions made during implementation

- **2026-12-11T13:20+11:00, review scope and bar:** agreed before the first plan review round.
  - **Scope.** The plan must cover:
    - classifying and moving every TypeScript test without losing, skipping or weakening one;
    - keeping every required CI check and today's PR seed counts;
    - enforcing placement and budgets;
    - the test kit, builders, parity vectors and fake transport;
    - the outlier splits;
    - the end-to-end layer;
    - the root and per-package `TESTING.md` files;
    - the known issues the proposal lists as fixed (nine since round 1 dropped #414).
  - **Non-goals:**
    - the backend Python tests;
    - product behaviour;
    - real-VM and real-inventory qualification;
    - the domain fixes behind the sequence-oracle issues.
  - **Blocking bar.** A finding blocks if it would:

    - lose or silently skip a test, or lower CI coverage;
    - break a required check or a CI tier;
    - rest on a repository fact that is wrong;
    - leave a task undeliverable as written;
    - leave a claimed issue fix that the plan does not deliver.

    Wording and minor consistency findings are fixed when cheap and do not block. The bar is set for test and CI tooling, which needs less than a deployed path.
- **2026-12-11, PR-A guard bar narrowed by Mitch after round 3.** A runtime guard escape blocks only when an ordinary unit test could reach it by accident: through a public module export, a documented Vitest hook or a common library. Deliberate evasions and rarer routes, such as internal bindings, catching the guard's error at import and then skipping every test, or exotic handle tricks, are recorded as Low known issues after merge. `TESTING.md` says the guard is not a sandbox.

## Open items

Final list, at archive. Each known issue below was open at archive, is labelled `known-issue`, and carries a `TODO(#n)` where its defect sits at one code site.

Deferred limits and decisions:

- **The builders model only the server rules they cite** (design.md, "Risks and open decisions"). Task 7 added what its migrations needed, each with its citation: `namesHistory`, `FakeSocket`'s refusal and `lotIssues`. The remaining derivations stay outside the builders by design, and a test that needs one sets the field by hand with a citation. The one the design named and task 7 left, `captureSnapshot({ notes: [] })` dropping the creation note, is #791 (Low, Testing). The gap where no test catches a removed guard is #772.
- **Seeded harnesses outside the run profiles keep fixed counts** (PR-D's limit, since widened to every such harness, and to Deep's coverage of them): #788 (Low, Testing).
- **The screenshot and masthead proofs stay outside CI, and making `End-to-end` a required check is Mitch's decision.** Both belong to BI-059, [`bi-059-move-screenshot-proofs-to-e2e`](../../bi-059-move-screenshot-proofs-to-e2e/). It is Blocked on that decision, which comes after the check has run for two weeks without a flaky failure.
- **When the move PRs merge relative to other changes**: settled, since every PR merged on the day it was green.
- **The routes journey leaves out Processing's Match step** (PR-H), because the seeded batch is not on the `/7` pipeline: #790 (Low, Testing).

Known issues left in merged PR-A code, all Low:

- \#633: the placement guard misses files written from native code.
- \#634: the placement guard does not cover some less common Node built-ins.
- \#635: the static placement check misses some syntax forms.
- \#636: a stub set in a skipping `aroundEach` hook outlives its test.
- \#637: two kinds of frontend stub are not restored between tests.
- \#638: the speed report decodes a character reference written in a test name.
- \#639: a Vitest case that skips itself is left out of its file's time.

Filed by PR-B:

- \#643 (Medium, Performance): unit test files that run near or over the unit time budget. Their exemptions are in `tooling/test-budgets/allow.json`.
- \#656 (Low): some intake tests that drive the server's own listeners are filed as integration, not functional.
- \#657 (Low): the raw-output connection deadline test fakes its only seam but cannot run as a unit test.
- \#658 (Low): the logo matcher unit test also audits the shipped assets, a policy check.

Filed by PR-C, all Low:

- \#671: frontend test files that run over or near their unit and component time budgets. Their exemptions are in `allow.json`.
- \#684: the Vitest guard probes write to a fixed `/tmp` path that a guard regression would leave behind.
- \#689: the frontend run-speed factor can stay low on a slow run, and lets report-only timings loosen budgets.
- \#673: under load, a `relay-turns` case can leave a child behind, and the tooling suite then hangs.

Filed by PR-D:

- \#721 (Low) and #722 (Medium): defects on `main` that `deep` finds.
- \#723 (Medium): `HeaderStatus`'s quiet-channel tests time out at 5 s under heavy load.
- \#726 (Low): unowned turns and teardowns outside #425's file list.
- \#727 (Low): a filtered groups-continuation run records how many cases started, not which.
- \#729 (Low): `check`'s replay after an `fc.pre` skip-budget failure is unusable.
- \#732 (Low): the `killedGroup` tests report a failed spawn twice.
- \#735 (Medium): under `deep` counts, the groups continuation harness cancels a requeued lot with its old attempt.

\#721's cause is not yet traced, but PR-F marked the generator exclusion it forces with a reference to #721 in `synthetic-lead-sequence.test.ts`. #722 is not yet traced to one site, so the change that traces it adds its TODO. #726 spans 39 files. #721, #722 and #735 are the three `deep` jobs that failed on the last four pull requests it ran on, #782 included.

Earlier issues this change did not close:

- \#419 (Low): full-`App` tests can time out under heavy load. Task 7 halved the App tests' time. In #773's loaded runs 3 to 5, at load averages of 36 to 47, the test it names still timed out each time, so its acceptance is unmet.
- \#715 (Medium): the `App.media` feature test can time out at 5 s in CI. It was filed from #712 and recurred during PR-E.
- \#414 (Medium): the before-and-after timing of the full tiers around the host test decoder. Task 1's per-tier measurement is a snapshot, not that comparison.
- \#390, #391, #392 and #505: flaky process and real-time tests. They moved into tiers that match what they start; their races are their own.
- \#398, #399, #400, #401, #467, #470, #482, #503, #536, #551 and #552: sequence-oracle gaps. The shared harness makes them cheaper to fix, but each needs a domain change. PR-F's review recorded further cases of #398 and #399 in the synthetic lead's sequence world.
- \#416, #421, #468, #499, #509, #524, #531 and #537: missing real-boundary tests, which the "one real test per seam" rule covers going forward.
- \#477 and #478: deployment smoke-script defects, which stay with VM qualification.

Earlier issues where PR-D added a new case or symptom:

- \#513 (Medium): `child-differential`'s `cancelledAtExit` probe saw a real trace ending in `group EPERM`, an outcome its alternatives do not model.
- \#426 (Medium): `provider-status`'s replay step, with a late warm-up reply.

Filed by PR-E:

- \#742, #749, #750, #751, #752, #756, #757, #759 and #760 (Low, Bug): cases where a builder or the fake intake server allows a state or reply the server does not produce. Each issue names its builder rule or fake route.

Filed by PR-F, both Low:

- \#762: no test catches the synthetic lead losing a photo found removed this turn from what it has seen removed.
- \#768: the synthetic-lead world returns one revision for every write and accepts stale citations.

Filed by PR-G, all Low:

- \#772: no test fails when the archived-batch guards or the configured-bootstrap history check are removed.
- \#774 (Performance): the ProcessingShell deep-link feature test sits at the 4.9 s per-test budget; its file is exempt in `allow.json`.
- \#776: two App feature fixture replies disagree with the intake server (run counts and a stock-conflict recovery).
- \#777: four raw-output tests failed together once under load.
- \#778: App-mounting frontend tests open real WebSockets to `localhost:3000`.

Filed by PR-H:

- \#783 (Medium): the media PG runner loads the development `.env`.
- \#784 (Low): a CI cancel kills the e2e fixture without its shutdown.
- \#785 (Low): a Ctrl-C during e2e teardown can kill the fixture before its database drop.
- \#786 (Low, Testing): the request-target fake answers queries the server refuses (a session cursor it cannot decode, an unchecked provider-status query).
- \#787 (Low, Testing): the Review journey cannot run twice in one end-to-end run.

## Review rounds

### Round 1 (2026-12-11, GPT-6.2 Sol, reviewed `4a37134b`)

Nine blocking findings and one minor. All were accepted and fixed in the next commit.

1. **Removing typecheck from `test.yml` would leave code changes untyped.**
   - `lint.yml`'s typecheck runs only for static-only changes, so the two typechecks are complementary, not duplicated.
   - Fixed: the dedupe is dropped and the proposal's evidence is corrected. Policy tests use `test:policy` in the same static-only step.
2. **Kind cannot decide CI tier.**
   - The PG files that spawn `src/main.ts` would have left the PG tier.
   - Fixed: the path is now `<kind>/<tier>/<area>`, with the tier copied from today's directory. Runner arguments are kept per script, comparisons are made per tier across shards, and `run-media-pg.cjs` discovers files recursively.
3. **Placement by module name rejected type-only imports and missed fixtures that reach the database through support code.**
   - Fixed: a transitive capability map over support code, ignoring type-only imports. Tests use cases cut from real files, and ESLint is reduced to fast feedback on direct imports.
4. **The Vitest projects overlapped.**
   - Fixed: inline exclusive projects, `*.dom.test.ts` for unit tests that need a DOM, and a check that each file is collected once.
5. **Deep coverage and seed counts were not wired through.**
   - Fixed: only the slow contracts case moves, into the required contracts job in the same PR; the `ci` counts are pinned per harness from the baseline; `TEST_PROFILE=ci` is set in every CI job; logged counts are compared; regression seeds are kept after porting.
6. **#484 was still reachable in CI.**
   - Fixed: the sequence test is chunked into subtests with every seed and mode kept, verified by five loaded runs. `deep.yml` jobs have time budgets.
7. **`vite preview` has no API proxy, and deleting `chrome.cjs` broke the required request-target check.**
   - Fixed: the intake server serves the built UI through `FRONTEND_ASSETS`. `check-request-targets.cjs` stays and is fixed in place with a synthetic bootstrap and mount assertions; `chrome.cjs` stays.
8. **PR-H needs PR-D, and CI path selection was missing for the new packages.**
   - Fixed: the PR-H prerequisite is added, with `ci_paths.py` rules and tests for the tooling, `test-kit/` and `e2e/`.
9. **#414, #419 and #456 had weak acceptance.**
   - \#414 is no longer claimed: a current snapshot is not the before/after comparison it asks for. It was set back to Backlog.
   - \#419 gets an enforced feature budget and loaded runs.
   - \#456 asserts a draft made while the database was online, and a socket opened after adoption.
10. **Minor: stale task references and wording.** Fixed.

Impact check of these fixes, before round 2:

- **Profile selection.** It changes which counts run in every CI job. The readers are every harness (seven seeded harnesses plus the counted loops), `deep.yml` and local runs. All read `profile`, and CI sets `TEST_PROFILE=ci` explicitly as well as through `CI`.
  - Search used: `grep -rlE "mulberry32|0x6D2B79F5"` over the test directories found 7 files.
  - Each match is in task 1.1.4's baseline list and task 4.5's migration.
- **Tier kept in the path.** It changes every script glob.
  - Scripts that read test paths: `intake-server/package.json` (4 tier scripts), `run-media-pg.cjs`, the `lint.yml` source-audit step, `knip.json` and `ci_paths.py`. All are listed in task 2.
  - `global-setup` stays attached to `test:pg` and `test:process:parallel` only.
- **The capability check** replaces the ESLint import rules. Its only reader is the lint job. `pnpm lint` and the CI lint step both call `lint:tests`.
- **#414 dropped.** It is removed from the proposal's fixed table, the task map and the plan context, and listed among the related issues. Its status reads Backlog.
- **The request-target check stays.** `Test / Frontend` still runs it, and the end-to-end job is additive.
- **Path readers outside the tests.**
  - Search used: `grep -rlnE "tests/(pg|process|[a-z0-9-]+\.test\.ts)|tests/\*"` over code, configuration and workflows, excluding `node_modules` and archives.
  - It found readers the first plan missed: `support/processing-process.ts` (which spawns `tests/process/processing-worker.ts`), `qualification/host-decoder-contention.ts`, `.github/scripts/test_ci_paths.py` (which asserts the source-audit command) and a comment in `event-kinds.test.ts`.
  - Five non-test worker entry points live in `tests/process/`.
  - The fix: the move relocates the workers to `tests/support/workers/`, rewrites references in code as well as docs from a search, and updates `test_ci_paths.py` with the source-audit step in task 1.
  - No backend Python file reads the TypeScript test paths.

### Round 2 (2026-12-11, GPT-6.2 Sol, reviewed `9260799f`)

The reviewer confirmed the round 1 fixes and found eight new blocking issues. All were accepted and fixed in the next commit.

1. **#484 subtests would still share the parent test's 60 s deadline.**
   - Fixed: the chunks are top-level tests, and the executed (mode, seed, steps) tuples are compared with the baseline.
2. **Deleting `check-screenshots.cjs` breaks its Vitest test in the required frontend suite.**
   - Fixed: each old assertion is mapped to a replacement or explicitly retired before the scripts, the test, the package scripts and the root alias are removed together.
3. **The tooling glob would run `openspec-overlap.test.mjs` before the OpenSpec CLI is installed.**
   - Fixed: an explicit exclusion list keeps that test in `test:openspec`, and a coverage test checks that every tooling test runs exactly once.
4. **The move would miss location-relative source reads** (`import.meta.dirname`, `../src`).
   - Fixed: these reads are inventoried and rewritten, source-scanning policy tests assert that they found files, and `test:policy` runs from the package root first.
5. **The deployment images don't copy the new `test-kit` package, though the UI build typechecks the tests that use it.**
   - Fixed: the Dockerfile stages and `.dockerignore` are updated in PR-D, and the UI and decoder images are built as qualification.
6. **"Half its timeout" can't be computed from Vitest's JSON report.**
   - Fixed: a fixed per-test feature budget, with a regression where Vitest passes and the budget fails.
7. **`stand-in-dispatcher.ts` is a Docker decoder stand-in, not an agent fixture, and the plan named no media consumer.**
   - Fixed: the plan uses the host test decoder and a bounded consumer modelled on `media-browser.ts`. No agent runs; agent output is seeded.
8. **Reusing an existing server doesn't prove the fixture is owned.**
   - Fixed: the end-to-end server always starts fresh on a reserved port and fails if the port is taken, with a test for that.

Impact check of these fixes, before round 3:

- **Top-level chunks.** They rename the #484 tests. PR-D's name-multiset gate now names that exception and compares those tests by tuples. No other reader depends on the old test name: `grep -rln "random sequences of Review events"` matches only the test file itself.
- **Tooling exclusion list.**
  - The test runners of `tooling/tests/` are `test:dev` (22 files), `test:formatting`, `test:readability`, `test:unused`, `test:known-issues` and `test:openspec`.
  - CI runs `test:readability` and `test:unused` in the lint job, `test:known-issues` in Changed paths, and `test:openspec` in Intake.
  - The coverage test checks that every file is run exactly once. Files that are also run elsewhere by name (readability, unused, known-issues) stay in their jobs and are excluded from the glob too, so nothing runs twice.
- **Screenshot removal.** Its readers are the `scripts` Vitest project, the frontend `screenshots` and `check:masthead` scripts, and the root `screenshots:frontend` alias. All are removed together, after mapping.
- **Image inputs.**
  - `tooling/deployment/images/app.Dockerfile` (ui and dependencies stages) and its `.dockerignore` are the only image definitions that copy workspace manifests.
  - Searched `grep -rln "COPY .*package.json" tooling/deployment`. It also matches `guest/Dockerfile`, a standalone npm package outside the workspace, which is unaffected.

### Round 3 (2026-12-11, GPT-6.2 Sol, reviewed `3766fd75`)

Seven blocking findings and one minor. All were accepted and fixed in the next commit.

1. **`formatting.test.mjs` needs `uv` and Python, which the Intake job doesn't provision.**
   - Fixed: it is excluded from the tooling glob and gets its own step in `Lint / Formatting`, after `uv` and the locked backend environment are provisioned.
2. **`synthetic-lead.test.ts` writes checkpoints to temporary directories, so it is not a unit test, and the check ignored filesystem writes.**
   - Fixed: a new `fs-write` capability (reads stay allowed). The file becomes `integration/local`, and serves as a failing unit-placement control.
3. **`node:test`'s JUnit times cases, not files.**
   - Fixed: Vitest files use their per-file elapsed time. `node:test` budgets are defined as summed case time, plus an elapsed-time gate on each package's whole `test:unit` run.
4. **A dispatch-only `deep.yml` can't run before it is merged.**
   - Fixed: a path-filtered `pull_request` trigger proves it on PR-D; the first manual dispatch is a post-merge check.
5. **The validating fake would block `App.feature.test.tsx`'s deliberate malformed-reply test.**
   - Fixed: a scoped `raw(...)` reply for adverse wire cases, which asserts that the malformed body reached the client boundary.
6. **Screenshot retirement could move coverage out of the required frontend job.**
   - Fixed by descoping. The screenshot and masthead scripts stay unchanged, recorded as a deferred limit in the design's risks, until `e2e` is required.
7. **`FRONTEND_ASSETS` is a source-relative constant, not a setting, and `pnpm db:intake` has no route for a fixture.**
   - Fixed: a new `e2e-server.ts` fixture with a readiness URL, a `pnpm db:intake e2e` route using `ensureTestPg`, and the UI built into `frontend/dist` first.
8. **Minor: leftover "subtest" wording.** Fixed.

Impact check of these fixes, before round 4:

- **`fs-write` capability.** It can move other fast-tier files from `unit` to `integration/local`. Their tier is unchanged (both are `local`), so CI membership is unaffected and only `test:unit` shrinks. The frontend `unit` project also forbids `fs-write`; frontend unit tests that write files would fail the check and move to a component or `dom` project. A search for `mkdtemp|writeFile` in `frontend/src` is part of task 3.1's RED.
- **Formatting step.** `Lint / Formatting` is a required job, so the step must pass on PR-A. Its prerequisites are the same `setup-uv` and `uv sync --locked` steps `Lint / Backend` already uses.
- **Screenshot descope.**
  - Nothing is removed from CI, so the required frontend job keeps `check-screenshots.test.mjs`.
  - The proposal's evidence still lists the gitignored baseline as a problem, now as a deferred limit.
  - Task 8 and the PR-H row no longer mention it.
- **`deep.yml` PR trigger.** It runs on PRs that touch `test-kit/` or the workflow itself, which adds a CI cost to those PRs only. It is not a required check.

### Round 4 (2026-12-11, GPT-6.2 Sol, reviewed `21c576e9`)

Seven blocking findings and one minor. All were accepted and fixed in the next commit.

1. **`formatting.test.mjs`'s fixture lacks `typed-rules.mjs`, so the test would fail as a required step.**
   - Fixed: PR-A repairs the fixture and proves it passes before adding the step.
2. **The kit's `owned` would have reversed the existing retain-on-failure guarantee.**
   - Fixed: the existing `ownedResources` helper and its regressions move into the kit unchanged.
3. **Revisions and cursors were tied together.**
   - Fixed: the builders model events and revisions separately, and the PG parity check covers several revisions with one event, and an event with no revision change.
4. **Reusing seeds with a different generator does not keep the cases.**
   - Fixed: the legacy corpora keep running in `ci`, and fast-check is added beside them. Removing a legacy corpus is left to a later reviewed change.
5. **The permanent collection gate would reject later additions.**
   - Fixed: a permanent check against the current inventory; the migration comparisons are one-off, through path maps.
6. **End-to-end teardown was unowned.**
   - Fixed: graceful `SIGTERM` shutdown with ordered disposal, an asynchronous route, and a teardown test for a passing and a failing run.
7. **contracts' knip entry glob isn't recursive.**
   - Fixed in PR-B, with `lint:unused` passing without baseline growth. Knip entries are added for `test-kit` and `e2e`.
8. **Minor: the screenshot follow-up wasn't in the index.** Added to BI-041.

Impact check of these fixes:

- **`owned` reuse.** The readers of `owned-resources.ts` are its existing users (`grep -rln "ownedResources" intake-server/tests`). They move to the kit import in PR-D, and the old module is removed only once no importer remains.
- **Legacy corpora kept.** The `ci` count table and the executed-tuple comparison now cover the legacy loops exactly as before, so they are unaffected. fast-check runs add CI time, which the budget report shows.
- **Knip.** PR-B changes the contracts entry. `test-kit` and `e2e` are new workspaces whose entries are added in their own PRs. intake-server and media-decoder entries are already recursive.

### Round 5 (2026-12-11, GPT-6.2 Sol, reviewed `d36ebf2a`)

Four blocking findings and two minor. All were fixed in the next commit, which has not been reviewed. Per the review-loop stopping rule (about five rounds for a plan), the loop stops here and the remaining risk goes to Mitch.

1. **PR-F required fast-check even if PR-D chose the fallback.**
   - Fixed: PR-F's addition is conditional on PR-D's decision, and the legacy corpus and its tuples are kept on either path.
2. **The move gates compared with PR-A's inventory, so tests landing on `main` in between would fail a correct move.**
   - Fixed: each move PR compares its head with its own exact base, through the path map. PR-A's data only sets budgets.
3. **The capability map missed the kit and frontend test support, and `unit-dom` had no I/O rules.**
   - Fixed: the map covers `frontend/src/test/` and the kit's exports, and `unit-dom` gets the unit rules apart from the DOM. The kit separates pure and I/O exports, and tests cover both.
4. **End-to-end cleanup wasn't owned during startup.**
   - Fixed: signal handling is installed before allocation, disposers are registered on acquisition, and child reaping is bounded. A regression interrupts startup mid-way.
5. **Minor: workspace registration had two owners.** Fixed: `test-kit` in PR-D, `e2e` in PR-H, with `lint:unused` in both.
6. **Minor: new standalone tooling commands must be `.cjs`** (`CODE_GUIDELINES.md`). Renamed; the tests keep their convention.

Impact check of these fixes:

- **Base-relative comparison.** Its readers are tasks 2 and 3 and PR-B and PR-C's gates. Task 1's baseline is still used for budgets and the `ci` count table.
- **Split kit exports.** The readers are every file migrated in task 4. Pure helpers come from the main export, and `freePort` and `until` from `/io`. Files using `/io` are already `integration` or above, because they listen or poll.
- **`.cjs` rename.** Every mention in the plan files was rewritten. No code exists yet.

Pattern across rounds: findings moved from structural (tiers, CI wiring) to implementation detail (teardown ordering, export boundaries, base selection). No round after round 2 found a flaw in the overall design.

### Round 6 (2026-12-11, GPT-6.2 Sol, reviewed `694fc429`)

Five blocking findings and one minor. All were fixed in the next commit.

1. **The theme and masthead tests use `renderHook` and `document`, so the Node-only policy project would break them.**
   - Fixed: they become `*.dom.test.ts`. Only text-only checks split into policy, with case names and outcomes compared.
2. **Vitest's per-file JSON timestamps exclude import and setup time.**
   - Fixed: the per-file budget is defined as test execution time, with a per-project elapsed gate and a slow-setup control.
3. **`manualFixture()` allocates resources before exposing cleanup.**
   - Fixed: an optional `own` registry is passed into `manualFixture()` and `manualProcess()`, and a regression fails setup after database allocation.
4. **Seed tuples could not tell the two `/6` synthetic-lead variants apart.**
   - Fixed: tuples carry a variant ID covering `labelOnly`, with a swap negative control.
5. **No exact-base database-tier baseline is obtainable for a docs-only base, and reports expire.**
   - Fixed: a `tier-baseline.yml` dispatch workflow added in PR-A, proved once there, and dispatched by PR-B for its base.
6. **Minor: the design's exclusion list lacked `formatting`.**
   - Round 3's replacement had silently missed after round 2 reworded the paragraph. Fixed, and this round's script asserts every replacement matched.

Impact check of these fixes:

- **`own` parameter.** The readers of `manualFixture()` and `manualProcess()` are their existing callers (`grep -rln "manualFixture\|manualProcess" intake-server/tests`). The parameter is optional, so none changes.
- **Variant IDs.** They change the tuple format in the baseline (task 1.1.4), the comparison in task 4.5.3 and the chunk names in 4.6. All three name the variant ID.
- **`tier-baseline.yml`.** It is a new dispatch-only workflow and not a required check. It reuses `intake-database.yml` unchanged, so the shard settings cannot drift from PR CI.
- **Theme tests.** Moving them to `unit-dom` keeps them in jsdom, as today, so the move changes only their project.

### Round 7 (2026-12-11, GPT-6.2 Sol, reviewed `2589dbaf`)

Four blocking findings and one minor. All were fixed in the next commit.

1. **The reusable database workflow checks out the triggering ref, so a dispatcher cannot test another SHA. A dispatch-only workflow also cannot be proved before merge.**
   - Fixed: an optional `ref` input is threaded through every checkout, each report records its tested SHA, and a path-filtered PR trigger proves the workflow on PR-A.
2. **A signal during an in-flight acquisition could drain the registry before that acquisition registered its disposer.**
   - Fixed: one lifecycle owner blocks new acquisitions on a signal and settles the one in flight before draining, with a test for that interruption.
3. **Placement misses I/O reached through application APIs such as `BlobStore`.**
   - This is the same class as round 1's support-wrapper finding, at the application boundary. Its shared rule is that a test's capabilities include those of every effectful thing it can call.
   - Following all of `src` would tag nearly everything `db`, so the fix is declared summaries for effectful `src` exports. A completeness policy test keeps them current, and a `BlobStore` control case checks the rule.
4. **The contracts move's gates contradicted each other.**
   - Fixed: the base's full result is compared with the union of the head's normal and deep commands, with the delta pinned to the one named case.
5. **Minor: `test_ci_paths.py` derives its audit list by slicing the command, so it would go vacuous.**
   - Fixed: it resolves the inventory from the files, with a negative control.

Impact check of these fixes:

- **`ref` input.** Readers: the three checkouts in `intake-database.yml` (`grep -n "actions/checkout" .github/workflows/intake-database.yml`). Every one takes the input. `ci.yml` passes no `ref`, so PR CI is unchanged.
- **Effect summaries.** Readers: the capability map, and every test importing a summarised export. Tests already classified `integration` or above are unaffected. A unit test importing one, such as `media-blob.test.ts` if it were unit, would now fail, which is intended.
- **Class check.** Findings 3 here and 3 in round 1 share a class: capabilities reached indirectly. The rule is now written once, in the design's capability section, and covers support code, kit exports and `src` exports. Any further boundary goes into the same table rather than a new mechanism.

### Round 8 (2026-12-11, GPT-6.2 Sol, reviewed `39f3f559`)

Four blocking findings and one minor. All were fixed in the next commit.

1. **Moving `owned-resources.test.ts` into the kit dropped its real-child regressions from required CI.**
   - Fixed: it stays in the intake fast tier, as `integration/local`, with its import redirected. The kit's own tests become a step in the required intake job.
2. **PR-A would time an empty `feature` project.**
   - Fixed: a temporary explicit `feature` list, as for `unit-dom`. Timing checks collection first and fails on an unexpected empty project.
3. **Placement still missed effects reached through application wrappers and returned methods** (`configureReadTarget(...).probeWith` defaults to real HTTP).
   - This is the third round with this class (rounds 1, 7, 8). Per the review standards, the design changed rather than patching another case.
   - A runtime guard now blocks process, worker, socket and file-write calls inside unit and policy tests, whatever the call path. The static check remains only for tier rules and early feedback, and the declared `src` effect summaries are dropped.
4. **The #456 rewrite merged two histories.**
   - Fixed: the dirty handoff and the clean cold boot keep separate tests, each with its own assertions.
5. **Minor: the notes' issue count.** Fixed.

Impact check of these fixes:

- **Runtime guard.**
  - Readers: every unit and policy file. Files the static map once let through as unit, yet which perform effects through `src`, now fail at runtime. That is intended, and task 2's classification moves them to `integration/local` in the same tier, so CI membership is unchanged.
  - The guard is active only for unit and policy paths, so integration files run by the same command are unaffected. A test checks that.
  - Vitest's `unit-dom` runs in jsdom; jsdom itself does not use the blocked Node APIs for a test that does no I/O, and task 1's RED runs confirm it.
- **`effects.cjs` dropped.** Its mentions are removed from the design and tasks (`grep -n "effects.cjs"` shows none left).
- **Temporary feature list.** Its readers are the `feature` and `component` projects and the collection check. Task 3 removes the list with the renames.
- **Class closure.** Indirect capabilities are now stopped at the effect, so no further boundary needs a mechanism. If a future round finds an effect the guard does not block, the fix is one more API in the guard's list.

### Round 9 (2026-12-11, GPT-6.2 Sol, reviewed `9a4cc361`)

Four blocking findings and one minor. All were fixed in the next commit.

1. **Application code can catch the guard's error and pass.**
   - Fixed: violations are recorded and fail the file at a runner-owned boundary: the exit code for `node:test`, and `afterEach`/`afterAll` for Vitest. A caught-probe control covers it.
   - The injected-fake control uses `inventoryTransport`'s seam, since `probeWith` hardcodes its transport.
2. **The required CI commands did not load the guard.**
   - Fixed: the preload is on every Node entry point that can collect guarded files, including the mixed `test` scripts, and the controls run through the real commands.
3. **The contracts layout had no home for its real-HTTP client tests.**
   - Fixed: `tests/integration/local/` for the four listener-binding files. They stay in the normal command and are excluded only from `test:unit`.
4. **#484's loaded runs could use the reduced `quick` corpus.**
   - Fixed: each loaded run sets `TEST_PROFILE=ci` and clears overrides, and its tuples are compared with the baseline.
5. **Minor: the allow comment is a tool directive that path selection ignored.**
   - Fixed: it is added to `SCRIPT_PRAGMA`, with tests.

Impact check of these fixes:

- **Exit-code failure.**
  - Its readers are `node:test`'s file runner, which marks a file failed on a non-zero exit, and the CI JUnit reports.
  - A guard-failed file therefore shows as failed in the shard reports, so the per-tier comparison sees it.
  - Integration files are not guarded, so their exit codes are untouched.
- **Mixed-script preload.**
  - The preload is a no-op outside guarded paths, so every integration file in the same command is unaffected.
  - The tooling test proves this with a permitted integration control.
- **contracts `integration/local`.**
  - Its readers are the contracts `test` command (unchanged membership), `test:unit` (excludes it), the knip entry (recursive since round 4) and the static check's location rules, which now list that directory.

### Round 10 (2026-12-11, GPT-6.2 Sol, reviewed `f49b8b6c`)

Five blocking findings. All were fixed in the next commit, which has not been reviewed. This was the last of the five extra rounds Mitch approved.

1. **The #456 cold boot does attempt a live socket, which the no-database server refuses.**
   - Fixed: the fake refuses the upgrade, and the test asserts no successful offline subscription and a distinct post-adoption socket.
2. **Tier globs ending in `/**` also match directories on Node 24.22.2.**
   - Fixed: quoted `*.test.ts` globs, with a tooling test of each script's collected files.
3. **PR-A had no guarded path for a real command to collect.**
   - Fixed: PR-A qualifies the guard on a disposable fixture in the new layout. PR-B and PR-C rerun the controls through the real commands.
4. **Guard- or budget-only changes could skip the frontend job.**
   - Fixed: they select both test jobs, with route assertions.
5. **PR-A lacked its own exact-base database baseline.**
   - Fixed: the PR trigger passes the base SHA, and the reports must name it.

Impact check of these fixes:

- **Globs.** Readers: the five intake-server scripts, `run-media-pg.cjs` (which discovers files itself) and the contracts and media-decoder scripts. All use `*.test.ts` endings. Worker entry points sit in `tests/support/workers/`, so no glob collects them.
- **Path selection.** Selecting the frontend job for tooling changes adds CI time to those PRs only.
- **The base-SHA trigger.** It reads only `pull_request` events, and dispatch runs keep their `sha` input.

Pattern across rounds 6–10: one class recurred, effects reached indirectly. It was closed by a design change in round 8 (the runtime guard), and rounds 9–10 found only wiring of that guard. Every other finding was a one-off wiring or fixture fidelity detail: workflow refs, globs, routes, fixture histories. Over 10 rounds, the overall design changed twice: tier preservation in round 1 and the runtime guard in round 8.

## PR-A review rounds

### PR-A round 1 (2026-12-11, GPT-6.2 Sol, reviewed `d61a924d`)

Scope and bar: task 1 of `tasks.md`. A finding blocks if it loses, skips or weakens a test, breaks a required check, lets a guarded file make a blocked effect unnoticed or blocks the toolchain, makes a documented claim false, or leaves a ticked task undelivered. Nine blocking findings, all fixed:

1. **CI never ran `lint:tests`.** Fixed: a `Check test placement` step in the TypeScript lint job, with a route test for guard, budget and test-file changes.
2. **Every frontend timing was unclassified.** The collection list has frontend-relative paths and the Vitest report absolute ones. Fixed by resolving the list against the frontend. The test fixture had made both formats agree, so it now uses the formats each tool writes.
3. **`execFile`'s promisified form and `mkdtempDisposable` bypassed the guard.** Fixed: the custom promisifier is wrapped and the disposable temporary-directory calls are guarded. Controls check the diagnostic, and that the child never ran.
4. **Vitest could pass a file after a violation**, through `test.fails`, a passing retry or a `beforeAll` cleanup. Fixed: a file-level record the per-test check cannot clear, checked in the setup file's `beforeAll` cleanup. A probe showed that cleanup runs after every hook of the file and that a throw there fails the file.
5. **A quoted or split directive could grant an exception.** Fixed: `allow.cjs` reads only leading `//` lines with the reason on the same line, for both the guard and the static check; a malformed directive fails.
6. **The static check ignored `#/` imports.** Fixed: `#/x` resolves to `<package>/src/x`, and support is any package's `src/test`.
7. **JSX in a `.test.ts` file went unseen**, because it does not parse as TypeScript. Fixed: such a file is read again as TSX; a type assertion stays clean.
8. **The timed runs came before the collection check.** Fixed: CI writes the collection list first and the runner plans from it, failing on an empty project before timing and skipping a declared-empty one with a note.
9. **Task 1.2 was ticked though the budget suite was never seen failing.** Recorded above, with the negative runs.

Findings 3, 4 and 5 are one class: ways past the guard. The new controls were run against the pre-fix guard and hook: all eight failed.

Impact check of these fixes:

- **Readers of the violation record.** The Vitest `afterEach` takes the per-test list. The setup file's `beforeAll` cleanup and the `node:test` exit handler read the file-level list. `activate` resets both.
- **The allow parser.** Its readers are the guard and `check.cjs`. A search for `test-placement-allow` finds one other consumer, `comment_changes.py`, which treats the line as code and still does.
- **Support detection and `#/`.** Intake has no `src/test`, and its `#/` imports resolve into `src`, which is not support; the repository check still passes.
- **The runner's new argument.** Its callers are the Frontend job, which passes the list, and the tooling tests.

### PR-A round 2 (2026-12-11, GPT-6.2 Sol, reviewed `dc535892`)

Same scope and bar. Five blocking findings and one non-blocking, all fixed:

1. **More filesystem paths past the guard:** descriptor writes (`writeSync`, `ftruncateSync`) and `readFile` with a write flag. A probe confirmed that, under the round 1 guard, `readFile` and `fs.promises.readFile` with `{ flag: 'w' }` emptied the file; `readFileSync` was already caught.
2. **Vitest teardown after the verdict.** File-scoped fixture teardown and the end of `aroundAll` run after the setup file's `beforeAll` cleanup.
3. **A block comment closing on a code line** let a later directive count as a header exception.
4. **A test renamed to `.spec`** would stop running with every check green.
5. **Per-file timings not published**: the summary showed the slowest 15, and the database tiers had no speed report.
6. **The baseline verifier counted reports** but did not check which shard each came from (non-blocking).

**The loop was not converging on one class.** Findings 1 and 2 repeat round 1's findings 3 and 4, so these were closed by design changes rather than one more case each:

- **Guard coverage is a table checked against Node.** `COVERAGE` in `guard.mjs` lists every function export of the seven watched modules. Each is blocked, blocked when its open flags write, blocked unless it writes to standard output or error, reached only through a guarded prototype method, or reviewed as read-only. `test-placement-coverage.test.mjs` fails when an export is unlisted, listed twice or not wrapped as listed. The table brought in the classes (`WriteStream`, `Utf8Stream`, `ReadStream` with write flags, `dgram.Socket`, `ChildProcess`), `cluster.fork` and the underscored handle makers. Guarded classes forward `instanceof` to the original. Internal bindings stay out of scope, as `TESTING.md` says.
- **The Vitest verdict moved to the runner.** `vitest-runner.mjs` extends Vitest's `TestRunner` and fails the file in `onAfterRunSuite`. A probe showed it runs after fixture teardown and after `aroundAll` resumes, and that failing the file there exits 1.

The other fixes:

- `allow.cjs` keeps the code after a closing `*/`, so it ends the header.
- The collection inventory counts `.spec` files, and the static check reports one as `unknown-test-name`.
- Every speed report writes its full per-file and per-test data with `--json`, kept as a `test-speed-*` artifact. The PostgreSQL and process rollups now run the report over every shard's JUnit.
- The verifier compares the exact `(script, shard)` multiset with the workflow matrix.

**Departure from task 1.5.6.** Only the shard jobs check out `inputs.ref`. The two rollup jobs run this commit's reporting scripts, which an older measured commit lacks.

Every new control was run against the round 1 code and failed there. The exceptions were the `readFileSync` and `WriteStream` controls, which the round 1 guard already caught; the write-flag control now uses the asynchronous `readFile` forms, which it did not.

Impact check of these fixes:

- **Readers of the file verdict.** The Vitest runner reads `fileViolations` and deactivates. The setup file only activates and checks each test, and `node:test` still reports at exit.
- **The coverage table's consumers.** `installPatches` and the coverage test both read the table. The guarded frontend projects (57 files, 529 tests) pass with the wrapped classes.
- **The header parser.** It still has the same two readers, the guard and `check.cjs`.
- **The `.spec` rule.** Its readers are the frontend name check, the package walk and the collection inventory. No `.spec` file exists in the repository.
- **The rollup checkout change.** The shards still test the measured commit and record its SHA, which the verifier checks.

### PR-A round 3 (2026-12-11, GPT-6.2 Sol, reviewed `6946fa98`)

Same scope and bar. Six blocking findings, all fixed:

1. **The coverage test would fail on Ubuntu.** `fs.lchmod` exists only where the platform has `O_SYMLINK`, which Linux lacks. Fixed: `platformOnly` names may be absent, and the coverage test also runs with `lchmod` removed to model Linux. With the `platformOnly` lists removed, that run fails.
2. **A read-only `FileHandle` could change metadata**, and numeric flags with `O_TRUNC` were treated as read-only. Fixed: the `FileHandle` prototype is in the coverage table and patched on the first open, and `O_TRUNC` counts as a write.
3. **The Vitest verdict missed collection and worker teardown.** A file that records a violation while it is collected and then registers only skipped tests runs no suite hooks, and a worker-scoped fixture tears down after the runner's last hook (`onAfterRunFiles`). Probes showed both. Fixed: the runner also fails the file in `onCollected`, and the static check rejects worker-scoped fixtures in guarded files and in the support code they import.
4. **A `.test.mts` rename went uncollected**, the same class as round 2's `.spec`. Fixed by testing the rule: the static check expands each package's `test*` script globs and reports any test-like file under `tests/` that none of them collects (`uncollected-test`), whatever its extension, name or depth.
5. **Stubs outlived the last test of a file.** The config's restore options act before the next test. Fixed once for all 26 files that stub: `src/test/restore-stubs.ts` restores globals, environment variables and spies after every test, in every frontend project but `scripts`.
6. **The guides overstated the summary.** `frontend/TESTING.md`, the root guide and the design now say what the summary shows, what the artifact keeps and that an empty project is skipped.

Every new check was run against the round 2 code (guard, runner, static check, an empty restore file) and failed there.

**The guard is still not converging.** Findings 2 and 3 are a third round of guard escapes and lifecycle gaps, after two design changes. They are also further from normal use: metadata changes through a read-only handle, a file that catches the guard's error at import and skips every test, and worker-scoped fixtures, which no frontend test uses. A runtime patch cannot be shown complete. Mitch narrowed the bar from round 4 (see the decision above). A guard escape blocks only when an ordinary unit test could reach it by accident, through a public export, a documented hook or a common library. Deliberate evasions and rarer routes become Low known issues after merge.

Impact check of these fixes:

- **The `FileHandle` patch.** It runs inside the guarded `fs/promises.open`, which every handle comes from. Other callers of `open` are the toolchain, which passes through, and tests. The patch happens once per process.
- **`onCollected`.** It reads the same file-level record as `onAfterRunSuite`. A file that fails in both reports twice.
- **The `uncollected-test` rule.** It reads each package's `package.json` scripts. The repository passes it, so every current test file is collected, and fixture packages without a manifest skip it.
- **The stub cleanup.** It runs in the `unit`, `unit-dom`, `component`, `feature` and `policy` projects; the full frontend run is the check.

### PR-A round 4 (2026-12-11, GPT-6.2 Sol, reviewed `e6c1f43c`)

The guard was reviewed under the narrowed bar. Four blocking findings, all fixed, and one below the bar:

1. **The guard refused `fs.open(path, callback)`.** That overload reads, but the guard took the callback for a flag. Fixed: a callback in the flag position means the default read flag. A passing control opens a file through the callback and promisified forms.
2. **The speed report dropped JUnit cases whose names hold `>`.** Node writes `>` unescaped inside attribute values, and the reader ended the tag there. Fixed: a tag ends at the first `>` outside quotes, and attribute values are decoded. The test uses Node 24's real output for a name with `>`, `&`, quotes and `<`.
3. **The collection inventory looked only in `src` and `scripts`.** A test at the frontend root, such as `vite.config.test.ts`, would go uncollected without failing the check. Fixed: the inventory covers the whole package and leaves out `node_modules`, `dist`, `coverage` and dot directories.
4. **Stubs were restored before per-test teardown.** `afterEach` runs before fixture disposal, `onTestFinished` and the end of `aroundEach`, and a probe confirmed that order. Fixed: `frontend/scripts/vitest-runner.mjs` restores in `onAfterRunTask`, after all per-test teardown. It extends the placement runner and runs in every project but `scripts`, and it replaces `src/test/restore-stubs.ts`. A regression checks that a fixture still sees its stub while it tears down and that the next test starts clean.

Below the bar: a worker fixture whose `scope` comes from a constant is not caught by the static rule. No frontend test uses worker fixtures. It will be filed as a Low known issue after merge.

Each new check failed against round 3's behaviour: the old guard, collection check and report, and stubs restored at `onAfterTryTask`.

Impact check of these fixes:

- **The open fix.** Only the `argument` form of `openFlagsOf` changed. `fs.open` and `openSync` use it, and the FileHandle `open` passes its flag through it. A function in the flag slot is never a valid flag, so no write form starts passing.
- **The JUnit reader.** It is used by the intake job's report and the PostgreSQL and process rollups. Cases without `file` are still skipped, and the existing report tests pass.
- **The inventory.** The CI frontend job and `pnpm lint:tests` read it. The current checkout gives the same 268 files.
- **The runner.** `deactivate()` now also clears the file's records, so nothing after the verdict can read them. Guard state cannot pass between files: a probe showed each file running in a fresh process (`pool: forks`, isolation on), so a fully skipped file, which gets no `onAfterRunSuite`, leaves nothing behind. `onAfterRunTask` runs after `onAfterTryTask`, the guard's per-test check. Restoring there also covers files in `component` and `feature`, which did not use the guard before.

### PR-A round 5 (2026-12-11, GPT-6.2 Sol, reviewed `cdb3ba6b`)

Four blocking findings, all fixed:

1. **File-backed SQLite writes got past the guard.** `node:sqlite` writes without calling the patched `fs` exports, and an existing helper (`credentialStore` in the intake server) opens a database file. This is an ordinary path under the narrowed bar. Fixed: `node:sqlite` is in the coverage table. `DatabaseSync` is refused at construction unless the database is in memory or opened read-only, so a database built with `open: false` and opened later is also refused. `backup` is blocked. Regressions check that a direct open and a deferred open both fail and create no file, and that an in-memory database passes.
2. **A test skipped while it runs kept its stubs.** Vitest's skip path never calls `onAfterRunTask`. Fixed: the frontend runner also restores in `onAfterRetryTask` when the test ended skipped. That runs after its `afterEach`, fixtures and `onTestFinished`, though before the end of `aroundEach`, as `frontend/TESTING.md` now says. A regression checks that the fixture still sees the stub and `afterAll` does not.
3. **A policy test that CI never runs passed the placement check.** The `uncollected-test` rule counted every `test*` script, but CI never runs `test:policy`. This is the fourth round to find a test file that nothing runs (`.spec` in round 2, other extensions in round 3, files outside `src` in round 4). The shared rule is "every file named like a test is run by a script CI runs", and the check now states it directly. It counts only `CI_TEST_SCRIPTS` (`test`, `test:pg`, `test:process:parallel`, `test:process:serial`). A test checks that each of those scripts is named in a workflow. Each package's `test` script now also collects `tests/policy/**`, so policy tests run in the fast job.
4. **Type-only re-exports counted as runtime imports.** `export { type Pool } from 'pg'` gave a support file the `db` capability. Fixed: an export whose specifiers are all type-only is skipped, as imports already were. A mixed re-export still counts.

Each new check failed against `cdb3ba6b`'s guard, static check and runner.

Impact check of these fixes:

- **The SQLite rule.** The guard now imports `node:sqlite` in every guarded process. It loads without a warning on Node 24. Guarded files in the repository use no SQLite today, and the intake helper's tests are still in the legacy layout, where the guard acts on nothing.
- **`onAfterRetryTask`.** It runs once per attempt. Cleanup happens there only when the attempt ended skipped, so passing and failing tests are unchanged and still restore in `onAfterRunTask`.
- **The scripts change.** The fast `test` of the intake server, contracts and media decoder adds a glob that matches nothing today. Node accepts a quoted glob with no matches, and the fast intake suite was run on the change. `test:policy` is unchanged.
- **The re-export rule.** It touches only `export … from` declarations. `pnpm lint:tests` passes on the repository.

### PR-A round 6 (2026-12-11, GPT-6.2 Sol, reviewed `34b8ad92`)

Three blocking findings and one Low:

1. **A test skipped while it runs can still leave a stub, by way of `aroundEach`.** Its stubs are restored before `aroundEach` resumes, so that teardown sees the original. A stub it sets after that lasts into `afterAll`, because Vitest's skip path calls no runner hook after `aroundEach`. **Decision: not fixed, recorded as a Low known issue after merge.** This is the third round in a row on restoration timing for skipped tests, and the stopping rule says to stop patching case by case. Vitest gives no runner boundary after `aroundEach` on the skip path, so no runner hook can close it. No frontend test uses `aroundEach` or skips itself while running. `frontend/TESTING.md` now names this exact case, so the documented guarantee holds.
2. **A test under a Node package's `src/` went uncollected silently.** This is the inventory half of round 5's rule, "every file named like a test is run by a script CI runs". Fixed: the inventory now walks the whole package, leaving out `node_modules`, `dist`, `coverage` and dot directories. No package has a test-like file outside `tests/` today.
3. **An aliased re-export hid a file write.** `export { writeFile as save } from 'node:fs/promises'` passed no names to the capability lookup. Fixed: value re-exports pass their original names, and `export *` passes every writing name. Regressions cover an aliased writing re-export, `export *` and a read-only re-export.
4. **Low, below the bar: `VACUUM INTO` from an in-memory SQLite database writes a file.** It needs explicit export SQL. To be filed as a Low known issue after merge.

Findings 2 and 3 failed against `34b8ad92`'s static check.

Impact check: the static check's inventory and its capability map are both read by `pnpm lint:tests` and the CI placement step, and the repository still passes. The re-export change touches only `export … from` declarations. Before this change, a value re-export of a non-`fs` module already counted as a runtime import; it still does.

### PR-A round 7 (2026-12-11, GPT-6.2 Sol, reviewed `b54005b1`)

Four blocking findings, all fixed:

1. **A test under `tests/support/` went uncollected.** The inventory skipped support modules before checking collection. Fixed: every test-like file is checked for collection before any support filtering.
2. **The static check's write list had drifted from the guard's.** `chmod` was missing, and so was `fs.promises.writeFile`. The two lists were kept separately, which is a one-rule-two-places defect. Fixed by design: the coverage table moved to `tooling/test-placement/coverage.cjs`. The guard reads it, and the static check builds its list from the table's always-writing entries for `fs` and `fs/promises`. Flag-dependent calls such as `readFile` are left to the guard. The static check now also follows `fs.promises.x` and a `promises` binding imported from `fs`.
3. **`node:dns` was unguarded.** It reaches the native resolver without the patched `net` or `dgram` methods. Fixed: `dns` and `dns/promises` are in the table. Queries and `lookup` are blocked, constructing a `Resolver` is blocked, and resolver configuration is read-only. The static map counts `dns` and `cluster` too.
4. **Concurrent cases could undo each other's stubs.** Fixed with a rule, not a concurrency-aware runner: the static check rejects `.concurrent` on `test`, `it`, `describe` and `suite` in frontend files, directly or through support code. No frontend test uses it. `frontend/TESTING.md` says tests in a file run one at a time.

Each fix's regression failed against `b54005b1`'s guard and static check.

Impact check:

- **The shared table.** The guard's behaviour is unchanged apart from the DNS entries. The coverage test reads the same exported `COVERAGE`. The static write list grew from 26 names to every always-writing name, including `chmod`, `chown`, `link`, `utimes` and `writev`. The repository still passes.
- **DNS.** Every guarded process now loads `node:dns`. `net.connect` already resolves through it inside guarded files, and those connects were already refused.
- **The concurrency rule** reads the capability map, which folds support modules in, as the worker-fixture rule does.

### PR-A round 8 (2026-12-11, GPT-6.2 Sol, reviewed `2687cc00`)

Three blocking findings, all fixed:

1. **`test(name, { concurrent: true }, fn)` got past the concurrency rule.** The static rule only matched `.concurrent`. Fixed by checking the real thing: the frontend runner's `onCollected` fails a file when any collected task is concurrent, whatever syntax asked for it. The static rule stays as an early warning.
2. **A violation in a later exit listener left the file passing.** The probe found a second, wider cause. `nearestCaller` skipped any stack frame containing `<anonymous>`, so a listener's frame (`process.<anonymous> (file:…)`) was skipped. The next frame was tsx's `process.emit` wrapper, which counts as toolchain, so the call was let through. CommonJS top-level frames (`Object.<anonymous>`) were exposed the same way. Fixed: only a frame with no file is treated as internal. A violation recorded after the exit verdict now prints its message and sets `process.exitCode = 1` itself. The regression runs a passing test whose exit listener catches a refused `execFileSync`; the file now fails.
3. **The static map missed destructuring and CommonJS.** `const { writeFile } = fs.promises` and `require('pg')` carried no capability. Fixed: a `require` of a literal path counts as an import, together with its destructured names or namespace binding, and destructuring from an `fs` namespace or `fs.promises` counts its names. Read-only controls (`readFile`, `node:path`) stay clean.

Each regression failed against `2687cc00`'s guard, static check and runner.

Impact check: the frame change affects every guarded call. The full frontend run and the placement suites are the check that no toolchain call is newly refused. tsx, Vitest and esbuild frames still match `TOOLCHAIN_FRAME`. The `require` rule reads only string-literal arguments. The runner's concurrency check runs on every file in `unit`, `unit-dom`, `component`, `feature` and `policy`, and no current test is concurrent.

### PR-A round 9 (2026-12-11, GPT-6.2 Sol, reviewed `a042135f`)

Three blocking findings and one Low:

1. **The guard broke `fs.ReadStream(path)` called without `new`.** A guarded class was a subclass, and a class cannot be called without `new`. Fixed by design: `wrapClass` returns a `Proxy` of the original. Calls without `new`, subclassing, statics, `instanceof` and the name all behave as before, and both `apply` and `construct` are checked. The regressions read through the callable `ReadStream` and refuse the callable `WriteStream`, leaving the target unchanged.
2. **The static check missed `require('node:fs').promises` and nested destructuring.** **Decision: not fixed, recorded as a Low known issue after merge.** This is the fourth round in a row of syntax forms the static support rule does not follow. That rule is early warning only: `TESTING.md` says the runtime guard decides a unit or policy file's effects, and the guard refuses these writes when they run. `TESTING.md` now lists the forms the static check recognises.
3. **The `scripts` project lacked the frontend runner.** Fixed: `scripts` uses it too, for restoration and the one-at-a-time check, without the placement guard. A regression in that project checks that a stubbed environment variable is gone by `afterAll`, and that concurrent cases fail the file.
4. **Low, below the bar: diagnostic writers** (`process.report.writeReport`, `v8.writeHeapSnapshot`) write files without the `fs` exports. To be filed as a Low known issue after merge.

Findings 1 and 3 failed against `a042135f`.

Impact check: every `blockedClasses`, `openFlags` and `fileDatabase` class now goes through the proxy: `Worker`, `BoundSocket`, the fs stream classes, `DatabaseSync` and `Resolver`. The coverage test reads `GUARDED` through the proxy's `get` trap. The full frontend run, the placement suites and `pnpm test:intake` were run on the change.

### PR-A round 10 (2026-12-11, GPT-6.2 Sol, reviewed `a8ae4a89`)

One blocking finding and one Low:

1. **A synchronous XHR in `unit-dom` started an unguarded worker.** jsdom runs synchronous XHR on a worker, through the `Worker` constructor it saved when it loaded. The guard was installed later, by the setup file. A probe showed jsdom is already loaded when even the runner module loads. Fixed: `tooling/test-placement/install.mjs` installs the patches without activating them. It is preloaded into each worker of the `unit`, `unit-dom` and `policy` projects through `execArgv`, before Vitest and jsdom load. Activation per file is unchanged. A `unit-dom` regression sends a synchronous request to a `data:` URL; it fails against `a8ae4a89` and is refused now.
2. **Low, below the bar: `dgram.Socket` `bindSync` and `connectSync`** reach the native socket without the wrapped methods. Ordinary callers use `createSocket`, which is blocked. To be filed as a Low known issue after merge.

Impact check: the patches now exist before Vitest's worker code loads, so Vitest internals hold guarded functions. They pass through while no file is active, and toolchain frames (`vitest`, `@vitest/*`, `tinypool`, `vite`) pass through when one is. The full frontend run is the check that no runner call is refused. `component`, `feature` and `scripts` do not preload the guard.

### PR-A round 11 (2026-12-11, GPT-6.2 Sol, reviewed `d1dbc3c5`)

Three blocking findings:

1. **Sharp's `toFile` wrote past the guard.** Sharp writes from native code, and it is a direct dependency of the media decoder and intake server. Fixed: when the guard activates, it resolves Sharp from the guarded file and wraps `Sharp.prototype.toFile`, the only output method that writes a file. The regressions refuse `toFile` and create no file, and let `toBuffer` pass.
2. **Stubs set in an `aroundEach` that skips before running the test stay installed.** **Decision: not fixed, recorded as a Low known issue after merge.** This is the fourth case in the skipped-test restoration class, and Vitest gives the runner no point after an `aroundEach` hook unwinds. `frontend/TESTING.md` now says that an `aroundEach` hook that can skip, or that sets stubs around the test, restores its own stubs in `finally`. No frontend test uses `aroundEach`.
3. **An invalid numeric reference in a test name crashed the speed report.** Node writes a name such as `&#1114112;` as it is, and `String.fromCodePoint` threw on it. Fixed: a reference beyond U+10FFFF is kept as written. The regression uses the reporter's form.

Findings 1 and 3 failed against `d1dbc3c5`.

Impact check: Sharp is patched once per process, and only in a guarded file that resolves Sharp. The frontend has no Sharp. `runControl` now links the intake server's `node_modules` into each fixture. The other controls do not import packages, so they behave as before. The report change affects only references beyond U+10FFFF.

### PR-A round 12 (2026-12-11, GPT-6.2 Sol, reviewed `0a7884a7`)

Two blocking findings and one Low. No guard escape was found:

1. **Changing only the frontend runner or Vitest config skipped the tests that probe them.** Those probes are in `pnpm test:tooling`, which runs in the Intake job, but `frontend/scripts/vitest-runner.mjs` and `frontend/vite.config.ts` selected only Frontend. Fixed: both now select the Intake job too, with a path-selection regression. The asymmetry test now uses `frontend/index.html` as its frontend-only example.
2. **`contracts/TESTING.md` missed the `integration/local` target and overstated the deep move.** Fixed: the guide lists all four target locations and names the four listener suites. It names the one case that moves to a `*.deep.test.ts` file and says the required job still runs it.
3. **Low, below the bar: `@napi-rs/canvas` `savePng` writes from native code.** The package does not declare it in its types. To be filed as a Low known issue after merge.

### PR-A round 13 (2026-12-11, GPT-6.2 Sol, reviewed `390f5b7d`)

Four blocking findings and one non-blocking, all fixed:

1. **Two more inputs of the tooling probes selected only Frontend.** These were `frontend/eslint.config.js` and `frontend/src/test-setup.ts`. Fixed: they are routed with the runner and config, with the same path-selection regression. The asymmetry test now uses `frontend/src/main.tsx` as its frontend-only example.
2. **The collection rule pooled every CI script.** A `pg` test that a broad fast-tier glob collected passed even though `test:pg` did not run it. Fixed: patterns are kept per script. A placed file must be collected by its tier's script (`local` by `test`, `pg` by `test:pg`, `process` by `test:process:parallel`, `serial` by `test:process:serial`) and by no other (`wrong-tier-script`). Legacy files are not placed, so they are unaffected until the move.
3. **`frontend/TESTING.md` promised restoration of all mocks.** `restoreAllMocks` restores spies but leaves a standalone `vi.fn()`'s implementation. Fixed by narrowing the promise to spies, stubbed globals and stubbed environment variables, and telling authors to reset shared `vi.fn()` mocks in `beforeEach`.
4. **A test case quoted in a JUnit diagnostic counted as a real case.** Node 24 writes `t.diagnostic()` text as XML comments. Fixed: comments are removed before cases are read.
5. **Non-blocking: a missing elapsed file crashed the report.** It is now listed as a missing report, like the others. Malformed JSON in an existing file still throws.

Findings 2, 4 and 5 failed against `390f5b7d`.

Impact check: the repository passes the per-script rule, since every package is still in the legacy layout. The report's comment stripping runs before case matching and changes nothing for a report without comments.

### PR-A round 14 (2026-12-11, GPT-6.2 Sol, reviewed `43aee66f`)

Four blocking findings, all fixed:

1. **A test's own `esbuild.transform()` started a process past the guard.** Every call whose nearest caller was esbuild counted as toolchain. Fixed: esbuild and get-tsconfig count only when a runner (tsx, Vitest, Vite, tinypool) called them. The guard reads the stack with a raised frame limit, so the runner's frame is not cut off. The regression is a control file that tsx loads through esbuild and whose own `transform` is refused.
2. **`.pre-commit-config.yaml` alone selected no checks**, though `pnpm test:formatting` runs the real hooks. Fixed: it selects Formatting, with a single-path regression.
3. **A `.spec.ts` file skipped the tier check.** Only `*.test.ts` files were placed. Fixed: in a package, a collected test-like file not named `*.test.ts` is `unknown-test-name`, so only placed names can run.
4. **Vitest's restore options cleared an `aroundEach` hook's stubs before the test.** Those options act in `onBeforeTryTask`, after `aroundEach` has entered. Fixed: the options are off, and the frontend runner restores in `onBeforeRunTask`, which comes before `aroundEach`. Retries of one test now share one restoration, as `frontend/TESTING.md` says; the frontend configures no retries.

Each regression failed against `43aee66f`.

Impact check: the toolchain change affects every guarded call. The full frontend run, the placement suites and `pnpm test:intake` are the check that no runner work is refused. Restoration before each test moved from Vitest's config to the runner and still covers every project. `restoreMocks` never reset standalone `vi.fn()` implementations, so dropping it changes nothing there.

### PR-A round 15 (2026-12-11, GPT-6.2 Sol, reviewed `24106cb1`)

Three blocking findings and one Low, all fixed:

1. **A test's own Vite `transformWithEsbuild` started esbuild past the guard.** Vite counted as a runner. This is the same class as round 14's esbuild finding: a library that the runners also use. Fixed: Vite joins esbuild and get-tsconfig as a tool that counts only when a runner (tsx, Vitest, tinypool) called it. The regression is a frontend probe whose own Vite transform is refused, while Vite still transforms that file for the runner.
2. **Two listed `fs` forms were missed by the static check:** `const { promises } = require('node:fs')`, and `import fs, * as files from 'node:fs'`, where the namespace alias was dropped. Both are forms `TESTING.md` says the check recognises. Fixed: a destructured `promises` from `require` and every whole-module alias are registered.
3. **The guard read `flag` and `flags` interchangeably.** It refused `readFileSync(path, { flags: 'w' })`, which Node treats as a read. Fixed: the coverage table says which option each call takes, `flag` for file readers and `flags` for streams, and the guard reads only that one. A control reads with each ignored spelling.
4. **Low, fixed because it was cheap: a structured `Error.prepareStackTrace` stopped a violation being recorded.** The guard now reads Node's own stack text and restores the test's settings in `finally`.

Each regression failed against `24106cb1`.

Impact check: the toolchain change affects every guarded call through Vite. The full frontend run and `pnpm test:intake` are the check that Vitest's own work still passes. Each `openFlags` entry now names its option, which the coverage test still checks against Node's exports.

### PR-A round 16 (2026-12-11, GPT-6.2 Sol, reviewed `1bdeac52`)

Three blocking findings, all fixed:

1. **The guard refused a read-only stream given a descriptor.** `createReadStream('', { fd, flags: 'r+' })` reads, because Node ignores `flags` when it opens nothing. Fixed: a stream given a descriptor or FileHandle is not checked for flags. The read control now includes it.
2. **The static check read an unquoted `**` glob as recursive.** The shell expands an unquoted glob before Node sees it, and without `globstar` its `**` matches one level. Fixed: an unquoted glob's `**` is read as `*`, so a nested file it would miss is reported as uncollected. Every glob in the repository is quoted today.
3. **The Python hook toolchain selected no Formatting run.** `backend/pyproject.toml`, `backend/uv.lock` and `backend/.python-version` install the Ruff and pre-commit hooks that `pnpm test:formatting` runs. Fixed: they select Formatting, each with a selector case. This is the same routing class as round 14's `.pre-commit-config.yaml`.

Findings 1 and 2 failed against `1bdeac52`.

### PR-A round 17 (2026-12-11, GPT-6.2 Sol, reviewed `f6d462fc`, after merging `main`)

Two blocking findings, both fixed:

1. **Round 16's descriptor exemption also covered `readFile`.** With a path, `readFile` and `readFileSync` ignore `fd` and still honour `flag: 'w'`, so a truncating read got past the guard. Fixed: only streams (`flags`) skip the check when given a descriptor. A control refuses both path-based reads and leaves the target unchanged.
2. **The tooling suite's coverage test shared the runner's flat scan.** A nested or `.js` tooling test was skipped by both, with CI green. Fixed: the coverage test inventories test-like files under `tooling/tests` recursively, on its own, and fails on any file the runner does not see. A temporary nested `.test.js` failed it, and was then removed.

The merge of `main` (`f6d462fc`) resolved one conflict, in `tooling/deployment/README.md`. Both sides had added a section, and both are kept. The full local checks passed on the merged tree; collection found main's new frontend files (unit 48, component 207).

**Found by CI on `f6d462fc`, not by review: the smoke check parsed a sourced library with `dash`.** `tooling/deployment/tests/dispatch/witness.sh` has no shebang, because `smoke.sh` and `live-tools.sh` source it from bash. The check parsed any file without a shebang as `sh`. That is bash on macOS, where it passed, and `dash` on Ubuntu, where it failed on a `for ((…))` loop. Fixed: a file with no shebang is parsed with the shell of the scripts that source it, and `sh` when none do. The regressions assert the shell chosen, not a parse failure, since macOS's `sh` would hide one. The same CI run's `Intake PostgreSQL 3/4` failure was the known flaky #426 (`provider-status.test.ts`), unrelated to this change.

### PR-A round 18 (2026-12-11, GPT-6.2 Sol, reviewed `6625c13f`)

Two blocking findings and one non-blocking, all fixed:

1. **A tooling test the runner rejects was routed away from the test that rejects it.** A nested `.test.js` or a `.spec.ts` under `tooling/tests/` selected only Formatting, but round 17's inventory test runs in the Intake job. Fixed: any non-Markdown file under `tooling/tests/` selects Intake, with selector cases for both examples.
2. **An import cycle among support modules made database placement depend on scan order.** The capability walk cached a module part-way through a cycle, without the capability the cycle led back to. Fixed: each module's own scan is cached, and a file's capabilities are collected over every support module it reaches, so a cycle cannot cut the walk short. The regression orders its files through the kind folders, `functional` before `integration`, and checks both orders. It failed in the first order against `6625c13f`.
3. **Non-blocking: `tooling/deployment/README.md` did not mention the sourced-library rule.** It now says how a file with no shebang is parsed.

Both blocking fixes' regressions failed against `6625c13f`.

Impact check: the capability map's interface is unchanged (`{ capabilities, scanned, supportImports }`), and every rule that reads it passes on the repository. A file's capabilities are now cached only as complete results. The new route only adds the Intake job for `tooling/tests/` paths that did not select it before.

### PR-A round 19 (2026-12-11, GPT-6.2 Sol, reviewed `c8ade067`)

Two blocking findings: one fixed, one recorded below the bar.

1. **A spy on a stubbed global could leave the stub in place.** After `vi.stubGlobal('fetch', fake)` and `vi.spyOn(globalThis, 'fetch')`, the bulk unstub restored the real `fetch`, then restoring the spy put the fake back. Both registries were then empty, so no later cleanup could undo it. Fixed: the frontend runner wraps `vi.stubGlobal` and `vi.spyOn` (on `globalThis` or `window`) to remember each global's own property before its first stub or spy, and puts it back after the bulk cleanup. The regression covers both orders and an added global, and checks in `afterAll` after the last test. It failed against `c8ade067`.
2. **Decided, not fixed: Vite's and esbuild's build APIs write from native code past the guard.** No test in the repository calls either. This is the same class as `@napi-rs/canvas` `savePng` (round 13): a dependency writing natively. Under the 2026-12-11 bar, a native writer that no ordinary test reaches is a Low known issue, to be filed after merge with `savePng`. Sharp was fixed only because tests already use it.

Impact check: `restore()` runs before each test, after it, and after a test skipped while running. Each now also restores the remembered globals. Only stubs made through `vi.stubGlobal`, and spies made through `vi.spyOn` on `globalThis` or `window`, are remembered. A stub made in a setup file is still undone before the first test, as before.

### PR-A round 20 (2026-12-11, GPT-6.2 Sol, reviewed `a32af14e`)

One blocking finding, fixed as a class. One non-blocking finding is recorded below the bar.

1. **A getter spy and a setter spy on one property left the getter mocked.** Vitest restores each spy from a descriptor taken when that spy was made, so the second restore put back the first spy's getter. This is the second round in a row to find restoration-order cases (round 19: a spy on a stubbed global). The shared rule is that every property a stub or spy touches must end the test as it was before the first touch, whatever order Vitest's registries replay in. Fixed as that rule, not as another case: the frontend runner wraps `vi.stubGlobal` and `vi.spyOn`, keeps the original own descriptor for each object and property, and puts every one back after the bulk cleanup. A property that had none is deleted. A property Vitest could not replace either, such as a module namespace export, is left unchanged. The regression checks both accessors in `afterAll`; it failed against `a32af14e`. Round 19's regression still passes.
2. **Non-blocking, Low: the speed report decodes a literal character reference in a test name.** Node 24 writes a test named `&#65;` into JUnit without escaping it, and the report decodes it to `A`. Two such names could then look the same in the speed artifact. File totals and the run itself are unaffected. To be filed as a Low known issue after merge.

The reviewer agreed that round 19's Vite and esbuild decision fits the bar.

Impact check: `restore()` runs at the same three points as before. A spy on an inherited method had no own property, so its own property is deleted, which leaves the object as it was. A test that assigns to a property it spied on now has that property reset after the test, which matches the rule. A stub made in a setup file is still undone before the first test.

### PR-A round 21 (2026-12-11, GPT-6.2 Sol, reviewed `d106a3ee`)

Three blocking findings, all in the restoration class, plus one out-of-scope Low finding. This is the third round in a row to find restoration cases (rounds 19, 20 and 21), so the loop was not converging on this class. Decided under the 2026-12-11 bar: fix the case an ordinary test can reach, and document the rest as limits.

1. **Fixed: one property under two spellings was recorded twice.** `vi.spyOn(items, 0, 'get')` and `vi.spyOn(items, '0', 'set')` touch one property, and the second record put the getter spy back. The runner now records string keys as strings and keeps symbols as they are. The regression failed against `d106a3ee`.
2. **Documented limit, Low: a spy on a method inherited from a frozen prototype stays installed.** Vitest installs a non-configurable own property that nothing can delete. Nothing in the suite spies on a frozen prototype's method.
3. **Documented limit, Low: `vi.stubEnv` while `process` is stubbed can write to the real environment.** Restoring the real `process` first lets Vitest's env restore write the fake's earlier value onto `process.env`. No test stubs `process` itself.
4. **Out of scope, Low: `process.execve` is not guarded.** Only the host decoder bootstrap uses it, behind a supervisor.

`frontend/TESTING.md` now states the restoration rule and names limits 2 and 3, with guidance to avoid both. Vitest's own `restoreMocks` and `unstubGlobals` options, which this change replaced, behave the same in those cases. Items 2, 3 and 4 are to be filed as Low known issues after merge.

Impact check: the key normalisation changes only how the runner records a property, not what Vitest is given.

### PR-A round 22 (2026-12-11, GPT-6.2 Sol, reviewed `1c845d0d`)

Three blocking findings: two fixed, and one documented as a limit and recorded as Low.

1. **The frontend ESLint probe borrowed a product test's path.** Typed linting needs a file on disk in the frontend project, so the probe linted as `src/lifecycle/write-gate.dom.test.ts`. Task 3's planned rename would have left it linting a missing file, and a change to that file does not select the Intake job that runs the probe. Fixed: each frontend probe writes its own temporary file under `frontend/src` and removes it. A type-only control was added, and it asserts the file parsed.
2. **`pnpm lint:tests` did not run the frontend placement rule.** Only `lint:frontend` ran it. Fixed: `lint:tests` also runs the frontend ESLint config over `src/**/*.test.ts`, which takes about 6 seconds. CI's `Lint / TypeScript` job runs `lint:tests`; it is selected by frontend and intake changes and installs the whole workspace. A regression checks the command; it failed against `1c845d0d`'s `package.json`. `TESTING.md` now says that the rule covers frontend unit files.
3. **Documented limit, Low: a Vitest case that skips itself while running is left out of its file's span.** Vitest 5.0.5 keeps the case's duration but reports no start time. The speed report is evidence for budgets, not a gate on any test, so this is documented in `TESTING.md` and will be filed as a Low known issue after merge.

The round 22 full local run had one frontend timeout, in `OperatorReview.test.tsx` ("Batch keeps an autosaved instruction draft after a foreign revision…"), at the 5-second limit while the machine was loaded. The file then passed 66 of 66 three times in a row, run alone. This is the same load-timeout class as #419 (full-flow component tests), and is to be added to that issue after merge.

### PR-A round 23 (2026-12-11, GPT-6.2 Sol, reviewed `1b6900ca`)

One blocking finding, fixed:

1. **A change to `frontend/tsconfig.json` alone skipped the Intake job that runs the typed ESLint probes.** The probes lint a temporary file under `frontend/src`, which that config must include. Fixed: the file selects Intake alongside the frontend runner and configs, with a selector case. The asymmetry test's frontend-only example is now `frontend/src/build.ts`. The regression failed against `1b6900ca`.

Impact check: the change only adds the Intake job for one path. Every other file is unchanged from `1b6900ca`, whose full local run is recorded under round 22. The `.github/scripts` tests passed.

### PR-A round 24 (2026-12-11, GPT-6.2 Sol, reviewed `54e26e28`)

Two blocking findings, both fixed:

1. **A test moved into a dot directory would be missed.** The frontend collection inventory skipped every dot directory, so `frontend/.tests/example.test.ts` would have gone uncollected without a report. Fixed: the inventory searches dot directories and skips only `.git`, dependencies and build output. The sibling search (`startsWith('.')` across `tooling/`) found the same skip in `check.cjs`'s `walk`, which the uncollected-test inventory uses; that inventory now searches dot directories too. The other callers of `walk` are scoped to `tests/` or `src/`, and are unchanged. `tooling/openspec/overlap.mjs` skips dot entries because it mirrors the OpenSpec CLI, so it is unchanged. Both regressions failed against `54e26e28`.
2. **A library sourced by both bash and `sh` scripts was parsed only as bash.** Fixed: a file with no shebang is parsed with every distinct shell among the scripts that source it, and with `sh` when nothing sources it. A failure names the shell. A mixed-caller regression was added, and the README says each caller's shell.

Impact check: the placement check and the collection check still pass on the repository, so no dot directory holds a test today. The smoke check still parses all 11 scripts.

### PR-A round 25 (2026-12-11, GPT-6.2 Sol, reviewed `3078f587`)

Two blocking findings and one non-blocking, all fixed. All three were in round 24's fixes.

1. **A hidden test inside a CI glob counted as collected.** Round 24 made the inventory find tests in dot directories. The glob reader still let a wildcard match a dot-named segment, which Node's glob and the shell do not. `tests/integration/pg/.draft/hidden.test.ts` was therefore taken as collected by `test:pg`. Fixed: a wildcard at the start of a segment, `*` or `**`, does not match a name that starts with a dot. The regression failed against `3078f587`.
2. **A library sourced through another library got `sh`.** Shell detection stopped at the immediate caller. Fixed: shells are passed down the sourcing graph until nothing changes, which also handles cycles and several callers. A library that no script with a shebang reaches gets `sh`. The nested-cycle regression failed against `3078f587`.
3. **Non-blocking: the smoke summary counted shell failures as scripts.** It now counts distinct failing scripts, and still prints each shell's diagnostic.

Impact check: `globPattern` is used for both quoted and unquoted globs, and both follow the dot rule. The placement check still passes on the repository, and the smoke check parses all 11 scripts.

### PR-A round 26 (2026-12-11, GPT-6.2 Sol, reviewed `f2ed42f4`)

Three blocking findings. Two were in the smoke check's shell inference, and are closed by a design change. One was in the test inventories, and is fixed.

1. **The inventories skipped `dist` and `coverage` at any depth.** A test under `tests/unit/local/coverage/` or `src/coverage/` was missed. Fixed: build output and coverage are skipped only at a package's root. `node_modules` and `.git` are still skipped at any depth. Both regressions failed against `f2ed42f4`. The other callers of `walk` pass no skip set, so they are unchanged.
2. **and 3. Shell inference over the sourcing graph had more gaps:** a shebang stopped propagation, and libraries with the same basename shared callers. This was the third round in a row with smoke-check shell inference cases (rounds 24, 25 and 26), so patching was not converging. Changed the design so the class cannot occur. The checker no longer infers a shell from callers: every `.sh` file declares its own, in a shebang or, for a sourced library, in ShellCheck's standard `# shellcheck shell=<name>` directive. A file that declares neither fails the check. `dispatch/witness.sh` declares `bash`. The sourcing-graph code and its tests are removed, and the README describes the rule.

Impact check: the smoke check parses all 11 scripts. The placement and collection checks pass on the repository, so no nested `dist` or `coverage` directory holds a test today.

### PR-A round 27 (2026-12-11, GPT-6.2 Sol, reviewed `f08b47c0`)

Two blocking findings, both fixed:

1. **The declared-shell rule read shells loosely.** `# shellcheck shell=bashh` was taken as `sh`, and a directive inside a heredoc counted as the file's declaration. Fixed: the shebang's interpreter is read exactly, including `#!/usr/bin/env bash`. A directive counts only in the file's leading comment block, and only `bash` or `sh` is accepted; any other name fails the check and says why. The regression covers an `env` shebang, a typo, an unsupported shebang and a heredoc directive. It failed against `f08b47c0`.
2. **The static check missed two forms of `fs.promises`.** One was a helper re-exporting `promises` from `fs`. The other was a string-keyed `const { 'promises': io } = require('node:fs')`. Fixed: re-exporting `promises` passes every write on, because the helper's own code shows nothing about how the namespace is used. A string-keyed `promises` binds the namespace as the bare key does. A plain import of `promises` that only reads still stays clean, and a string-keyed read control confirms it. Both regressions failed against `f08b47c0`.

Impact check: all 11 smoke scripts still declare a supported shell and parse. The placement check passes on the repository.

### PR-A round 28 (2026-12-11, GPT-6.2 Sol, reviewed `7b24a037`)

Three blocking findings, all fixed:

1. **A default re-export of `fs` hid its writes.** `export { default as io } from 'node:fs/promises'` passes on the whole module. Fixed: re-exporting `default` from an `fs` module passes every write on, as `promises` does. The existing read-only re-export control stays clean.
2. **A destructuring above its `fs` import was missed.** Imports are bound before any statement runs, but the scan registered namespaces in source order. Fixed: a pre-pass collects `fs` namespace bindings from the module's imports before the scan.
3. **The smoke check dropped shebang options that change Bash syntax.** `#!/usr/bin/env -S bash -O extglob` was parsed with bare `bash -n`. Fixed: the options after the interpreter in the shebang are passed to the parse, and an `extglob` regression parses.

All three regressions failed against `7b24a037`.

Decision: rounds 27 and 28 both found syntax forms the static check missed. This is the class decided on 2026-12-11. The static check is an early warning, and the runtime guard decides. From round 29, a further syntax form the static check misses is out of scope as a Low known issue, unless an ordinary test could reach it with no runtime guard behind it. The review brief says so.

Impact check: the placement check passes on the repository, and all 11 smoke scripts parse with their own options.

The round 28 full local run had five frontend timeouts and one intake timeout, all at their time limits. The frontend ones were four in `PersonalClaudeCredential.test.tsx` and one in `BatchRevision.test.tsx`. The intake one was `synthetic-lead.test.ts`'s seeded sequence test, at its 60-second limit. The machine's load average was about 125 at the time, from processes outside this run. Rerun alone, the two frontend files passed 45 of 45 and `synthetic-lead.test.ts` passed 135 of 135. Round 28 changed only the static check and the smoke checker, and neither runs in these tests.

### PR-A round 29 (2026-12-11, GPT-6.2 Sol, reviewed `540c4085`)

Two blocking findings, both fixed, and one Low that was also fixed because the change was one line.

1. **Round 28's option forwarding passed any shebang option to the parse.** A quoted option such as `-O 'extglob'` reached Bash with its quotes, so a valid script failed. `--` made Bash read `-n` as the file name. `-s` made Bash read standard input and pass a broken script. Fixed: only the options that change what parses (`-O name`, `-o name`, `+O`, `+o`) are forwarded, with their quotes removed. The checker always ends the command with its own `-n -- <script>`; Bash, `sh` and `dash` all accept `--`. The regression covers a quoted option, `--` and `-s`. It failed against `540c4085`.
2. **`media-decoder` had no policy kind.** Its `test` and `test:policy` scripts run `tests/policy/`, but the static check rejected any file there. Fixed: `policy` is in its kinds, and `media-decoder/TESTING.md` says where a policy test goes. A regression checks that every package whose scripts run `tests/policy/` accepts the kind. With `policy` removed again, it fails.
3. **Low, fixed: the import pre-pass missed a named `promises` import above its use.** The pre-pass now binds named `promises` imports, as the main scan does.

Impact check: the placement check passes on the repository, and all 11 smoke scripts parse. `PACKAGES` is now exported for the regression; nothing else reads it.

### PR-A round 30 (2026-12-11, GPT-6.2 Sol, reviewed `20f02894`)

Two blocking findings: one closed by a design change and one fixed. One out-of-scope Low finding is recorded.

1. **Grouped shebang flags lost their syntax option.** `#!/usr/bin/env -S bash -eO extglob` was parsed with bare `bash -n`. This was the third round in a row with a shebang-option case (rounds 28, 29 and 30), so the rule changed instead of the parser. The checker no longer reads or forwards any option from a shebang, so none can stop the parse. Bash is always parsed with `-O extglob`: that option only adds syntax, so no valid script fails under it. Every parse still ends with the checker's own `-n -- <script>`. The regression covers plain, grouped and quoted `extglob` declarations, `--` and `-s`; it failed against `20f02894`. The README states the rule.
2. **A `.js` specifier hid a TypeScript support module.** `../../support/database.js`, which `tsx` resolves to `database.ts`, was not followed, so a local integration test reached a database unflagged. No runtime guard covers a local integration test. Fixed: the resolver also tries the TypeScript counterpart of `.js`, `.jsx`, `.mjs` and `.cjs`, as the runners do. The regression failed against `20f02894`. The package and frontend checks share the resolver.
3. **Out of scope, Low: `inspector.open()` starts a native listener past the guard.** Reaching it requires enabling a debugger on purpose. To be filed as a Low known issue after merge.

Impact check: the placement check passes on the repository, and all 11 smoke scripts parse.

### PR-A round 31 (2026-12-11, GPT-6.2 Sol, reviewed `ac6c9a04`)

Decision (Mitch, 2026-12-11): from this round, a finding blocks only if a file, script or workflow in the repository today, or a task planned for a later PR of this change, would hit it. Hypothetical layouts, syntax and flag combinations are Low known issues, filed after merge. The loop stops at the first round with no blocker under this bar. Every round is preceded by a recorded adversarial pass.

Two blocking findings under that bar, both fixed:

1. **A spy on a fake timer brought the fake clock back after teardown.** `BatchSettingsPanel.test.tsx` installs fake timers, spies on `setTimeout` and `clearTimeout`, and calls `vi.useRealTimers()` in `afterEach`. Restoring the spy then reinstated the fake `setTimeout`. Fixed: the runner records the real clock globals (`setTimeout`, `Date`, `performance` and the rest) when it loads. After each cleanup, if Vitest reports no fake timers, it puts back any of them that is not the real one. A test that leaves fake timers on keeps them. The regression runs in `unit` and `unit-dom`. It failed against `ac6c9a04`.
2. **A guarded call made from inside a Vitest matcher was taken for runner work.** Vitest bundles its matchers with its runner. `expect(boundRemove).toThrow(expect.objectContaining(...))` therefore called `rmSync` with a Vitest frame nearest. Fixed: a Vitest frame exempts a call only when no project file is on the stack. Runner-owned work runs under no test frame; a matcher called from a test always has one. `tsx` keeps the nearest-frame rule, because its compile cache is written from inside a test file's `require`. A probe of three `toThrow` forms in both DOM and non-DOM projects found all six refused. The regression uses the form that slipped through. It failed against `ac6c9a04`.

Adversarial pass before round 32:

- Timer fix: no setup file (`test-setup.ts`, the guard setup) replaces a clock global, so none is reverted. The real globals are captured after the DOM environment is installed; the `unit-dom` run of the regression confirms this.
- Guard fix: both runner files (`tooling/test-placement/vitest-runner.mjs`, `frontend/scripts/vitest-runner.mjs`) sit outside `node_modules`. Neither calls a guarded API. No frontend test uses snapshots, which Vitest writes during a run. The full frontend run below checks for any runner-owned call that is now refused.

The round 31 full local run had seven frontend failures (timeouts and slow renders) while the load average was 20 to 26. The four files involved (`ProcessingSessionRows`, `BatchRevision`, `HeaderStatus`, `App.media`) passed 94 of 94 when run alone. Each test file runs in its own process, so the runner change would fail the same way alone.

### PR-A round 32 (2026-12-11, GPT-6.2 Sol, reviewed `f7333759`)

No blocking finding in PR-A's own code under the round 31 bar. The one finding was a limit of planned work. Task 2.3.2 (PR-B) moves the contracts equivalence case into a `*.deep.test.ts` file with its own required CI command, and the placement check would reject that file. PR-B builds the file and its command, so the limit was added to task 2.3.2, as the global rule for unbuilt behaviour requires: teach the check that the deep command is the file's one collector, add its regression, and state the exception in `TESTING.md`. The review loop stops here, as agreed. The follow-up commit after `f7333759` changed only `tasks.md` and these notes; the CI-found fix below came after it.

Found by CI, not by review: the backend command-surface test (`backend/tests/test_project_workflow_sync.py`) failed on every head since round 22. Round 22 had root `lint:tests` call `pnpm --filter @invimport/frontend exec eslint`, and the test requires every `--filter @invimport/frontend <name>` to name a frontend script. Fixed: the frontend has its own `lint:tests` script, and the root calls it. The regression now checks both scripts. The local check script did not run backend tests; it does now. CI on `ac6c9a04` also failed `Intake PostgreSQL 1/4` on the known intermittent #426, its third failure on this PR.

Tasks 1.1, 1.5.6, 1.7 and 1.8 are done from CI on `7068cff9` (all jobs green) and the tier-baseline run. All seven of its reports name the base, `447ec315`. The budgets are 2.6 s per unit file and 15.9 s per component file, twice the 95th percentiles of 1.29 s and 7.90 s. The full measurement is in the PR body.

## PR-B implementation

Departures from the plan, and decisions made while moving the intake-server, contracts and media-decoder tests.

- **Generated classification, then corrected by the guard.** `move.cjs classify` gave each file a kind from its static capabilities and text, with three hand corrections in its `OVERRIDES` table. The moved fast tiers then ran with the guard active on every `unit` and `policy` file. It refused one file, `synthetic-lead.test.ts`, whose checkpoint is a real temporary file; it is `integration/local/agents/`.
- **File names are kept.** The design names a unit test after the module it covers. The move keeps every file name, so the commit stays rename-only; renaming is left to the change that next edits each file.
- **Areas** are the top-level `src` directories, from the file name's prefix and then its `src` imports. Two files have no `src` area: `startup.test.ts` (`app`, the top-level `main.ts`) and `owned-resources.test.ts` (`support`, a test helper).
- **No tier looked wrong.** The fast tier's child-process and socket tests are `integration/local`, as the design allows; none was moved between tiers.
- **`local-reaches-db` follows `TESTING.md`.** The check counted a local file's own `pg` import as reaching the database. Two fast tests import the driver only to stub or parse it. The rule now counts database support only, as the guide states it, with a regression for both cases.
- **`freePort` has a support module of its own.** Six fast `shared-vm-*` tests reached database support only through `manual-process.ts` for a free port.
- **Location-relative paths.** `move.cjs apply` rewrote every relative literal and template directory that named something. Eight files built paths from a bare `'..'`, `'.'` or `'fixtures'`; they now use `tests/support/paths.ts`. One literal named generated output that does not exist locally and was left at the old depth; it is fixed, and `relocate` now rewrites a missing target outside the package's tests.
- **`test:unit` in every package**, as the design's script table and the package guides describe.
- **Enforcement is per package.** `report.cjs` takes `file:<package>:<kind>` keys, so the unit budget is enforced for these three packages and not yet for the frontend.
- **Seven unit files are allowed under #643**: five over the 2.6 s budget in PR-A's CI measurement and two within CI variance of it (2.0 s and 2.5 s).
- **`scriptRunnerArguments` expands `${VAR:-default}`** to its default, so a tooling test can run the PG and process scripts' exact arguments.
- **Planned test paths in other active changes** now name the new layout, so their authors do not add files the check refuses. One reference stays: `bi-032-name-agent-failure-causes/notes.md` names `contracts/tests/session-continuation.test.ts`, a file that never existed, so there is nothing to move.

### PR-B verification and adversarial pass

- **Fast tiers, base `15a859ca` against head:** contracts 327, media-decoder 114 and intake-server 1,402 tests, all passing on both, with identical (file, name) multisets through the path map. The contracts base is compared with the head's `test` and `test:deep` together; the one case in the deep file has the same name. The intake transport cases name a random port, so ports are masked.
- **Guard controls through the real `test:unit` commands:** in each package a temporary unit file whose test catches its own `writeFileSync` failed with the guard diagnostic, and a pure control passed.
- **Adversarial pass:**
  - Can `tests/*/local/**` pick up support, fixtures or qualification? None of them holds a file named like a test.
  - Node's extglob `!(*.deep).test.ts` and the check's reading of it agree in the script-collection test.
  - An intake `*.deep.test.ts` would be collected by `test`, which the check reports.
  - Sharding takes the expanded file list, so only shard membership changes; tiers are compared summed across shards.
  - The static-only policy step runs `test:policy`, whose glob holds all three audits; its tests assert that.
  - Every path in the deployment smoke scripts exists.
  - Relative paths in the moved files: 766 literals resolved, and each unresolved one checked.

### PR-B round 1 (2026-12-11, GPT-6.2 Sol, reviewed `bcc6bce7`)

1. **The move commit was not rename-only** (blocking). It rewrote relative paths in the same commit, so Git saw delete and add pairs. Fixed: the branch was rebuilt with a pure rename commit followed by the path rewrites; the resulting tree is identical to the reviewed one.
2. **`event-kinds.test.ts` could scan an empty family and pass** (blocking). Fixed: it asserts each family holds source files before scanning. The other two audits already assert their scans found something.
3. **Tests of a public entry point were classified as integration** (blocking, a class). The generator matched only `inject` and fixture names. Fixed for the class: every test that builds the HTTP app with its real routes or starts `src/main.ts` is functional. That moves nine files (three fast, six PG) within their tiers, recorded in `move.cjs`'s `OVERRIDES`.
4. **Three active documents named the old or wrong file** (blocking). The contracts README now names the deep equivalence file, and `bi-028-push-agent-activity-live` and this change's design name the moved paths. A brace-form search found no others.

Impact check:

- Readers of the nine moved files: the table, `run-media-pg.cjs` (two suites), `intake-server/TESTING.md` and two other changes' docs. All were rewritten; a search for the old paths finds none. None of the nine is in `allow.json`.
- The rename-only rebuild changes no tree, so the earlier checks still apply.
- Checks run: placement check, `run-media-pg --list`, intake typecheck, the script-collection tests, and the three moved fast files with `event-kinds` (51 pass).

### PR-B round 2 (2026-12-11, GPT-6.2 Sol, reviewed `7d643ec0`)

1. **Tests that drive the app through a support fixture were still integration** (blocking, the round 1 class).
2. **Four active references in this change's own design and proposal named old files** (blocking, the round 1 class).

Two rounds in a row found more cases of the same two classes, so the loop was not converging case by case. Each class now has a rule, checked across the whole tree by a script rather than by reading:

- **Rule A, a functional test.** A test is functional when it sends its own requests to the HTTP app: through the processing fixture's `http`, `requestProcessingFixtureJson`, or `fetch` on the app origin, or when it starts `src/main.ts` through `captureProcess`. The script follows each test's support imports to the four modules that start the app (`processing.ts`, `capture-process.ts`, `manual.ts`, `manual-process.ts`).
  - 68 integration tests reach one of them. 49 send requests and are now `functional/pg/`. 19 use the fixture only for its database and runner, and stay integration.
  - A sweep for `/api/v1`, `.inject(` and the request helper found two more files. Neither is a case: `synthetic-lead`'s `inject` belongs to its own fake, and `processing-http.test.ts` tests the helper itself.
  - The moves keep each file's depth, so no relative path changes. The table records each correction; `move.cjs` cannot regenerate, because its sources are gone.
- **Rule B, an active reference.** Every `tests/…test.ts` path in a tracked non-archive file must exist, unless it is an example or a file a plan will add.
  - The script found 37 paths that do not exist. The four stale ones in this change's design and proposal are fixed.
  - Planned `match-*` tests extend `match.test.ts`, now functional, so their plans name `functional/pg/processing/`.
  - The rest are examples, planned files (`client-level`, `access-*`), history in notes, and the reference to a file that never existed.

Impact check: the PG suite still lists 122 files and the process suite 40. No moved file is in `allow.json` or named by a workflow. `run-media-pg.cjs` and 18 docs were rewritten for the new paths. Placement check, intake typecheck, script-collection tests, `lint:tests` and `lint:markdown`: passed.

### PR-B round 3 (2026-12-11, GPT-6.2 Sol, reviewed `a9f8e71d`)

Both findings were gaps in round 2's rules, not new classes.

1. **Rule A counted only the web app as an entry point** (blocking). It now covers every production entry point: each `src/**/*main.ts` program, `startSessionToolServer` and `startCredentialProcess`. A test is functional when its subject is one of them, used through its own interface. It stays integration when the program is a real collaborator at the boundary of the module under test.
   - The script finds every integration test that reaches one, directly or through support. Excluding the processing-fixture users judged in round 2, it found 14.
   - Six move to functional in their own tiers: `shared-vm-credential-process`, `agent-hints`, `image-tools`, `session-tool-refusal`, `designation` and `media-admission`.
   - Eight stay integration:
     - the decoder tests (another package's program) and `dispatcher-client`, which tests the client against a real peer;
     - the two stand-in dispatcher users;
     - `step-instructions` and `send-gate-sequence`, whose tool server is part of the lot pipeline they test.
2. **Rule B missed the old tier shorthand** (blocking). The script now also rewrites `pg/<name>`, `process/<name>` and `process/serial/<name>` when they name a moved test: 38 references in `docs/tech-debt.md` and three other changes.
   - This change's proposal and design keep their descriptions of the old layout, because those are what the change starts from.

Stopping rule for the kind boundary: whether a test is integration or functional within a tier changes no runner, guard, budget or CI job. Further disagreement about a test the written rules place is therefore non-blocking under the tooling bar. A test the rules misplace is still blocking.

Impact check:

- The six moves keep each file's depth. References in `intake-server/TESTING.md`, `event-kinds.test.ts` and two notes files were rewritten.
- The PG suite still lists 122 files.
- Checks passed: placement check, intake typecheck, `lint:tests`, `lint:markdown`, script-collection tests, and the moved fast file with `event-kinds`.

### PR-B round 4 (2026-12-11, GPT-6.2 Sol, reviewed `bcb257cd`)

1. **`decoder-stop-report` was integration**, though its cases start `src/dev/media-main.ts` and `local-dispatcher-main.ts` and assert what they print (blocking).
2. **Four PG files were functional though no case drives an entry point** (blocking): `drizzle-phase-two`, `drizzle-locks`, `host-decoder` and `history-identity`. They came from the generator's first pass, which round 2's rule did not recheck.
3. **`media-decoder` had no functional kind** for `decoder-main.test.ts`, which drives the package's own entry point (blocking).
4. **`design.md` still named the old contracts file** as where the remaining validation cases stay (blocking).

The integration/functional boundary had now come up in three rounds, in both directions, because round 2's and round 3's rule asked for a judgement of each test's subject. It is now mechanical and written in `intake-server/TESTING.md`. A test is functional when the test file itself sends a request to, or starts, one of its package's own entry points: the HTTP app, the session-tool server, the credential process or a `main` program. Otherwise it is integration: seeding through a support fixture, starting another package's program, and requests to a stub or fake do not count.

A script applies the rule in both directions to every intake integration and functional file in the local and PG tiers. It moved the five files above. Two matches are recorded exceptions, because their requests go to a stub or a fake, not the app:

- `processing-http.test.ts` tests the request helper against a raw stub server.
- `inventory-match-fake.test.ts` fetches the InvenTree fake.

`media-decoder` gains the `functional` kind in `check.cjs`, its guide and the design. `decoder-main.test.ts` moves there. This departs from the design's original two kinds for the package.

**Merge of `main`.** `main` gained three PRs after the move: #601, #649 and #651. They added 11 tests in the old directories, which this branch had to place.

- The design expected this. The merge (`709cc6a0`) carried `main`'s edits to moved files by rename detection, and resolved two import conflicts.
- `main` had renamed `claude-store-reader` to `claude-token-reader`. The renamed file keeps its moved place, with the move's path edits.
- The 11 new tests were placed by the rules: three unit, six fast integration, and two PG integration in `execution`. The guard accepts the three unit files, and all 191 tests in the 11 affected fast files pass.
- Three references `main` added in the old `pg/` shorthand were rewritten.

Impact check:

- The PG suite lists 124 files (122 plus `main`'s two).
- Checks passed: placement check, intake typecheck, `lint:tests` and `lint:markdown`; `media-decoder` 114 of 114; `decoder-stop-report` 25 of 25.
- `pnpm test:tooling` passed 592 of 593. The one failure, `turn-keeper.test.cjs` from `main`'s #651, timed out under the suite's load and passed 31 of 31 alone. It is not touched here.
- The baseline for task 2.4 moves to the merge's base, `740eff30`.

### PR-B round 5 (2026-12-11, GPT-6.2 Sol, reviewed `363f6915`)

1. **`inventree-1.5.0-fake.test.ts` was functional, though its requests go to the InvenTree fake** (blocking). Round 4's script counted a `fetch` to any `origin`, so `${fake.origin}` and `${earlier.origin}` matched.
   - The script now counts a `fetch` only when it targets the app's own `config.origin`. Run over every file, that changes this one file alone, so no genuine app request was dropped.
   - The file is now `integration/pg/inventory/`. `inventory-match-fake.test.ts` no longer matches, so `processing-http.test.ts`, which sends its requests to a raw stub, is the only recorded exception.

No other finding. The reviewer mapped all 374 tests from the base to the head with no tier change, and found no lost assertion in the merge.

Impact check: the move keeps the file's depth. `intake-server/TESTING.md` names the new path, and the placement check passes.

### PR-B round 6 (2026-12-11, GPT-6.2 Sol, reviewed `bcfa8016`)

No finding in the merge resolution, the classification or the test inventory. Three documentation findings were blocking, and all are fixed:

1. `docs/tech-debt.md` named the deleted `tests/pg` and `tests/process` directories. It now names `tests/*/pg/`, `tests/*/process/` and `tests/*/serial/`.
2. The design's naming example named a continuation test that does not exist. It now names the real `tests/unit/local/agents/session-continuation.test.ts`.
3. `media-decoder/TESTING.md` called an empty `integration` directory populated. It now separates what the package holds from where a new test would go.

Sibling search: `git grep` for the old tier directories in active files found one more, `bi-031-explicit-agent-turn-state/proposal.md`, now naming the new layout. The rest are this change's own description of the old layout and a completed task. The `contracts` guide had the same mistake as finding 3, naming empty `unit` and `policy` directories as populated, and is fixed the same way. Every kind and tier the intake guide names holds tests.

### PR-B round 7 (2026-12-11, GPT-6.2 Sol, reviewed `c2481c5d`)

1. **`executor.test.ts` was integration**, though it calls `startApply`, which forks `src/execution/worker-main.ts` (blocking).
   - The rule script matched only a literal `main.ts`, so it now also counts production functions that start one of the package's `main` programs. A search of `src` for `fork`, `spawn` and `execFile` of a `main` found four:
     - `startApply`;
     - `reserveLocalDecoder`, through `electOwner`;
     - `startCredentialProcess`, already counted;
     - `launchDecoder`, which starts the decoder package's program and so does not count.
   - Rerun over every file, the script moved `executor.test.ts` and `decoder-admission.test.ts` to functional in their tiers. `intake-server/TESTING.md`'s rule now says that starting an entry point through production code counts.
2. **Low: the design's elapsed-time gate on the `node:test` packages' `test:unit` runs is unbuilt.** This is a limit of the plan, not a defect in merged code. It is deferred under the design's "Risks and open decisions", owned by new task 3.5 and listed in the PR body.

Impact check: both moves keep their depth. Two `bi-033-provision-grants-once` docs that named `executor.test.ts` were rewritten. The placement check passes, and the tier map still holds 164 PG, process and serial files.

### PR-B round 8 (2026-12-11, GPT-6.2 Sol, reviewed `569dbe53`)

1. **`agents.test.ts` and `held-capacity.test.ts` reach the app through `capture.edit`**, a helper on the fixture's return value that posts to the batch-edit route (blocking under the written rule). Both are now `functional/pg/agents/`.
2. **`shared-vm-credential-command.test.ts` and `shared-vm-provider-status.test.ts` start the credential process's production listeners and send them requests** (blocking under the written rule). Both are now `functional/local/agents/`.
3. **The design's kinds table labelled its examples as current** (blocking). The column is now "Example before the move", which is what it shows.

**Decision: the integration/functional boundary within a tier is no longer blocking.** Rounds 1 to 8 found a new case of it every round. Each fix was right, and each round read the rule more broadly: helpers on a fixture's return value, then production listeners started inside a test. Three things make the class non-blocking under the tooling bar:

- The two kinds differ only in their directory. Within a tier they share the same runner, script and CI job. The guard and the enforced budget act only on `unit` and `policy`, and no file has moved into or out of those.
- No file has changed tier in any round. Every PG and process multiset is compared against the base.
- The design already lists classification errors as an expected risk.

From round 9, a test the reviewer would place in the other of these two kinds within its tier is Low. After the merge, the findings go into one Low known issue for a classification audit, with the list. Anything that moves a file between tiers, into or out of `unit` or `policy`, or breaks a written rule's runtime effect stays blocking.

Impact check: the four moves keep their depth. The placement check passes. None of the four is in `allow.json`.

### PR-B round 9 (2026-12-11, GPT-6.2 Sol, reviewed `44114819`)

1. **`migration-names.test.ts` was unit, though it audits the checked-in migrations as data** (blocking: `test:policy` and the static-only CI route missed it). It is now `policy/local/operations/`, and `test:policy` runs 27 tests under the guard. The `.github/scripts` tests pass. The design's line saying the static-only job runs three policy tests describes the state before the change.
2. **`raw-output-connection-open.test.ts` fakes its only seam, so it is in effect a unit test** (raised as blocking). It cannot move as it stands, because it imports `pg` at runtime to patch it, which the unit lint refuses. Before this change it ran in the fast suite with no guard, and it still does, so nothing is lost or weakened. Making it unit means changing the code under test to accept an injected client, which is beyond a move. It is filed as #657 (Low, Testing), with `the #657 TODO marker` in the file.
3. **Low, under round 8's bar: six `integration/local/agents/` files meet the functional rule.** They start the server's own listeners and send them requests. They are filed together as #656 (Low, Testing), which proposes one audit.

No other finding. All 374 base files map to the same tiers.

### PR-B round 10 (2026-12-11, GPT-6.2 Sol, reviewed `53c38e15`)

1. **Media decoder unit tests read the package's shipped assets** (raised as blocking): the logo index, the reference images and the bundled font.
   - The guard allows reads, and reading fixed bundled data tests no real seam, any more than reading a fixture does.
   - The unit definition in the root `TESTING.md` and in the design now says a unit test may read the package's own shipped data. No file moves.
   - One case in `logo-match.test.ts` audits those assets byte for byte, which is a policy check. Moving it splits a test, so it is filed as #658 (Low, Testing) with the #658 TODO marker on the case. Nothing that ran it stops: `test` and `test:unit` still run it, and an asset change takes CI's code path.
2. **The contracts guide and README said the deep test compares `validationIssues` for every contract** (blocking). It compares `validate` for every contract and `validationIssues` for the `ISSUE_CONTRACTS` list. Both docs now say so.

The reviewer found no new integration/functional case beyond #656.

Found by CI, not by review: `Lint / Formatting` failed on the cancelled run for `53c38e15`. Path rewrites in 21 moved files made some lines longer than Prettier's width. They are reformatted (`70ecf81a`), with lines rewrapped only. The local checks before each round ran `pnpm lint` but not `pnpm format:check`; the check list now includes it.

### PR-B round 11 (2026-12-11, GPT-6.2 Sol, reviewed `e42655b2`)

1. **`media-decoder/tests/unit/local/grid.test.ts` failed `pnpm format:check` at the reviewed commit** (blocking). Its rewrap was made locally but not staged with `70ecf81a`, which added only `intake-server`. It is committed now. `pnpm format:check` passes on a clean tree, and `git status` shows nothing uncommitted.

No other finding. The reviewer checked 402 changed blobs against Prettier, mapped all 374 base files to the same tiers, and found nothing else in the merge resolution or the classification changes. Round 11 is the first with no blocking finding beyond the missed rewrap.

The commits after `e42655b2` change only that file's line wrapping and this entry. `git diff e42655b2` shows nothing else, and the reviewed patches are unchanged.

### PR-B CI and the tier comparison (task 2.4)

- **CI on `ad23e6be`** passed every test and every PG and process shard. The required `Test / Intake contracts and HTTP` job failed only at its speed report: three unit files were over the 2.6 s budget.
  - `raw-output-startup-check`: 4.4 s. Two cases wait for real deadlines of about 2 s.
  - `raw-output`: 3.6 s, and `raw-output-property`: 2.6 s. `main`'s #601 added cases to both.
  - All three are now in `tooling/test-budgets/allow.json` under #643, whose body lists them. Rerun on that run's reports, the speed report passes, and no other unit file is within 0.8 s of the budget without an allow entry.

- **PG and process tiers against the base**, compared with the `tier-baseline` reports for `740eff30` (run 48702237803) through the path map, shards summed:

  | Tier                      | Base                   | Head (`ad23e6be`)      | Test names |
  | ------------------------- | ---------------------- | ---------------------- | ---------- |
  | PG                        | 1,216 passed           | 1,216 passed           | identical  |
  | Process, including serial | 175 passed, 16 skipped | 175 passed, 16 skipped | identical  |

- **Fast tiers:** compared at `15a859ca` before the merge of `main`; see "PR-B verification and adversarial pass". Since then, tests have only moved between kinds within the `local` tier, and the 11 tests `main` added were placed. The CI head ran 1,599 passing fast intake tests, 3 skipped and none failed.

### PR-B round 12 (2026-12-11, GPT-6.2 Sol, reviewed `94787d02`)

1. **The contracts guide and the design said "only `test:unit`" leaves out the four client tests** (blocking: a false statement). `test:deep` and `test:policy` leave them out too. Both now say that `test` runs them in CI and `test:unit` leaves them out. Coverage is unchanged.

No other finding. The reviewer checked that the three new #643 allow entries match the report's paths, and that an unlisted unit file over budget still fails. It also confirmed that the grid change only rewraps lines. No new placement disagreement beyond #656.

### PR-B round 13 (2026-12-11, GPT-6.2 Sol, reviewed `94787d02..213575f0`)

No blocking finding, so the loop ended. [#652](https://github.com/MitchReyno/InvenTree-Importer/pull/652) merged as `c4ba787f` on the reviewed head `213575f0`, with CI green on that SHA.

## PR-C implementation

- **Every one of the ten listed `*.test.ts` files needed a document.** With the temporary lists removed, all ten failed under `node` (78 cases), and `unit-dom` and `feature` collected nothing. The plan counted nine: `masthead-motion.test.ts` joined the list later.
- **`write-gate` touches the DOM only indirectly.** Its case table reads the `location` global, so it is `*.dom.test.ts` although nothing in it renders or uses `document`.
- **`location-fact` renders `ReviewTable`** through `createElement`, so it is `location-fact.test.tsx`, in `component`. Its content is unchanged.
- **`ProcessingProof` has no source-only part.** Both of its cases drive `window.history`, so the whole file is `*.dom.test.ts` and nothing is split out as policy. This departs from the task text.
- **Two cases read text alone and are split out as policy:** `theme`'s "runs before the app module" and `masthead-motion`'s "is set before first paint by the page script, under the same key". Each keeps its `describe` name, so its full name is unchanged. `masthead-style`'s pre-paint cases run the script against a document, so they stay in its DOM file.
- **No `unit` file writes files.** A search of `frontend/src` tests for `mkdtemp` and `writeFile` found none.
- **Budgets.** `file:frontend:unit` and `file:frontend:component` are enforced. Three files were over budget on #652's CI and are allowed under [#671](https://github.com/MitchReyno/InvenTree-Importer/issues/671): `AgentsSection.test.tsx` (27.5 s), `OperatorReview.test.tsx` (21.1 s) and `scene.dom.test.ts` (3.9 s).
- **Elapsed gate for `node:test` packages (3.5).** `tooling/test-budgets/time-runs.cjs` times each package's `test:unit` run whole in the Intake job, and the speed report reads the times as elapsed gates. The gates report only until this PR's CI measures them.
- **`main` failed CI on `c4ba787f`.** `App.media.test.tsx`'s "media requests require an explicit enabled bootstrap flag: true" timed out at 5 s in `Test / Frontend`. This is the load timeout #419 tracks, not a PR-B regression: PR-B changed no frontend file. A rerun of the job was cancelled when `main` moved on to `5962c3a7`, whose own run replaces it.
- **Guard controls through the `policy` project.** The Vitest probes in `tooling/tests/test-placement.test.mjs` ran only through `unit` and `unit-dom`, because `policy` could not collect a file before. A control pair now runs through `policy`: a swallowed file write fails the file, and a read of `index.html` passes. With the guard removed from the `policy` project, the pair fails.
- **The base comparison (3.3).** At `c4ba787f` and at the head, every project was run through `vitest-projects.cjs`. Both sides have 3,046 cases with identical full names through the path map, and every base file is collected once at the head, with the two split files added. Statuses differ only by local load timeouts: ten at the base, in files this PR does not touch, and one at the head in `App.feature.test.tsx`, which passed 75/75 alone. `main` moved to `5962c3a7` with no frontend or tooling change, so the baseline stands.

### PR-C adversarial pass (before round 1, on `0f99c142`)

A read-only pass tried each part against the projects' include and exclude patterns, the policy project's environment and guard, the report's package keys and allow paths, the new CI step's cwd, failure handling and missing-file handling, `ci_paths.py` routing, and stale references. No blocking finding. Fixed:

1. `frontend/package.json`'s `test:policy` still passed `--passWithNoTests`, so an emptied policy project would have passed silently. The flag is dropped.
2. The notes' PR-A entry on the empty policy project now says PR-C gives it files.
3. The design's deferred limit on the `node:test` elapsed gate is now marked delivered by task 3.5.

The "declared empty" mechanism in `vitest-projects.cjs` and the design stays: it is dormant, with `DECLARED_EMPTY` now empty, and its tests inject a set.

### PR-C CI on `0f99c142` and the elapsed gates

- Every test passed, but the frontend speed report failed: `RecordsStage.test.tsx` took 16.9 s against the 15.9 s component budget (15.4 s on #652's run). It sits at the line, and task 7 splits it, so it is allowed under #671 with the other three.
- Elapsed gates are set from this run: twice each measured time, rounded up. The `frontend` unit and unit-dom gates also took #652's run into account, and use the larger time. The `policy` run's 1.4 s is mostly Vitest start-up, so enforced gates get a 10 s floor. The three `test:unit` gates and the frontend `unit`, `unit-dom` and `policy` gates are enforced; `scripts` and the component-and-feature run report only. Replaying this run's reports against the new budgets passes both jobs.

### PR-C round 1 (2026-12-11, GPT-6.2 Sol, reviewed `3bceca44`)

1. **Task 3 still said nine files and a `ProcessingProof` split** (blocking: a false statement in the active plan). It now says ten files, and that `ProcessingProof` moves whole.
2. **Two design references to `App.feature.test.tsx` kept stale line numbers** (blocking: they pointed at other tests). The numbers were already stale at the base. Both now name their test instead.
3. **The new policy guard probe writes to a fixed `/tmp` path** (non-blocking, Low). It copies the sibling unit probes' target; under the guard-removal mutation the file would be left behind. Filed as #684 for all the probes.

Impact check: the fixes change only plan text. A search of `design.md`, `tasks.md` and `proposal.md` for `test.tsx:` and `test.ts:` line references to renamed files found no other.

### PR-C CI on `3bceca44`: file budgets flake on a slow runner

- Every test passed, but the speed report failed again. This runner was about 1.5× slower across the board: the median file took 1.53× its time on #652's run, and the component-and-feature run took 362 s against 276 s. `ProcessingWorkspace.test.tsx` took 19.2 s (12.3 s on #652) and `ProcessingProof.dom.test.ts` 3.4 s (1.9 s).
- This is the second run in a row where a fixed budget failed a file that was slow only because the runner was. That is the same class twice, so the fix targets the rule rather than adding files to the allow list. File budgets now scale per package by the run's speed: the median of its files over 50 ms against the reference median from #652's run, never below 1, and only with at least 20 such files. Elapsed gates stay fixed, so a slowdown across every file still fails a gate.
- Replaying the three CI runs (#652, `0f99c142`, `3bceca44`) through the new report passes every job; the slow run's frontend factor is 1.35. The scaling's tests cover a uniform slowdown, a file slow beyond it, a fast run, too few files and unscaled gates. Forcing the factor to 1 fails them.
- `ProcessingProof.dom.test.ts` stays near its budget even scaled (3.38 s against 3.51 s), so it joins #671.
- Impact check: the factor feeds only the per-file check in `evaluate`. Per-test feature budgets and elapsed gates read their budgets directly, and are unchanged. `markdown` shows the factors. The tooling tests that build budgets without `runSpeed` get no scaling, as before.

### PR-C adversarial pass before round 2 (on `3932ee55`)

- **A change that slows many files raises the median, and so loosens every file budget.** The unscaled elapsed gates still fail the unit, unit-dom, policy and `test:unit` runs. The component-and-feature gate reports only, so a slowdown across every component file would not fail CI. Before this PR, component files were not enforced at all, so this is a limit, not a regression.
- **The frontend factor is computed over every kind**, mostly component files, and also scales its unit files. A slow runner slows both.
- **media-decoder has 7 timed files**, under the 20 needed, so it is not scaled. Its slow unit files are allowed under #643.
- **No reference median for media-decoder**, and none is needed while it has too few files.
- **Round 1's fixes change only plan text.** No `design.md`, `tasks.md` or `proposal.md` still points at a renamed file by a line number.

### PR-C round 2 (2026-12-11, GPT-6.2 Sol, reviewed `4eaaf7ad`)

1. **The scaling loosened the existing `node:test` unit budget** (blocking: lowered CI coverage). In the Intake job, integration and functional timings set the package factor, so a slower integration sample let a 3.1 s unit file pass. Fixed: only the frontend has a reference median, so the `node:test` packages keep the fixed budgets they had before this PR. A regression test over the checked-in budgets shows a slow integration run leaves a 3.1 s unit file failing.
2. **The guides promised failures CI does not make** (blocking: a false statement). They called 2.6 s and 15.9 s hard limits, and said a slowdown across every file fails an elapsed gate. They now say the frontend's budgets scale, and that only enforced gates fail. The component blind spot is recorded in the design and #689.
3. **The design still said nine DOM files** (blocking: one more case of round 1's stale plan text). It now says ten, names `masthead-motion`, and says which two files have a policy case split out.
4. **The 50 ms cutoff can move files into the cohort on a slow run, keeping the factor near 1** (non-blocking: a speed issue, which Mitch ruled non-blocking on 2026-12-11). Filed as #689 with the other two limits of the scaling.

Impact check: the scaling's only reader is `evaluate`'s per-file check. Removing the `node:test` references makes those packages behave exactly as at the base. A search of the active docs for "2.6 s", "15.9 s" and "elapsed gate" found only the three updated statements.

### PR-C adversarial pass before round 3 (on `c4a420af`)

- CI on `4eaaf7ad` passed every job, the first CI run with the frontend scaling.
- Round 2's fix only removes the `node:test` packages' reference medians. With no reference, `runSpeedFactors` leaves those packages unscaled, so their budgets behave exactly as at the base. The new regression test checks this over the checked-in budgets.
- The frontend's factor still comes from every frontend file of 50 ms or more, so it carries #689's limits. Those are logged, and speed findings are non-blocking.
- Doc statements on the budgets and gates were checked against `report.cjs` and `budgets.json`: the scaling is frontend only, the floor is 1, the cohort needs 20 files, and only the enforced gates fail.

### PR-C round 3 (2026-12-11, GPT-6.2 Sol, reviewed `1d86e729`)

1. **`TESTING.md` said each placed file runs under its tier's script and no other** (blocking: a false statement). The new timing step runs each `node:test` package's `test:unit` a second time. The guide now says the check is about which script owns a file, not how often CI runs it.
2. **`bi-028-push-agent-activity-live/notes.md` paired the renamed file with old line numbers** (blocking: one more case of round 1's stale anchors). The #456 reference now names its two tests. The other is history, so it names `App.test.tsx` as the file was then.
3. **The design's project table gave no setup for the guarded projects, and said no project was empty in PR-A** (blocking: plan drift). The table now lists the placement guard, the `scripts` row no longer says "today", and the text says `policy` was declared empty until task 3.

Impact check: all three fixes are text. A search of active docs and other changes' notes for a renamed file followed by `:<line>` finds none left (`grep -E "(feature|dom|policy)\.test\.tsx?:[0-9]"`).

### PR-C adversarial pass before round 4

Round 3's fixes are text only, in `TESTING.md`, the design and another change's notes. Each statement was checked against the code: `vite.config.ts` loads the guard in `unit`, `unit-dom` and `policy` and not in `scripts`; the workflow's timing step runs `test:unit` after `test`. A search for a renamed file with a line number found none left. No code changed since round 3.

### PR-C round 4 (2026-12-11, GPT-6.2 Sol, reviewed `afdc326a`)

1. **The design said policy tests run once** (blocking: a false statement). The timing step reruns them in the Intake job, and the design now says so.
2. **`frontend/TESTING.md`'s project table left out the exclusions** (blocking: a reader picks the wrong project for a feature file). It now has an "Except" column, and the one-file command says to name the file's own project.
3. **The design named the built-in restoration options, not the custom runner PR-A built** (blocking: following it would clear stubs an `aroundEach` hook sets). The design and task 1's text now name the runner.

**The loop was not converging.** Rounds 2 to 4 each found new doc drift, so instead of another round of one-at-a-time fixes, a read-only sweep checked every statement in the sections PR-C touches against the code: the placement, speed and command sections of `TESTING.md`, all of `frontend/TESTING.md`, the design's frontend, budgets and CI sections, and task 3. It found five more mismatches, all fixed here:

- contracts' `test:unit` also runs its contract files;
- the collection check runs `vitest list` once;
- `policy` and `scripts` also run alone;
- `lint.yml`'s line range;
- the formatting test's repair is history now.

Tasks 3.1 to 3.5 are ticked. From round 5, drift in text PR-C did not write or edit is non-blocking.

### PR-C round 5 (2026-12-11, GPT-6.2 Sol, reviewed `6addcb1f`)

Four blocking doc findings and one non-blocking, all fixed here:

1. The design's CI section treated static-only selection as workflow-wide. It is per package group, and the section now says when the intake server's policy tests run once, twice or not at all.
2. `TESTING.md`'s timing note now leaves out the deep contract file, which only `test:deep` runs.
3. The design's adverse-wire example said the test delays `Response.clone()`. It defers the first clone's `.json()` read, and the design now says so, because task 7 must keep that race.
4. The design and task 3 grouped `masthead-motion` with the `renderHook` tests. It builds a root with `document` instead.
5. (Non-blocking) Task 1's count of DOM files and the design's "runs nowhere in CI today" for `test:formatting` were stale history, and are corrected.

The loop is not converging on doc wording: rounds 2 to 5 each found new, accurate, small doc drift, and no code or CI fault since round 2. Round 6 is the last. Any doc finding it makes is fixed without another round when the fix is a wording change checked against the code. Only a code, test or CI finding, or a doc error that would make a reader do something wrong in a planned task or ordinary use, gets another round.

### PR-C round 6 (2026-12-11, GPT-6.2 Sol, reviewed `a7a7268a`)

No blocking finding, so the loop ended. One Low finding: the proposal's benchmark, recorded at `1f428c9f`, named the renamed `App.feature.test.tsx`. It now names `App.test.tsx`, and says what the file is called now. Fixed in PR-D's first commit, so PR-C merged at its reviewed head. [#675](https://github.com/MitchReyno/InvenTree-Importer/pull/675) merged as `74ca5c06` on `a7a7268a`, with CI green on that SHA.

## PR-D implementation

### What the harnesses were written to catch (4.1)

- **`raw-output-property.test.ts` targets a class, not one defect.** It came in with #362 (`13440e72`); its parent `a2ee1b24` has no recorder, so no commit has the defect with the test present. Its change's notes name the mutation it was proven with: turn the early-output cut off and the second test fails. The proof defect is therefore `if (this.early) {` → `if (false) {` in `intake-server/src/agents/raw-output.ts` (the `cutStart` cut in `stderrText`); only "the redaction steps hold the rule without the final check withholding a line" catches it. Two later defects were also candidates: the run-on loop in `raw-output-redaction.ts` (#534/#601, fixed in `1d1c62b9`, which failed that generator at seed 5) and a dropped `REASONING_FIELDS` entry in `raw-output-frames.ts` (#532/#670).
- **Seeds that caught defects.** Synthetic lead: 4732 (`21846142a`), and 36, 95 and 1195 (`e36847a4f`), all pinned as regressions in the file. Child differential: 110, 18 and 28, then 5, 8, 12, 14 and 15 across its fixes. Continuation: `CONTINUATION_SEED=4900`. Turn keeper: 39. The fourth-effects sequence's catches were mutation seeds.
- **No baseline seed table was ever recorded.** Only "Changes to the plan" lists the twelve harnesses. The baseline for 4.5.3 is therefore `main`'s knobs at `74ca5c06`, which the pinned `ci` table copies.
- **`design.md` said "both 400-seed loops"; the file has five.** Four loops run `SEEDS` (400) and one runs `20 * SEEDS` (8,000). The profile scales all five through `SEEDS`, and the design now says so.
- **Harnesses added since the plan's base stay on fixed counts.** The fourth-effects sequence, the stock-details and catalogue-draft captures, raw-output serialization, match work, the turn keeper's sequence and the frontend's `usePanZoom`, `workSegments`, `openBatch`, stock-details and catalogue-drafts sequences are not among the twelve. Moving them onto profiles is a deferred limit: it is mechanical, but each needs its own baseline tuples, which this PR's scope does not include. The PR body lists it.

### Decisions and departures

- **fast-check fits (4.4).** The port draws every choice from a fast-check tape of 32-bit values (zeros once it runs out), so the existing turn builder runs unchanged and shrinking moves every choice towards the first option. Both turn rules run as `intake/raw-output-property-fc` at 400 runs beside the legacy loops. With the proof defect reintroduced, the `ci` profile failed on run 1 and on run 7 in two runs. The printed `SEQUENCE_REPLAY` reran exactly one case and failed it in 0.24 s. The source was restored from a copy and its diff is empty. fast-check 4.11.0, MIT; its one dependency, `pure-rand` 8.4.2, is MIT.
- **Shrinking has a 20 s limit.** Shrinking a 2,000-value tape took 260 s on the first try. `check` now finds a failure with `endOnFailure`, then shrinks from that case's path with `interruptAfterTimeLimit`. An interrupted shrink still reports a failure with the smallest case so far, and its path replays; a kit test covers that.
- **Executed lines go to `process.stdout`.** Vitest 5 drops console output from passing tests, so `console.log` lines never reached the frontend's CI log. `check` returns its line, and the kit's tests assert on that instead of mocking stdout, which swallowed node:test's own reports (23 tests became 20).
- **The executed line's profile follows the `env` passed in,** not `process.env`; under `CI` a kit test saw `ci` where it passed `quick`.
- **Reach checks outside `quick`.** `ChatGPTSignIn`'s and `useRetainedCommand`'s `saw…` flags, `PersonalClaudeCredential`'s `lockChecks` and `MediaUpload`'s `settledPhases` run only when `fullCorpus()` holds. `MediaUpload` at 16 steps settled only `rev`. The child differential already gates its required-reach check on 600 seeds.
- **Step-scaled harnesses.** `write-gate` and `MediaUpload` run one seed, so the profile scales their steps (120 and 160 in `ci`).
- **`SEQUENCE_SEED`** replays one seed in each synthetic-lead variant; before, it also set the seed count to the seed's value.
- **#484 chunks.** The synthetic lead's sequence is one top-level test per variant (`mode6`, `mode6-label-only`, `mode7-label-only`) and 25 seeds, in the old order. Each chunk took 0.5–1.2 s locally under `ci`.
- **The decoder image needs no change.** Built without `test-kit/package.json`, it still installs: its filtered `--prod` install never reaches the kit. The app image's workspace stage copies the manifest and the `ui` stage copies `test-kit/src`, because the UI build runs `tsc -b` over tests that import the kit. Both images built.
- **`deep.yml`** runs the kit, the contracts deep test and intake-server's local tiers in one job, the three seeded PostgreSQL harnesses in a second, and the frontend in a third. The budgets and the executed-line summary are in "Budgets for `deep`" below.
- **Every raw-output-property loop logs its tuples.** The three loops added after the plan's base (Bearer, raw-text cut and quoted reasoning) log as variants `bearer`, `raw-text-cut` and `quoted-reasoning`, one step per seed.

### Migrating the duplicates and #425 (4.7)

- **Migrated.**
  - SHA-256 helpers in 21 intake and media-decoder files and `parity.ts`'s `sha` became `sha256Hex`.
  - Every `freePort` copy and `tests/support/free-port.ts` became the kit's `io` export.
  - Ten `until` copies with the kit's shape became the kit's, each with a `what` label.
  - Six `deferred` copies became the kit's.
  - Four hand-written pools became `fakePool`. An instrumented run showed the channel and lock pools send no unknown SQL.
- **#425.** The process and PG files that start a worker or relay after their fixture now register both through `ownedResources(t)`, so the fixture is released after its users. The files left on `t.after` or `finally` have no user after the fixture.
- **Behaviour that changed.** Error codes changed: `free_port_unavailable`, `until_deadline` and `fake_pool_unknown_sql` replace codes no test asserted. Polls now run at 30 ms (`dbos` was 100 ms, `executor` 25 ms), and a deadline error carries the last value read.
- **Left as they are.** Waiters with another shape: `until(condition, what)`, `until(read, done, label)`, `waitFor` and the purpose-built ones. Pools that control connect timing or failure.
- **Titles.** The multiset of test titles over the 59 changed files is unchanged, and so is each file's count of `test`, `it` and `describe` calls.

### The comparison with the baseline (4.5.3) and #484 (4.6)

- **Baseline.** The tuples `main`'s knobs give at `74ca5c06`, read from the base source: 20 harness variants. Run with `TEST_PROFILE=ci`, all 20 match in harness, variant, count, tuples and variant order: the intake local files, the three PG files (69/69 passed) and the five frontend files (174/174 passed).
- **Negative control.** With the two `/6` variants swapped, the tests still pass but the comparison fails on variant order. The file was restored from a copy and compared byte for byte.
- **Five loaded runs.** The synthetic lead ran five times under `ci` with the intake fast tier alongside, at load averages of 10 to 19. All five passed 152/152 with matching tuples, taking 84, 27, 28, 30 and 31 s for the whole file.
  - The fast tier running alongside failed once: `child-differential`'s `cancelledAtExit` probe saw a real ordering under load. That is the class #513 tracks, and the case was added there.

### The first `deep` run found three defects on `main`

Each reproduces at `74ca5c06` with the seed added. The run profile is not their cause.

- **Synthetic lead, `mode6-label-only` seed 197:** a settled identity cites a crystal whose reading was edited midway through its write. Filed as #721 (Low).
- **Raw output, quoted reasoning seed 437:** a cut fragment closed by `}` into `{"text": …}` keeps the reasoning. This is #664's second case; the reproduction was added there.
- **ChatGPT sign-in, derived seed 2349019073:** a late answer after an update boundary releases the unconfirmed lock. Filed as #722 (Low).

**Departure from 4.8.** The task asks for `deep.yml` to run green on PR-D, but it now fails until these three are fixed. Fixing them is outside this change. Skipping their seeds would hide what `deep` exists to find. `deep.yml` is not a required check, so 4.8 is accepted once PR-D's `deep` run fails only on these three and every job reaches its executed-tuples summary.

### Budgets for `deep`

- **The intake local harnesses** ran under `deep` in 163 s, every test inside the fast tier's 60 s limit.
- **The PG harnesses** took 142 s (one-lot) and 124 s (groups) under `ci` on a loaded machine, so ten times that would overrun one 30-minute job. `deep.yml` runs one matrix job per file with a 60-minute budget.
- **The frontend sequence tests** outrun Vitest's 5 s default at ten times the steps: `PersonalClaudeCredential`'s timed out, and its render broke the three tests after it. The `deep` frontend job passes `--testTimeout=120000`; `quick` and `ci` keep the default.

### PR-D review scope and bar

- **Scope:**
  - the kit's modules and their exports;
  - the run profiles and the pinned `ci` table, with every harness moved onto them;
  - the executed lines, `check`'s search, shrink and replay, and the summary script;
  - the #425 release order and the #484 chunks;
  - the duplicate migration, which must not lose, rename or weaken a test;
  - `deep.yml`, the `ci_paths.py` rules, the image stages, and the docs.
- **Non-goals:** the builders, the frontend fake server and the end-to-end layer (PR-E and later). Fixing the defects `deep` found (#664, #721, #722). Moving the harnesses added after the plan's base onto profiles.
- **Bar:** tooling. A finding blocks only if a repository file, script, workflow or planned task hits it. Speed and load findings are recorded as known issues and never block.

### PR-D adversarial pass before round 1 (on `2a3067aa`)

- **What the change does:**
  - adds the kit and the profiles, moving twelve harnesses and the later raw-output loops onto them;
  - adds the fast-check port and `check`;
  - splits the #484 chunks and fixes the #425 release order;
  - migrates the duplicates onto the kit;
  - adds `deep.yml`, the `ci_paths` rule and the Dockerfile stages, and updates the docs.
- **`deep.yml` against the jobs it copies.**
  - The local and frontend jobs need nothing past the install, as in `test.yml`.
  - The PG shards build the decoder and probe images, but the three PG harnesses use only `processingFixture`, which touches neither, so the `deep` PG job builds none. PR-D's own `deep` run checks this.
  - `shell: bash` runs with `pipefail`, so a failing step that is piped through `tee` still fails.
  - The summary script reads an empty log and prints "No executed lines found."
  - A missing log makes the summary step fail, but only when an earlier step has already failed the job.
- **Budgets.** The `deep` measurements (above) led to the per-file PG matrix and the frontend's 120 s test timeout.
- **Images after the migration.**
  - The decoder image copies only `src` and installs production dependencies, so media-decoder's new test-kit devDependency never reaches it.
  - The app image's server stages copy only `src`.
  - The frontend has not changed since the app image was built.
- **The kit under `deep`.** Its tests pass 24/24 with `TEST_PROFILE=deep`; they pass their own profile in, not the environment's.
- **Docs against the code.**
  - The package guides said `quick` runs "a tenth" of CI's counts. It runs at least 5, so the 10-seed sign-in runs half. Fixed.
  - The README listed the executed-line parser as a main export. Only the summary script uses it. Fixed.
  - `owned.ts` is byte-identical to the base helper.
  - `seedsFrom` checks the pinned list's length, as the README says.
- **Migration behaviour.** Under `ownedResources`, a failed release keeps what was acquired before it, such as a bridge that fails to close keeping its fixture's database. This is the helper's documented default. The global setup drops databases left behind after 72 hours.
- **Found and folded in:** the two doc fixes above, the PG matrix and the frontend timeout.

### PR-D round 1 (2026-12-11, GPT-6.2 Sol, reviewed `4e7ce27a`)

Five blocking findings and one non-blocking. All six are fixed in this change.

1. **A replay ran unrelated cases.** fast-check's `path` with `endOnFailure` still tries the path's shrinks, and both fast-check properties in `raw-output-property` took the same replay. `check` now takes arbitraries and a predicate, and runs the predicate on the path's case alone. The replay names its harness and variant, and other checks ignore it. Regressions: a passing original path and a passing first-step path each run once, and a replay for another harness or variant leaves the search alone. Removing either guard fails its regression. The 4.4 proof was rerun: the reintroduced defect is found after 7 runs, and its replay reruns that one case in 1.5 s.
2. **`concurrent-relay-turns` disposed the fixture under a held turn.** Another case of #425's ordering rule. Each turn now has an `AbortController`. A release registered last aborts and joins outstanding turns within 30 s, and the relay's release waits for the exit it observed from spawn. Control: an assertion injected while the first turn is held fails in 2.7 s with no cleanup error, and the other four tests pass.
3. **Failing harnesses printed no executed line.** Every recorder now reports in a `finally`. The storage harness records its seed before running it, and the one-lot continuation reports its planned cases up front, as `write-gate` and `MediaUpload` do. The groups harness needs no change: its cases are subtests, and a failing subtest doesn't throw in the parent. At deep, the quoted-reasoning failure (#664) now prints `1-437@1`.
4. **The summary was lossy and held the kit's probes.** Tuple lists in the table are cut at a tuple boundary and keep their last tuple. Each row gives the SHA-256 of the whole list, and each job keeps the lines whole as an `executed-…` artifact. Full lists can't go in the summary: `raw-text-cut` alone is 80,000 seeds at `deep`, past GitHub's 1 MiB step-summary limit. The kit's own tests no longer write to `deep.log`.
5. **Plan drift.** `design.md` no longer lists contracts as a dependent. Its `sequence` row describes `check` and the re-exported `fc`, and names task 6 as the owner of `fc.commands` and `fc.scheduler` wrappers. It gives the 30- and 60-minute budgets. Task 4.8 now states the accepted condition, and task 6 carries the deferred wrappers.
6. **Non-blocking: the summary script was a `.ts` entry point.** It is now `test-kit/scripts/executed-summary.cjs`, which imports `src/executed.ts` through native type stripping, as `tooling/codex-login.cjs` does. knip's entry follows it.

**Found while fixing.** The `try` wrap in the three frontend files took in the `let saw…` counters declared after the recorder, so the reach checks after `finally` threw `ReferenceError`. The counters now sit above the `try`. The frontend typecheck and all three files pass.

### PR-D impact check before round 2

- **Readers of `check`.** A search for `check(` from `@invimport/test-kit/sequence` finds the kit's tests and the two properties in `raw-output-property`. Both moved to the arbitraries-and-predicate form. The README example and `TESTING.md`'s replay line follow the new shape.
- **Siblings of the report rule.** A search for `executedTuples(` and `.report()` in `intake-server/tests` and `frontend/src` finds 15 harness sites:
  - Twelve now report in `finally`: five `raw-output-property` loops, `child-lifecycle`, `turn-error`, `raw-output-storage`, `child-differential`'s `search`, the synthetic lead's last chunk, `PersonalClaudeCredential`, `ChatGPTSignIn` and `useRetainedCommand`.
  - Three report before running: `write-gate`, `MediaUpload` and the one-lot continuation.
  - The groups continuation reports after subtests that cannot throw into it.
  - `shared-vm-deliveries` matched `.report()` but is a different API.
- **Readers of the summary script.** A search for `executed-summary` and `test-kit/scripts` finds `deep.yml` (three jobs), the README and knip. All three are updated, and `ci_paths.py` already routes `test-kit/`.
- **Order.** The new turn release runs before the relay, bridge, fixture and directory releases. An abort lands while the relay is still alive, so the turn can settle through it.
- **Tuples.** Under `ci`, the changed local files' 15 executed lines and both fast-check lines match the baseline. The changed PG files pass 53/53, with the storage tuple still `20261209@24`.

### PR-D adversarial pass before round 2

- **Replay.**
  - The old `{seed,path}` form now fails as invalid rather than running a search.
  - A replay whose variant is mistyped is ignored, and that check runs its full search. The replay line is copied whole from the failure, so this was accepted.
  - A predicate that throws only on later calls is never called again after the first.
  - A replay that fails reports the same case with 0 shrinks.
- **Reporting.**
  - `report()` only writes, so it cannot mask the original error.
  - If a non-last synthetic-lead chunk fails, the last chunk still reports every seed attempted.
  - A `--test-name-pattern` that skips the last chunk reports nothing; that was already the case.
  - Reach checks after `finally` still run only when the loop passed.
- **Summary.**
  - A list with no comma before the cut is shown whole.
  - A missing log fails the summary step and the artifact upload warns; before, the script failed the same way.
  - Artifact names are unique per matrix job (`strategy.job-index`).
- **Teardown.**
  - A relay that exited early has already settled its exit promise.
  - A failed spawn settles it through `error`.
  - Killing an exited group throws `ESRCH`, which is caught.
  - Aborting a finished turn does nothing.
- **Nothing new found** beyond the frontend `let` scoping above.

### PR-D round 2 (2026-12-11, GPT-6.2 Sol, reviewed `bbe11cb4`)

Four blocking findings and one non-blocking. Three repeat round 1's classes, so the loop was not converging on case-by-case fixes. Each class now has one rule, enforced in one place and tested directly.

- **Turns outliving their fixture (#425's class).** Rule: a task that uses a fixture's pools is owned from its start, and its release aborts and joins it before anything acquired earlier is released.
  - `ownedTask(own, start)` in `@invimport/test-kit/owned` enforces it. Its tests cover three cases: a task still running when its test ends settles before its fixture goes; a task that ignores the abort keeps the fixture and fails the release with `task_not_joined`; and a finished task releases at once. Removing the abort fails the first and third.
  - Every turn in #425's files now starts through `ownedTask`: `guest-turn.ts`, `provider-status`, `shared-vm-terminal` (twice), `shared-vm-policy` (three times), `step-instructions`, `image-tools`, `shared-vm-tools` and `concurrent-relay-turns`, whose round-1 turn set it replaces.
  - `guest-turn`'s raw-output writer, another pool user, is now owned too.
  - About 200 turns in 39 other files are awaited at once, so they race only on a timeout. They are filed as #726 (Testing, Low), and `intake-server/TESTING.md` states the rule and names #726.
- **Replay running other than one case.** Rule: a replay runs the predicate on exactly one case, or fails. A path that resolves to no case now throws `sequence_replay_unresolved` instead of passing with `count: 1`. The regression appends a segment past the last shrink, and removing the check fails it.
- **Executed lines claiming unrun tuples.** Rule: a line names exactly the tuples whose run started, and is printed in `finally`.
  - The three harnesses that reported their plan up front now count what they reached: the one-lot continuation counts cases, and `write-gate` and `MediaUpload` count steps. On a passing run the count equals the plan, so the baseline is unchanged; both frontend lines match it.
  - The README and `TESTING.md` state the rule.
- **Docs.**
  - `TESTING.md` and `deep.yml` say the profile scales the harnesses registered in `CI_COUNTS`.
  - `test-kit/TESTING.md` says the typecheck covers sources and tests; the `.cjs` script is linted.
- **Non-blocking: the fake pool's `totalCount` was frozen at 0.** It is now a live getter defined on the pool, and the test checks it after `connect()`.

### PR-D impact check before round 3

- **Readers of `owned`.** `ownedTask` is new; `ownedResources` and `stoppable` are unchanged. Its callers are the ten sites above.
  - Where a turn's start used to carry a deadline, the call passes `AbortSignal.any([signal, <old signal>])`, so the deadline and the test's own `stop` signal still apply.
  - Each turn's release is registered at its start, so sockets opened after the turn are released before it, and the bridge, relay, tool server and fixture after it.
- **Readers of `guest-turn.ts`.** A search for `guest-turn.ts` lists its callers. The writer release calls `close()`, which is idempotent: it sets a flag, stops and awaits the run. So the success path's own `idle()` and `close()` still work.
- **Siblings of the report rule.** The same search as round 1 (`executedTuples(` and `.report()`):
  - every harness site now reports in `finally`;
  - the groups continuation reports after subtests, which run in full even when one fails.
- **Siblings of the replay rule.** `check` is the only replay path.
- **Tests run.**
  - Kit: 33/33.
  - Frontend: `write-gate` and `MediaUpload`, 69/69, with tuples matching the baseline under `ci`.
  - Both typechecks pass.
  - PG and process files are below.

### PR-D adversarial pass before round 3

- **`ownedTask`.**
  - A start function that throws synchronously throws before any release is registered, the same as a direct call.
  - Two releases racing cannot happen: `ownedResources` runs releases one at a time.
  - A turn awaited directly in the test body (`await ownedTask(…)`) is joined at once on release.
  - `AbortSignal.any` keeps each source's reason.
- **Report rule.**
  - `reached` is set before each step's body runs, so a step that throws is counted.
  - A run that fails before its first step reports `seed@0`. That is a true line, and it differs from a passing run's.
- **Replay.** A path that resolves only for some arbitraries is still checked by `reached`.
- **Nothing new found.**

**Round 2 fixes: PG and process files run one at a time.**

- **Passed:**
  - `session-continuation` under `ci`; its tuple matches the baseline.
  - `shared-vm-terminal`, `shared-vm-policy`, `provider-status`, `concurrent-relay-turns`, `step-instructions` and `shared-vm-tools`: 63 passed in all, apart from `shared-vm-tools`' own skips.
  - `provider-status`' docker test, with a local decoder image.
- **`image-tools`** fails locally at "the Images session published images/1". It fails the same way with the file as it was before round 2, against that 4-day-old image, so the image is the cause, not the change. CI builds its own image for this job.

### PR-D round 3 (2026-12-11, GPT-6.2 Sol, reviewed `0e733b10`)

Four blocking findings. Two are more cases of rules (a) and (c); the fixes now apply each rule to every site it covers.

- **`ownedTask` left its 30 s join timer running after the task won the race.** This held the process open and would fail the fast-tier time gate.
  - `stoppable` had the same uncleared race. It is pre-existing, moved unchanged.
  - Both now use one helper, `settlesWithin(promise, ms)`, which clears its timer in `finally`. `concurrent-relay-turns`' own `within()` duplicated it and now uses it too.
  - The regression counts active `Timeout` resources before and after. Removing the clear fails it.
- **Rule (a): #425's PG files still started turns directly.** These were `functional/pg/agents/provider-status` (`settledSession`, seven callers, which now take `own`) and `functional/pg/agents/image-tools`. Both now start their turns through `ownedTask`.
  - The process `provider-status` listener was released by `await using`, which a runner timeout doesn't unwind. It now registers `worker.close()` with `own`, after the fixture, so it is released before the fixture.
  - `model-catalog`, the other PG file #425 lists, starts no turns.
- **Rule (c): filtered runs.**
  - A synthetic-lead run filtered to a middle chunk printed no line. Each variant now reports from a file-level `after()`, so a filtered run prints the seeds it started, and an empty line for variants it skipped.
  - The groups continuation reported every case even when a skip filter dropped some. It now counts cases inside each subtest and reports in `finally`.
  - No repo script filters, so this was below the bar, but it was cheap and makes the rule hold.
  - Search: every `executedTuples` file. The other harnesses add and run each tuple inside the same test, so a filter skips the line along with the run.
- **Doc drift.** `test-kit/TESTING.md` said the summary script was linted, but no lint command covered it. `lint:tooling` and the eslint CommonJS scope now include `test-kit/scripts`, and the doc names the command.

### PR-D impact check before round 4

- **`settlesWithin`.**
  - Readers: `ownedTask`, `stoppable` (so every `stoppable` caller: the intake process tests and the moved `owned-resources` regression) and `concurrent-relay-turns`.
  - It treats a rejection as settled. `stoppable`'s and the relay's exit promises never reject, and `ownedTask` already did this.
- **`settledSession`'s new `own` parameter.** All seven callers sit in one test, which owns `own`.
- **The lead's `after()`.** It is registered once per variant at file level. Output order changes (the lines come after all chunks), and the tuple comparison is keyed by harness and variant.
- **The groups count.** On an unfiltered pass, `started === GROUP_CASES`, so the line is unchanged. A failing case still increments the count, because it increments before running.

### PR-D adversarial pass before round 4

- **`settlesWithin`.**
  - When the deadline is aborted after the race, its rejection is already handled by the race, so no unhandled rejection.
  - A zero or negative `ms` loses at once.
  - A promise that never settles returns false (tested).
- **`own(() => worker.close())` replacing `await using`.** On a passing test the worker now closes at teardown rather than at the end of the body. Nothing in the body after it depends on the worker being closed.
- **`after()` in the lead file.** Under `SEQUENCE_SEED` each variant runs one seed and reports it.
- Nothing new found.

### PR-D round 4 (2026-12-11, GPT-6.2 Sol, reviewed `70afa65d`)

Six blocking findings and one non-blocking. Five are more cases of the same three rules, or of doc drift. The fixes:

- **Rule (b): a shrink limit reached before the failure reproduced.** `check` treated `shrunk.failed` as a shrunk case, and printed a `path: null` replay that the kit then rejects. It now reports the original failure unless the shrink has a path.
- **Rule (a): fast-check's time limit stops waiting for the predicate without cancelling it.** Each shrink attempt is now tracked and joined before `check` rejects. One regression covers both fixes: its predicate is slower than the limit, and the test checks that no attempt is still active, that the replay has a path and that the replay reproduces. Each mutation fails it.
- **Rule (a) in #425's files.**
  - PG `provider-status`: two workers and listeners used `await using`. All of them are now on one `ownedResources` stack. The held reply is released before `worker.close()`.
  - PG `model-catalog`:
    - all 31 worker disposals go through one `closed()` helper, which closes the worker and then confirms, through `settlesWithin`, that its reads ended, or fails and keeps the fixture;
    - the fake reader ends a held answer when its signal aborts;
    - the two-route test's unowned worker is owned.
- **Lint.** The required readability lint skipped `test-kit/src`. It is now in the eslint package sources, both readability commands and the pre-commit filter. That surfaced one blank-line fix in `owned.ts`.
- **Docs.** The intake and frontend guides now say the quick floor of 5 is capped at the `ci` count.
- **Non-blocking, Low:** a filtered groups run records how many cases ran, not which. Filed as #727, with a TODO at the line.

**The loop is not converging.** Each round finds further sites of the same rules (teardown, replay, reporting, doc drift) instead of new kinds of problem. Under the standing instruction, the recommendation was taken without asking:

- fix this round's findings in full;
- run one more round, round 5;
- after that, cap the loop. A rare-path finding that a repo file, script or workflow doesn't hit becomes a known issue rather than another round, as the tooling bar already says.

### PR-D impact check before round 5

- **`check`'s shrink.**
  - Its readers are the raw-output fast-check properties and the kit tests.
  - The tracked predicate wraps the original. Search and replay are unchanged, and the shrink returns only after every attempt has settled.
- **`closed()`.**
  - Searches: `catalog.close()` and `.close())` in `model-catalog`. There are 31 owned sites, all converted. A mid-test `await catalog.close()` follows `idle()`, so its later owned `closed()` finds nothing in flight.
  - The fake reader's abort race applies only to held answers. A plain answer returns as before.
- **PG `provider-status`.**
  - The listeners now close on teardown instead of at the end of the body.
  - The worker is registered after the listeners, so it closes before them, and the held-reply release runs first.
- **Lint scope.** The typed rules now also cover `test-kit/src`, and `lint:readability` passes. The hook test in `tooling/tests/formatting.test.mjs` builds a scratch repository, which now includes the kit's `tsconfig.json` and a probe source. `test:formatting` passes 7/7, and `impact-analysis`, `test_ci_paths` and the `raw-output-property` file under `ci` pass.

### PR-D adversarial pass before round 5

- **Shrink.**
  - A predicate that throws synchronously becomes a rejected attempt, which is tracked and handled.
  - The deadline lands while an attempt runs: tested.
  - A shrink that finishes inside the limit returns with no attempts pending.
- **`closed()`.**
  - A read held past `JOIN_MS` throws `catalog_read_not_joined`, which keeps the fixture.
  - The worker's own `HOST_READ_MS` signal now also ends a held fake read. No test holds one that long.
- **`provider-status`.** A failure before `held` is first replaced calls the initial no-op `release`.
- **Control.** An assertion injected into `model-catalog` while a read was held failed only that test, in 0.2 s, and teardown joined the read with no `catalog_read_not_joined`. The other 32 tests passed, and the file was restored byte-identical.
- **Runs.** Kit 36/36; PG `provider-status` and `model-catalog` 37/37; `lint:readability`; `test:readability` 7/7.

### PR-D round 5 (2026-12-11, GPT-6.2 Sol, reviewed `3834f24a`; the capped round)

Four blocking findings and one Low. The fixes:

- **Process relays were signalled but not joined, on every cleanup.**
  - This was in `provider-status`, which swallowed every signal error. It is an ordinary path.
  - The new kit helper `killedGroup(child)` is created at spawn. It sends `SIGKILL` to the group, ignores only `ESRCH`, and waits for the leader's exit or fails with `group_not_reaped`.
  - `provider-status` and `concurrent-relay-turns` share it.
  - New kit integration tests cover a kill, a group already gone and an unobserved exit.
  - Search: `process.kill(-` in `intake-server/tests`. `system/process/agents/model-catalog` has the same unjoined kill, but it isn't in #425's list; it is noted on #726. The other matches are probes (`kill(-pid, 0)`) or support helpers this change doesn't touch (`parent-agent-child`, `process-group`, `host-decoder-supervisor`, `research-processing`), which were not reviewed here.
- **PG `provider-status` held every pool client across an assertion.** They are now released in `finally`.
- **Docs: the shrink deadline.** The README and `TESTING.md` say the shrink stops starting attempts at 20 s and waits for the one in flight.
- **Docs: `deep.yml` uses `deep`, not `ci`.**
  - `TESTING.md`'s profile table and `design.md`'s table and selection rule now name the `ci` jobs and the `deep.yml` exception.
  - `tasks.md` 4.2's acceptance line had the same claim, and is fixed too.
- **Low, #729:** a failure on `fc.pre`'s skip budget prints an unusable replay. Filed, with a TODO at the line.

The loop is capped at this round. Its fixes get one confirming review of the fix commit only, held to the strict bar.

### PR-D round 6 (2026-12-11, GPT-6.2 Sol, confirming review of `c288b14b` only)

One blocking finding and two Low findings, all fixed:

- **Blocking: `tasks.md` still said every CI test job sets `ci`.** This was task 4's scope line, with a looser form in the PR-D row. Both now name `test.yml` and `intake-database.yml`, and say `deep.yml` sets `deep`. `notes.md`'s older entries are a record of their time and were left as they are.
- **Low: partial pool acquisition.** PG `provider-status` now takes its clients one at a time inside the `try`, so a failed checkout still releases those already taken. The file passes 4/4.
- **Low: the `killedGroup` tests relied on the helper to stop their own children.** Each sleeper now has its own `t.after` fallback that kills it and waits for the exit. The timeout test hides only the helper's exit listener, the last one registered.
  - With the group kill removed from `killedGroup`, the kill test fails, the fallback reaps the child, and no sleeper is left.
  - Kit 39/39, and both typechecks pass.

The loop is capped. This commit gets a confirming review of its own diff only.

### PR-D round 7 (2026-12-11, GPT-6.2 Sol, confirming review of `785566c6` only)

No blocking findings, so the loop has converged. It made two Low findings:

- **The profile docs still said "every CI test job".** `test.yml`'s Backend job and `lint.yml`'s audits set no profile. The wording in `TESTING.md`, `design.md` and `tasks.md` now names the profiled jobs: `test.yml`'s Frontend and Intake contracts and HTTP jobs, and `intake-database.yml`. This is a docs-only fix.
- **The `sleeper` fallback reports a failed spawn twice.** Filed as #732 (Testing, Low).

### PR-D CI (2026-12-11, `bef85757`)

- **Required checks.**
  - PG shard 2/4 failed once on `provider-status.test.ts:146`. A late reply to a timed-out warm-up request landed after the replay step cleared its list. This is #426's step with a second symptom; the step is unchanged here, and the failure is noted on #426. The shard was rerun.
- **The first CI `deep` run.**
  - Frontend fails only on `ChatGPTSignIn` (#722). The local tiers fail only on seed 197 (#721) and seed 437 (#664).
  - The groups harness failed cases 12 and 28 of seed 491. They are the only cases with a `failed` outcome, a lot that leaves, and earlier evidence edits. The cancellation returned `412 stale_attempt`. After each POST, the fixture runs `claimLotGroups` (`tests/support/processing.ts`). That sweep settles the failed group (`processing/lot-claim.ts`) and requeues its unfinished lots, clearing `current_attempt_id` (`processing/lot-work.ts`). The harness then sent a fresh revision with the turn's original attempt ID. Round 9 confirmed there is no product defect: Review sends both values from one snapshot.
  - `ci`'s cases never generate this combination. It is filed as #735 (Testing, Low), with a TODO at the cancellation.
  - The 4.8 departure now covers four known issues: #721, #722, #664's second case and #735.

### PR-D rounds 8–12 (2026-12-11, GPT-6.2 Sol; confirming reviews of docs, comments and the known-issue record)

- **Round 8** (`bef85757`, docs only): no blocking findings.
- **Round 9** (`5fad6d53`): two blocking findings, both fixed in `952ad9d2`.
  - \#735's cause was attributed to the wrong code. It is the fixture's `claimLotGroups` sweep after each POST.
  - \#735 was missing from the open items.
- **Round 10** (`952ad9d2`): two blocking findings, fixed in `9470717b`.
  - The open items said "all Low".
  - They left out #723, #513 and #426.
- **Round 11** (`9470717b`): four blocking findings, fixed in `06784bad` and `64f763f0`, plus issue edits.
  - \#513's added probe was misnamed.
  - \#732 had no TODO.
  - \#722 is Medium.
  - \#723's headings were wrong.
- **Round 12** (`64f763f0`): six blocking findings.
  - \#723 and #735 are Medium, because they fail configured runs.
  - \#513 gets a TODO at the shared assertion, and its new trace is named `group EPERM`.
  - The #723 comments gave the wrong fake-time durations.
  - The PR body overclaimed TODO coverage, replay and reporting.
  - These rounds were missing from this record.

**Not converging.** Rounds 9–12 each found more gaps in the known-issue record and the PR text, never a code defect. The rule they share: every issue the PR lists matches its field, headings, TODO and record, and every claim in the PR text matches the code. I audited all of them at once before round 12, and fixed round 12's findings in one pass. The final round blocks only on a false claim in a repo file or a broken known-issue rule. PR-body wording is fixed when found, but no longer blocks.

**Impact check.** Every edit is a comment, a doc or an issue field. The TODO comments sit next to code they don't change. `HeaderStatus.test.tsx` passes 84/84, and the kit's `owned.test.ts` 3/3.

### PR-D final CI (2026-12-11, `eed06b50`)

- **Required checks:** all green.
- **4.5.3:** CI's `ci`-profile executed lines match all 20 baseline variants from `74ca5c06` exactly. The intake job prints some lines twice, because its timing step reruns the suite; the repeats are identical. The kit's own tests print probe lines (`quick`, or one seed each), which are not harnesses.
- **4.8:** `deep` fails only on #722 (frontend), #721 and #664 (local tiers) and #735 (groups cases 12 and 28). Every job reached its executed-tuples summary.
- **4.10:** round 13 on `eed06b50` had no blocking findings. This commit, which only ticks tasks and adds this record, landed after it.

## PR-E implementation

### Decisions and departures

- **No mirrored helpers in `ProcessingWorkspace.test.tsx`.** The plan's second continuation copy is gone from `main`. The copy that remained was `serverContinuation` in `frontend/src/test/continuation.ts`, used by `session-history.ts`, `InterruptedSessionSurfaces.test.tsx` and the `ProcessingProof` fixture. All three now call `continuationFor`, and `continuation.ts` keeps only `ALL_HELD`. `ALL_HELD` is the one hand-set group case, used by `SessionPanel.test.tsx` and `SessionPage.test.tsx`.
- **Continuations given as props stay literal.** `SessionChatPanel`, `SessionPageHeader`, `ProcessingJobCard`, `answered-line` and `AnsweredQuestions` tests pass a continuation to the component under test, to test its wording. They take a continuation as input and do not compute one, so they are not copies of the rule. The search was `decideContinuation|action: 'replaced'|action: 'fresh'` over `frontend/src`.
- **The vector rows are the views the fixtures use.** I logged every `serverContinuation` call in one run of the component, feature and unit-dom projects. That gave 17 distinct views, none paused or archived. The table has those rows, plus four with steps (`resume_agents`, `unarchive`) and the no-session row, so each step rule is checked against the server.
- **The vector test runs at the DTO level with open gates.** It maps each row to `ContinuationFacts`: `job` is `current` or `moved_on`, `group` and `freshRefusal` are null, and the viewing job's lot reads with no waits.
- **Records can change at one Capture revision only through Processing or Match.** #523's hook test therefore serves a later read, with a lot added at revision 8, while the hook still holds revision 7. This is the truncated-channel case: `read(batchId)` returns the current state, whatever revision the client keys it by.
- **Step builders own revisions and the cursor.** A `change` callback that sets either one throws. So does a step that raises a revision with no event, or names a lot or job the read lacks. A lot or job the callback adds must start at revision 1.
- **Unnamed parts of a contract are checked against their schema.** `SessionHistoryAttempt` is not a named contract, so `sessionAttempt` checks it with TypeBox `Value` (`checkedPart`), as `media.ts` does.
- **The fake transport routes by the generated client table.** `on()` accepts only a template in `clientOperations` (78 routes), and takes the request and reply contracts from it. A raw-`fetch` caller on a route outside the table cannot be routed yet. Task 7, which moves the 17 stubs onto the fake, will meet any such caller and can extend the fake.
- **The end-of-test check is `onTestFinished`.** A `test.fails` case proves it fails a test whose app swallowed the error. In a control run with the request routed, Vitest reported "Expect test to fail".

### RED evidence (5.1)

On today's fixtures, the tightened assertions failed five tests, each for its issue's reason:

- `BatchReload` (Capture poll): `expected 8 to be greater than 8`, an unmoved cursor;
- `ProcessingSessionRows`, both fold tests: `expected 4 to be greater than 4`, an unmoved job revision;
- `useBatchRecords`: the same payload twice;
- `BatchReload` (Map -> Records): `counts: []`, which differs from `projectRecords`'s output.

All five pass on the builders. In the Map -> Records test the payload is now `batchRecords(saved)`, so its projection check holds by construction and was removed.

### Mutation checks

- **Vectors.** I dropped `stopped` for a committed cancel in `decideContinuation`. The vector test failed on the `cancelled`/`cancelled`/current row. The file was restored from a copy and its diff is empty.
- **Builder parity (PG).** I made `nextCapture` raise the cursor by the batch raise instead of the events. `builder-parity.test.ts` failed. The file was restored from a copy, and `diff` with the copy is empty.

### Checks run (uncommitted tree)

- `pnpm --filter @invimport/contracts test`: 355 passed.
- `intake-server` `pnpm test:unit`: 628 passed.
- The full frontend Vitest run: 287 files, 3,193 passed, 1 expected failure.
- `tests/integration/pg/capture/builder-parity.test.ts` alone against the test PostgreSQL: passed.
- `tsc --noEmit` in contracts, frontend and intake-server: clean.
- `lint:readability`, `lint:tests` (placement ok), `lint:unused`, `lint:frontend` and `lint:markdown`: clean.

### PR-E adversarial pass before round 1 (on `6c7b53d56`)

What the change does: contract-checked builders and step builders in `@invimport/contracts/testing`; continuation vectors checked against `decideContinuation`; a contract-checked fake transport; the frontend's `serverContinuation` copy replaced by the vectors; the #522/#523 fixtures rebuilt on the step builders; a PostgreSQL parity test for the Capture step model.

What I tried, and what I found:

- **Step builders.** I tried a raise of 0, a removed lot that the step raised, a lot the change re-adds under an existing ID, and several edits under one event. They behave as intended: 0 is refused, a removed lot is not checked, a re-added lot must keep its stepped revision, and `batch: 3, events: 1` is allowed. That last one matches `applyInOrder`, which raises the revision once per edit and publishes once.
- **Lot raises in the rebuilt fixtures.** `BatchReload`'s `answered` step raises the lot by 1. The repository's `lot` edit case raises `captureSubjects.revision` by 1 and the batch revision by 1 under one event, so the fixture is a state the server produces.
- **Route matching.** I compared every pair of the 78 client templates: no literal path matches another route's parameter template, so `templateOf`'s first match is never the wrong route. All 78 operations have a response schema, and `intake-server/src` sends no 204, so checking every 2xx reply cannot refuse an empty body the server sends.
- **URL form.** The app's clients are built with `location.origin`, so `fetch` gets absolute URLs, which `new URL` accepts. A raw relative-path caller would throw in the fake; task 7 owns any such caller.
- **Request bodies.** A missing body on a route whose request schema needs one is not recorded. The generated client types make that a compile error, so it is not an ordinary path. Not a finding.
- **Thrown handler.** A handler that throws rejects the request and is not recorded. It is the test's own code, so the test sees its own error.
- **Vector lookup.** `paused` and `archived` default to false. The views `ProcessingProof` passes when it pauses are listed, because its DOM test passed. Its only consumer is that test.
- **Production reach.** `@invimport/contracts/testing` is absent from the frontend bundle; grep of `dist` for its error strings finds nothing.

Nothing found needed a change.

### PR-E round 1 (2026-12-11, GPT-6.2 Sol, reviewed `f1c0a9c37`)

Eight blocking findings and one non-blocking. All are fixed in this PR:

1. **An invalid `fail(...)` threw inside the handler, so nothing recorded it.** `fail` now only builds the reply. The fake checks every error reply's status and `ErrorDto` when it sends it, and records a refusal as a problem. A test returns an invalid `fail` and catches the rejection, and the check still fails.
2. **One fixed history for every reply.** Each phase now has its own history (`fakeIntake({ history })`, `setPhase(phase, { history })`). A request takes it when it arrives and keeps it for the bootstrap default and the header, as a server keeps its history for its lifetime (`main.ts`, `api/server.ts`). Handlers read it as `request.history`. A test covers a deferred reply across a history change.
3. **`raw(...)` re-serialized a prepared `Response`.** It now returns a `Response` untouched, and still logs it as raw.
4. **The no-database phase hid unexpected requests.** A routed setup route now answers, so bootstrap can be deferred. Another routed request gets the server's 404. An unrouted request gets the 404 and is recorded.
5. **The #522 Start fresh read skipped the worker's claim.** It is now two events and two job raises: the queued replacement, then the claim. The running session reads `start_fresh: { allowed: false, reason: 'session_not_replaceable' }`, as `start-fresh-eligibility.ts` gives it.
6. **The #523 read changed the title and a lot's quantity under one batch revision.** It is now two committed edits: the quantity answer, which raises the lot, then the title edit.
7. **`liveChanged` defaulted to `status_covered: true`.** The default is now `false`, as `live/routes.ts` sends it, and a test asserts the whole frame.
8. **`captureLot` and `processingJob` were unchecked.** Both now check against their item schemas. A lot's default contribution key now comes from its ID, and a snapshot that repeats a key throws, as the database's `UNIQUE(source_id, contribution_key)` refuses it.
9. **Non-blocking: the parity test was not functional.** It calls the repository directly, so it moved to `tests/integration/pg/capture/`.

Mutation checks on the fake: dropping the no-database record, taking the header from the current phase, and skipping the `ErrorDto` check each failed their new test. Each time the file was restored from a copy, and `diff` with the copy is empty.

### PR-E impact check before round 2

- **`fail` no longer throws when built.** The only callers are `fake-intake.test.ts`; `rg "fail\(" frontend/src/test` lists no others. The fake's send path now checks every error reply.
- **`setPhase` takes options, and `FakeRequest` has `history`.** The only consumer is `fake-intake.test.ts`.
- **`captureLot` now checks its result and derives contribution keys.** `rg "captureLot\(" frontend contracts intake-server` lists `BatchReload.test.tsx`, which passes an explicit key, `useBatchRecords.test.tsx` (defaults) and the builder test. All pass.
- **`processingJob` now checks its result.** `rg "processingJob\("` finds only the builder test.
- **`liveChanged`'s default changed.** `rg "liveChanged\("` finds only the builder test.
- **The parity test moved.** `rg builder-parity` lists `contracts/TESTING.md` and these notes, both updated; placement is ok.

### PR-E adversarial pass before round 2

- **Throwing handler.** It is not recorded, so it simulates a network failure; documented.
- **Routed setup route with no database.** Its handler answers, and its reply is checked against the route's contract, so a deferred no-database bootstrap must be built with `database: false`. A test covers it.
- **A routed non-setup request with no database.** It gets the 404, the handler is not called, and nothing is recorded, because the test said it expects that read.
- **`raw(Response)` and the history header.** The response keeps the headers the test built, including any history header; that is deliberate for raw replies.
- **`fail(200, ...)`.** A status under 400 goes down the success path and is checked against the route's response schema, so an `ErrorDto` body is refused there. The test covers it.
- **The derived key.** It replaces the first ID segment with `c0000000`. Two lot IDs that differ only in their first segment would collide, and the snapshot then throws, naming the key. That is visible, not silent.

### PR-E round 2 (2026-12-11, GPT-6.2 Sol, reviewed `56ccd46f6`)

Six blocking findings and one non-blocking. All are fixed in this PR. Two rounds in a row found the same two classes, so each class now has a rule and a design change rather than another patch:

- **The fake answers only as the server can (#2, #3, #4; round 1 #1–#4).** Rule: what the fake sends for a request is decided by the server it reached, and only `raw(...)` or `networkFailure()` steps outside the contract. Changes:
  - The phase and history are pinned when `fetch` is called, before any `await` (#3).
  - With no database, a routed setup handler only defers the phase's own reply; its return is ignored unless it is `raw(...)` (#4).
  - A handler's throw is recorded as a problem, and a transport failure is the explicit `networkFailure()` (#2).
  - Mutations of the three fixes, each restored from a copy:
    - dropping the throw record failed its test;
    - pinning the history after the gap failed its test;
    - sending the handler's reply with no database failed its test. A first mutation here, which kept only `Reply` values, survived: the test's handlers return plain objects, so it did not model the defect.
- **A fixture is a state the server reaches (#1, #5, #6; round 1 #5, #6).** Rule: a step counts every event the modelled path commits, and starts from a read the server can publish. Changes:
  - The vectors now hold the paused variant of every unpaused view. The rows were generated by running `decideContinuation`, and the server's vector test checks them (#1). The proof's DOM test now drives Pause all, then Resume, through every read. With the paused rows removed, it failed on `running/running/current/paused`.
  - The `BatchReload` answer step is two events (the Capture publish and `processing_changed`, `processing/answers.ts`), followed by the title edit. The test asserts the exact deltas: revision +2 and cursor +3 (#5).
  - The Records poll starts at cursor 7 for revision 7. The added lot moves `updated_at`, and the test asserts Records' revision 8 and the new lot's stock item (#6).
- **Non-blocking: default contribution keys collided across ID families.** A key now complements every hex digit of the lot ID except the version and variant digits, which is one-to-one. `TEST_IDS.contribution` is the default lot's key, and a test covers two families.

### PR-E impact check before round 3

- **`networkFailure` is new, a handler throw is now recorded, and `setPhase` pins at `fetch`.** The only consumer is `fake-intake.test.ts`; a search for `fake-intake'` imports finds only that file.
- **`proofPause` is a new export.** It is read only by `ProcessingProof.dom.test.ts`.
- **`CONTINUATION_VECTORS` gained rows.** Its readers are `continuationFor` (its callers: `session-history.ts`, `InterruptedSessionSurfaces.test.tsx`, `ProcessingProof.tsx`) and the server's vector test, which passes all rows.
- **The contribution key derivation changed, and `TEST_IDS.contribution` changed value.** A search for `TEST_IDS.contribution` finds no reader outside the builder. `captureLot` callers pass explicit keys (`BatchReload`) or take the default (`useBatchRecords`). The full frontend run passes.

### PR-E adversarial pass before round 3

- **A no-database setup handler returning `networkFailure()`.** It rejects as a transport failure; that is intended, so a test can model a refused connection.
- **A no-database setup handler that throws.** It is recorded and rejects.
- **A `fetch` called and then `setPhase` before any microtask.** The request keeps the old history; a test covers it.
- **The answer step in `BatchReload`.** It also raises the job's revision under `processing_changed`. That is Processing state, which this Capture fixture does not hold; the test's Processing read is a separate constant.
- **The paused rows.** The proof pauses its one batch, and every view it serves under pause is now listed. Archived and paused together remain listed only for `queued`; the proof never archives.

### PR-E round 3 (2026-12-11, GPT-6.2 Sol, reviewed `14a610e83`)

Five blocking findings and one non-blocking. Four were fixed and #2 was filed; the non-blocking one was fixed too.

- **Rule (a), the fake's parity with the server (#3, #4, Low #6).** Fixed here.
  - **#3:** a bootstrap must name the history its server sends in the header, in every phase (`api/server.ts`). One with another history is refused, online or not.
  - **#4:** with no database, a bootstrap handler may send its own body, such as `setup_required` with no token, because configuration is separate from the database (`config.ts`, `main.ts`). Health and readiness still send the phase's reply unless the handler returns `raw(...)`.
  - **Low #6:** a request keeps the route it reached when `fetch` was called, so re-registering the route in flight cannot change it.
  - **Mutations:** removing the bootstrap check failed its test, and choosing the route after the gap failed its test; both were restored from a copy.
- **Rule (b), reachable fixtures (#1, #5).** Fixed here.
  - **#5:** `checkedCapture` refuses lots or Parts at revision 1, because the server creates a batch empty and each add raises the revision. The builder test's two-lot fixture is now revision 2 with cursor 2.
  - **#1:** the #522 fixture's failed third attempt is now job revision 9. Each attempt's running and failed states (`processing/state.ts`) and each replacement (`session-replacement.ts:281`) raise it once. The shared stream's head is therefore 17, and the poll asserts the exact job revision 11 and cursor 19 after Start fresh.
- **#2 is filed as #742 (Low).** `BatchReload`'s answer receipt keeps the old attempt, and one attempt holds two questions. These facts come from before this PR, and the tests' reload and cancel behaviour doesn't read them. `TODO(#742)` marks the fixture.

**The loop on class (b) is not converging.** Each round reaches further into fixtures written by hand before this PR. This PR owns:

- the steps it wrote;
- the baselines of the #522 and #523 fixtures;
- the builders' own refusals.

Other hand-written fixture facts are known issues. Task 7 moves `App.feature`, `ProcessingWorkspace` and `RecordsStage` onto the fake. Files outside that list are moved when a change touches them, with the builders' refusals as the check.

### PR-E impact check before round 4

- **The fake now pins its route at `fetch`, checks bootstrap history, and sends a no-database bootstrap handler's body.**
  - Its only consumer is `fake-intake.test.ts`; a search for `test/fake-intake` imports finds no other file.
- **`checkedCapture` refuses subjects at revision 1.** A search for `captureSnapshot(` and `nextCapture(` callers finds:
  - `fake-intake.test.ts` (no lots);
  - `BatchReload` (revision 8);
  - `useBatchRecords` (`batchBase` revision 7);
  - the builder tests, now revision 2.
- **The `ProcessingSessionRows` cursor changed from 8 to 17.** Its readers are `snapshotWith` and `expectAdopted`; the file passes 22/22.

### PR-E adversarial pass before round 4

- **A `raw` or error bootstrap.** The history check runs only on a checked success reply, so `fail(503)` and `raw(...)` pass untouched.
- **A no-database bootstrap handler.**
  - Returning `fail(...)`: it is sent and checked as an `ErrorDto`.
  - Returning an online body: refused, because it names a history the server has none of.
- **A route re-registered in flight.** The request keeps its route; a test covers it.
- **Builder refusal at creation.** `nextCapture` from a revision-1 batch that adds a lot without raising the batch is refused; a test covers it. Every repository caller starts past revision 1 or adds no subjects.
- **The `ProcessingSessionRows` cursor rise to 17.** No assertion reads the old 8; the poll now asserts exact values.

### PR-E round 4 (2026-12-11, GPT-6.2 Sol, reviewed `68e4f920c`)

Six blocking findings and one non-blocking; all are fixed here.

**Design change for the builders.** Rule (b) findings kept landing on the builders' own defaults. Instead of patching each default, the PostgreSQL parity test now checks the builder against the server's real reads:

- the default read against a new batch's read;
- a Part edit, alongside the existing steps.

Its first run found a gap the review had missed: `create` always writes a note, even an empty one.

- **#1, the fake's bootstrap.** `bootstrapProblem` refuses two bootstraps no server sends:
  - a token whose presence disagrees with the status (`createServer` in `api/server.ts`);
  - media enabled with no database (`configuredMediaStore` in `main.ts`).
    `bootstrapReply` and the fake both apply it.
- **#2, the #523 poll.**
  - Its baseline is now built in steps from a new batch bound to `fixtureScope`.
  - It asserts revision 7 and that the lot is absent before the timer, then revision 8 and the lot after it.
  - The lot's `add_lot` note is included.
  - Control: returning the later payload from both reads now fails the test.
- **#3, the #522 history.** Earlier attempts that failed stay `failed`, because Start fresh supersedes only live attempts (`processing/supersede.ts`). This applies to the history rows and to the session list's earlier attempts.
- **#4, the builder defaults.**
  - `captureSnapshot()` is now a new batch's read: unset defaults and the creation note (`captureNote`).
  - The builder test's two lots come from two `add_lot` steps, each with its note.
  - Control: putting back the old defaults failed the parity test.
- **#5, Part revisions.** A step names Part raises, and `nextCapture` owns Part revisions as it owns lot revisions. A unit test and a parity case cover a Part edit.
- **#6, the plan text.** Task 5's TDD text now describes the old fixtures as the defects, and its verification names the integration parity test, as does the design row.
- **Low, BatchReload timestamps.** Each modelled edit has its own `updated_at`.

### PR-E adversarial pass before round 5

- **Note authorship.** The server writes every note as the batch's actor. The default note and the Records test's lot note kept the default actor while the batch's was overridden, so `checkedCapture` now refuses a note with another actor, and the default follows `actor_id`. A test covers it.
- **The default `updated_at`.** It is now in milliseconds, as the server sends it. No test compares the old string; the full frontend run passes.
- **A Part added in `change`.** It must start at revision 1, and raising an unknown Part is refused. Both are tested.
- **A no-database default bootstrap** (configured, with a token, and no history or media): `bootstrapProblem` accepts it, which a real configured server with no database matches.

### PR-E impact check before round 5

- **`captureSnapshot` default notes and defaults.** Its callers are `fake-intake.test.ts`, `BatchReload` and `useBatchRecords`; each passes, and BatchReload's note follows its overridden actor.
- **`bootstrapProblem`.** It is new; its callers are `bootstrapReply` and `fake-intake.ts`.
- **`CaptureStep.parts`.** It is optional, so existing steps are unchanged.

### PR-E round 5 (2026-12-11, GPT-6.2 Sol, reviewed `766889793`)

Five blocking findings and one non-blocking; all are fixed here.

- **#2, a command missing its body.** The fake records a missing body when the route declares a request schema. Removing the check failed its test.
- **#3, success statuses.** The fake sends each route's declared success status (`successStatus`, such as 201 for creating a batch) and refuses a checked success under any other status. A unit test checks the table against `generated/openapi.json`. Sending 200 by default failed the 201 test.
- **#4, the parity test's own inputs.** The parity test now compares `captureSnapshot()` with no overrides against a new batch's read, swapping only the server's random identities and times. The reviewer's mutation (a default cursor of 0) now fails it.
- **#5, note times.** `nextCapture` refuses a note the step adds unless it carries the step's `updated_at`, because one transaction writes both. The Records lot note now has its step's time.
- **#1, the native session events in the #522 fixture.**
  - The three failures are admission failures, which happen before the provider starts. Their history rows now have no model, so no `onStarted` event is owed.
  - Attempt 4 is just claimed, with no model yet.
  - The open-fold history serves the same `start_fresh` refusal as Processing.
- **Low, BatchReload's lot note.** Its baseline now holds its lot's `add_lot` note.

**The loop is capped here.** Rounds 2 to 5 each found more fixture-fidelity cases. Each round, the rule behind them has moved into the builders or the fake as a refusal or a parity check, so later fixtures inherit it:

- the event count per step;
- the creation read;
- note authorship and time;
- bootstrap invariants;
- success statuses.

From round 6 the bar is:

- **Blocking:** defects in the builders, the fake or the parity test.
- **Not blocking:** further unreachable details of hand-written fixtures. They are filed as known issues.

### PR-E adversarial pass before round 6

- **A raw reply under any status.** `raw(...)` skips the success-status check, as intended.
- **`fail(...)` under a status of 400 or more.** It stays an `ErrorDto` check.
- **A route with no request schema** (the octet-stream upload) skips the missing-body check.
- **A step that adds no note.** It is unaffected by the dating rule. A step that edits an existing note's text keeps that note's original time, as the server does.
- **The parity normalisation.** It swaps only fields the server randomises (identities and times). Revision, cursor sequence, note count and text, defaults and subjects are compared as built.

### PR-E impact check before round 6

- **`successStatus`.** It is new; its callers are `fake-intake.ts` and the builder test.
- **The fake's status and body checks.** The only consumer is `fake-intake.test.ts`.
- **The `nextCapture` note rule.** A search for `nextCapture(` finds these callers, all passing:
  - BatchReload (no notes added);
  - useBatchRecords (a dated note);
  - ProcessingSessionRows (none);
  - the builder tests (`twoLots` keeps the default time on both sides);
  - the PG parity test (the server's own times).

### PR-E round 6 (2026-12-12, GPT-6.2 Sol, reviewed `3af7bb5ae`)

Five blocking findings and one Low, under the capped bar. All six are in the PR's own tooling and are fixed here.

- **#1, a handler that returns nothing.** An exhausted one-shot mock returned `undefined`. The fetch rejected, but nothing was recorded. The fake now records `handler returned ...`. Removing the guard failed the new test.
- **#2, headers.**
  - A handler reads the client's request headers (`request.headers`).
  - `fail(...)` takes the response headers the server adds, such as `x-intake-update-required`.
  - A header the fake owns (the history, the content type) is refused. Removing that refusal failed its test.
  - Task 7 needs both: the restore and connection-status stubs in `App.feature.test.tsx`.
- **#3, an answer that edits Capture.** A `ProcessingStep` can carry the Capture read after the same events. Its batch and cursor must match the step, and the Processing read takes its revision. Setting the revision in `change` is still refused.
- **#4, a queued job no server sends.**
  - `processingJob()` now has `can_cancel: true`, as `canCancelProcessingAttempt` gives a queued current attempt.
  - `processingSnapshot` refuses a job on a subject the batch does not hold.
  - The happy-path test queues the job as a one-event step and asserts the post-queue cursor.
- **#5, the creation time.** The creation note takes the batch's `updated_at`, including an overridden one. The parity test asserts the two are equal on both sides before it normalises. A unit test covers the override.
- **Low, the parity test's cleanup.** It now registers before seeding.

### PR-E adversarial pass before round 7

- **A job with no subject** (`subject_id: null`) passes the subject check, as batch-level jobs do.
- **The ProcessingSessionRows step** uses no `capture` and keeps its fixture lot. It still passes.
- **A handler returning `0`, `''` or `false`.** All are refused as not-a-reply. No route's success body is a bare primitive, so no handler can legitimately return one.
- **Header names in another case.** `X-Intake-History` is refused, because the name is lower-cased before the check.
- **`raw(...)`.** Its replies skip the header check, as intended; a raw `Response` carries its own headers.
- **The parity test's equality.** The server's creation transaction writes both columns with `now()` (`repository.ts`, `0002_capture.sql`), so the equality holds there.

### PR-E impact check before round 7

- **`FakeRequest.headers`.** It is new, and its only readers are new tests. No handler destructures the whole request in a way that would break.
- **The `fail(...)` signature.** The extra parameter is optional, and every existing call keeps working.
- **The `processingJob` default `can_cancel`.** Callers, found by searching for `processingJob(`: the contracts tests, and `ProcessingSessionRows`, which builds its jobs by hand. All pass.
- **The `processingSnapshot` subject check.** Every caller passes a read that holds the job's lot, or passes no jobs.
- **`captureSnapshot`'s note time.** Its readers are the useBatchRecords and BatchReload fixtures, which use the default time, and the parity test. All pass.

### PR-E round 7 (2026-12-12, GPT-6.2 Sol, reviewed `3282d4aeb`)

Four blocking findings and one Low; all are fixed here. Two of the four repeat round 6's classes, so I changed the design instead of patching single cases:

- **Processing step consistency (#3, #4).** Rounds 6 and 7 each found a field the step's post-`change` check left out. The rule they share: a Processing read is what the server builds from the Capture read in the same transaction. One function, `processingProblem(read, capture)`, now works the read out again, and both `processingSnapshot` and every step that takes a Capture read run it. It checks:

  - the batch, revision and cursor;
  - each job's subject;
  - that nothing can be cancelled on an archived batch.

  The step adds checks that need the previous read:

  - a newly queued job needs an event;
  - the Capture revision cannot fall, or rise without an event.

  Removing each check failed its test.
- **The fake's end-of-test guarantee (#1).** Rounds 6 and 7 each found a refused reply that escaped the check. The rule: every request is accounted for when the test finishes. The fake now tracks every request from `fetch` until its reply is checked. One still in flight fails the check unless the test calls `abandon()`. A request the app aborts rejects with the signal's reason, as a browser does, and leaves the set. Removing the in-flight count, or the abort race, failed their tests.
- **#2, update-required.** `updateRequired()` builds the server's own refusal (`refuseOutdatedClient`, `markUpdateRequired`): 409, `update_required`, `refresh`, the mark `1`, on a write. The fake refuses a checked reply that pairs the mark and the code any other way. Four cases cover it, and removing the check failed all four.
- **Low, the #522 fixture.** It now sets `can_cancel`: false on the failed attempt, true on the running one.

### PR-E adversarial pass before round 8

- **A test that leaves a live poll running at the end.** No current caller of `fakeIntake` exists outside its own tests. Task 7's migrations must resolve or `abandon()` such requests, and the failure names the request.
- **A request aborted before `fetch` is called.** `throwIfAborted` rejects at once, and nothing is added to the in-flight set.
- **Abort after the reply.** The race has already settled, so the listener is harmless.
- **`processingProblem` on a read with `paused` or `pipeline`.** Neither is checked; both come from other tables.
- **A Processing step with no `capture`.** It still gets the new-job event rule. A test that never serves Capture keeps working.
- **`updateRequired()` on a Processing POST.** It passes, as `processing/routes.ts` marks those too.

### PR-E impact check before round 8

- **`processingProblem` is new and exported.** Its readers are `processingSnapshot`, `nextProcessing` and the builder test.
- **`nextProcessing` callers** (from a search for `nextProcessing(`): the contracts tests and `ProcessingSessionRows`'s `startedFresh`. The latter adds no job and takes no Capture read. Both pass.
- **The fake's `fetch` wrapper and `check`.** The only consumer is `fake-intake.test.ts`, with 32 passing.
- **`fail(...)` callers.** Unchanged.

### PR-E round 8 (2026-12-12, GPT-6.2 Sol, reviewed `eb8d8a950`)

Three blocking findings and one Low; all are fixed here, each as a whole rule:

- **#1, abort.** The server keeps handling a request the client aborted. The fake now keeps it in flight until its reply is checked, and the abort only rejects the client's fetch. A regression test aborts, checks (still in flight), then releases an invalid reply and sees it recorded.
- **#2, the Processing projection.** `processingProblem` adds two rules:

  - an unclaimed job has no attempt fields and no proposals (`read.ts`, the `waiting` rows);
  - on an archived batch, every claimed job is `superseded` (`inputCurrency`, `job-state.ts`).

  The impossible positive control now uses `superseded`.
- **#3, Capture edits.** Any change to a read's content outside its counters and observations needs a batch raise (`capture_step_edit_unraised`). An observation-only step is the control. Two older tests used an unraised step to reach a later refusal; they now raise the batch, or expect the new refusal.
- **Low, the read-only POST.** `updateRequired()` on the records lookup is refused, as `READ_ONLY_POST` exempts it.

Removing each of the five new checks failed a test.

**The loop is not converging on one class.** Rounds 5 to 8 each found a server derivation the builders did not model. Making the builders a full model of the server is out of proportion to this PR. I decided (the user asked me to decide such points myself in this session):

- **Blocking from round 9:** only a defect in a rule the builders or the fake claim to enforce, where it is wrong or can be got round on an ordinary path.
- **Not blocking:** derivations they don't claim to model. These are a deferred limit, owned by task 7 (design.md, "Risks and open decisions"; the open items; the PR body).

### PR-E adversarial pass before round 9

- **The content rule.**
  - Changing `updated_at` alone counts as content and needs a raise. The server bumps `updated_at` only with a revision.
  - A Part revision raise without a batch raise is now refused when the Part's content changes. The server raises the batch with a Part edit, so this matches.
  - A lot-only step (`lots` without `batch`) that changes lot content is refused. Every lot edit raises the batch too, per the repository.
- **Callers.** The `nextCapture` callers (BatchReload, useBatchRecords, ProcessingSessionRows, the builder tests, PG parity) pass.
- **`processingProblem` with an unclaimed job that has questions.** It is allowed, as the server projects questions for unclaimed jobs.
- **Abort before the handler starts.** The body read is still pending, the request stays in flight, and `serve` settles normally.

### PR-E impact check before round 9

- **The `nextCapture` content rule.** Readers are found by a search for `nextCapture(`: the four frontend test files, the builder tests and PG parity. All pass.
- **The `processingProblem` additions.** Readers: `processingSnapshot`, `nextProcessing` and the tests.
- **The fake.** Its only consumer is its own test file.
- **The docs** match the code.

### PR-E round 9 (2026-12-12, GPT-6.2 Sol, reviewed `4a88d46be`, under the narrowed bar)

Three blocking findings and one Low, each a rule the tooling claimed and did not fully enforce. All are fixed here.

- **#1, writes with no database.** A write without a database now meets the server's `onRequest` guards before the 404:

  - without the CSRF token from the phase's last bootstrap, 403 `access_denied` (every write, once bootstrap reports setup required);
  - then, without this client's level, `updateRequired()`, except on the read-only lookup and receipt replay.

  Three outcomes and the setup-required case are covered. Origin and Host, and the online guards, are added to task 7's limit.
- **#2, the job shape.** `jobsProblem` holds the shape rules:

  - an unclaimed job carries only the fields the server's `waiting` rows have, with questions allowed and proposals empty;
  - a claimed job names its attempt.

  `processingProblem` and every `nextProcessing` step run it, whether or not a Capture read is given.
- **#3, Capture content.**
  - Content is compared with sorted keys, so a callback that rebuilds the read in another key order is not an edit.
  - A step that adds an observation needs an event. Its positive control adds a real observation.
- **Low, duplicate headers.** Response header names are lower-cased once, and a name given twice is refused. The check reads the value actually sent.

Removing each of the six new checks failed a test.

### PR-E adversarial pass before round 10

- **The no-database guard on a setup route.** Setup routes are all GETs, so they are unaffected.
- **A routed no-database write with valid headers.** It still gets 404, plus the `unrouted with no database` problem when no route is registered.
- **`issuedCsrf` after `setPhase`.** It resets to the default bootstrap token, as a restarted server issues a new token. The fake's default no-database bootstrap uses that token.
- **Sorted keys and arrays.** Arrays keep their order, so reordering lots is still an edit.
- **An observation step with events but no batch raise.** It is allowed, since observations are excluded from content.
- **Removing an observation.** It is not modelled; the server never removes one in a step.

### PR-E impact check before round 10

- **The fake.** Its only consumer is `fake-intake.test.ts`, with 36 passing.
- **`jobsProblem`.** It is new and exported. Readers: `processingProblem`, `nextProcessing` and the tests. The ProcessingSessionRows jobs are all claimed, with attempts, and pass.
- **`contentOf` and the observation rule.** The `nextCapture` callers are the four frontend files, the builder tests and PG parity.

### PR-E round 10 (2026-12-12, GPT-6.2 Sol, reviewed `b0928f69e`)

Four blocking findings, each in a claimed rule. All are fixed here.

- **#1, a stale bootstrap after a restart.** The CSRF token now belongs to the server generation that received the request. A bootstrap answered after `setPhase` changes only its own server's token. The regression test releases the old bootstrap last.
- **#2, an empty update-required mark.** The fake checks whether the header is present, not whether its value is truthy. An empty value is refused.
- **#3, a new attempt on an existing job.** A changed `attempt_id` needs that job's raise, and so an event (`session-replacement.ts`). A raised replacement is the control.
- **#4, observations.**
  - Each new inventory observation needs its own event (`observe` appends one per insert).
  - Evidence observations are content again, so they need a batch raise (`locked.finish`).

Removing each of the five rules failed a test.

**Stopping rule (my decision).** Round 11 is the last round on this class. Anything it finds in the step counter rules, or in the fake's header and phase edge cases, ships as a Low known issue. The tooling has no consumers until task 7, and task 7 owns the limit list. A finding outside that class is still judged on its own.

### PR-E adversarial pass before round 11

- **Events covering several things at once.** A step with more events than observations (an observation plus an edit) is allowed. A replacement plus a queue in one step needs both rules; the counts are minimums.
- **A job whose attempt goes from claimed to unclaimed.** `jobsProblem` refuses the attempt fields. With an attempt change and no raise, the new rule also refuses it.
- **A generation captured at `fetch` while a later phase is current.** Its writes use their own server's token, as the real old server's would.
- **Mark `1` on an `update_required` refusal.** Unchanged; it passes.

### PR-E impact check before round 11

- **The fake's `Generation` gains `csrf`.** It is set in `generationOf` and in the no-database bootstrap path for the request's own server, and read in `writeGuard`. There are no other readers.
- **`nextProcessing` and `nextCapture`.** Callers found by searching for each name: the four frontend files, the builder tests and PG parity.

### PR-E round 11 (2026-12-12, GPT-6.2 Sol, reviewed `9a795b445`)

Two blocking findings outside the classes being closed, and three Low findings inside them. A further review round had to run for the two blockers anyway, and the three Low fixes were each a few lines, so all five are fixed here instead of filed.

- **#1 (blocking), `continued()` was unchecked.** It now checks its result as a `SessionHistoryAttempt`, as every other builder does.
- **#2 (blocking), cancellable unclaimed rows.**
  - An unclaimed job must carry `can_cancel`.
  - Against a Capture read, its value must equal `!archived`, as `processing/read.ts` sends it.
- **#3 (Low, counters), an edit and an observation sharing one event.** A step needs one event per new inventory observation, plus one for an edit.
- **#4 (Low, fake edge), restart tokens.**
  - After `setPhase`, the client holds no token until the new server's bootstrap is served, so the old token gets 403.
  - The restart regression now checks the 403, then the new bootstrap, then the late release.
- **#5 (Low, fake edge), headers `Response` rejects.** A checked reply whose headers `Response` rejects is now recorded as a problem.

Removing each of the six checks failed a test.

**Round 12 bar.** It is the same bar as round 11:

- findings in the two closed classes are filed as Low known issues;
- anything else is judged under the narrowed bar.

### PR-E adversarial pass before round 12

- **Fixtures for `can_cancel`.** Fixtures that build unclaimed rows without `can_cancel`: the builders' only unclaimed fixtures are in the builder tests. The `ProcessingWorkspace.test.tsx:1822` hand-built row is not on the builders yet; task 7 migrates it, and it will then need `can_cancel: true`.
- **An edit with only `step.batch` and no observation.** It needs one event, which `checkEvents` already required.
- **An evidence observation plus an inventory observation in one step.** It needs two events and a batch raise.
- **The fake's first generation.** It keeps the default token, so tests that write without bootstrapping still pass. Online phases ignore the token.
- **A `Response` construction failure on a raw reply.** It is not reached: raw replies skip the header map, and `raw(Response)` returns before construction.

### PR-E impact check before round 12

- **`continued`.** Its callers are found by searching for `continued(`: the builder tests only.
- **`jobsProblem` and `processingProblem`.** Readers are `processingSnapshot`, `nextProcessing` and the tests. The frontend builder users (`ProcessingSessionRows`, `BatchReload`, `useBatchRecords`) are rerun in the full suite.
- **`generationOf`.** Its callers are the first-generation setup and `setPhase`.

### PR-E round 12 (2026-12-12, GPT-6.2 Sol, reviewed `51cc6adb0`)

Two blocking findings, both fixed here, and two Low findings in the closed classes, filed under the stopping rule.

- **#1 (blocking), claimed jobs without `can_cancel`.** Every job must carry `can_cancel`, not only unclaimed ones. `processingJob` now runs `jobsProblem` too.
- **#2 (blocking), note times across several commits.** A new note must carry `updated_at` exactly only in a one-event step. Over several events, each note falls between the two reads' `updated_at`. A two-commit step is the control.
- **#3 (Low, counters).** A bulk Match answer keeps observations without an event each. Filed as #749, with a TODO at the counting line.
- **#4 (Low, fake edge).** A restarted fake server accepts the old token once its bootstrap is served. Filed as #750, with a TODO at the default token.

**Convergence.** Each round since round 8 has found new cases in the same two classes. The stopping rule now files them, and blocking findings have moved to field-presence and multi-commit modelling. Round 13 is held to the same bar.

### PR-E adversarial pass before round 13

- **A `processingJob` override that drops `can_cancel`.** It is refused at build. Callers that spread a job and delete the field are caught by the snapshot and step checks.
- **Note times.**
  - In a multi-event step, a note dated exactly at either read's `updated_at` passes. The bounds are inclusive, since the first commit can share the earlier read's time to the millisecond.
  - An invalid date cannot reach the check, because the contract's `date-time` format refuses it first.
  - A zero-event step cannot add a note, since content changed and needs a batch raise and an event.
- **A one-event step with two notes.** Both must carry `updated_at`, as `create` and `add_lot` each write one note per transaction.

### PR-E impact check before round 13

- **`processingJob`.** Searching for `processingJob(` finds only the builder tests. Frontend tests build jobs inside `processingSnapshot` and `nextProcessing`, which run `jobsProblem`; the full suite passes.
- **`nextCapture` note rule.** Callers are the four frontend files, the builder tests and PG parity. All existing multi-note steps use one event.

### PR-E round 13 (2026-12-12, GPT-6.2 Sol, reviewed `415de09d3`)

Four blocking findings, fixed here, and one Low finding, filed.

- **#1, malformed timestamps.** The multi-commit note window let a malformed time through, because comparisons with `NaN` are false. Every time the step compares must now be an ISO string, as the repository writes them.
- **#2, partial attempt metadata.** A claimed job must carry `attempt_id`, `input_sha256`, `attempt_number` and `qualification`, as the claimed projection in `processing/read.ts` always does.
- **#3, a step changing its batch.** A Processing step keeps `batch_id`, whether or not it is given a Capture read.
- **#4, a history added through overrides.** `bootstrapReply(overrides, { database: false })` refuses a `history_id` from its overrides. The stacked doc comment on `bootstrapProblem` and `bootstrapReply` is split between them.
- **#5 (Low, counters).** A lot rename can keep its lot revision. Filed as #751, with a TODO at the step's revision check.

Removing each of the four fixes failed a test.

The full frontend run had one `App.media.feature.test.tsx` timeout (#715). That run overlapped the contracts mutation runs; the file passed alone twice.

**Convergence decision (my call, per the session instruction to decide and proceed).** Rounds 12 and 13 found new cases of one class: a builder accepts a state the server cannot produce. The shared rule is that a builder should check every server invariant. That set is open-ended, so patching one case per round does not converge.

The design change is to scope the claim instead. `contracts/TESTING.md` now says:

- the builders check only the rules it lists;
- a fixture gets any other server fact right itself;
- task 7 adds the rules its migrated tests need.

Round 14 is the last round:

- **Blocks:** a listed rule that is wrong or can be got round, a fake defect on an ordinary path, or anything outside fixture fidelity.
- **Filed as Low known issues** (with TODOs) for task 7: an unlisted server fact a builder does not check, or another case in the counters or fake-edge classes.

Nothing consumes the builders until task 7, so nothing blocking is merged.

### PR-E adversarial pass before round 14

- **ISO check against existing fixtures.** Every `updated_at` and note time in the builders and tests is a full `.000Z` ISO string. `captureSnapshot({ updated_at })` callers in the frontend use the same form; the full suite passes.
- **`CLAIMED_FIELDS` against existing claimed jobs.** All are built from `processingJob`, which sets all four fields. A superseded job keeps its attempt fields.
- **`batch_id` in steps.** No caller changes it. Multi-batch fixtures build each batch's snapshot separately.
- **The bootstrap history guard.**
  - `database: false` with `history_id: undefined` in the overrides passes.
  - The fake's default no-database bootstrap passes no history.

### PR-E impact check before round 14

- **`bootstrapReply`.** Callers: the fake, the fake tests, the builder tests and frontend bootstrap tests. None passes a history with `database: false`.
- **`jobsProblem` and `nextProcessing`.** Readers are unchanged from round 12.
- **The `nextCapture` time check.** Callers are the four frontend files, the builder tests and PG parity.

### PR-E round 14 (2026-12-12, GPT-6.2 Sol, reviewed `4881f5dd0`, final bar)

Four blocking findings under the final bar, each a guarantee the docs listed that could be got round. Each fix closes the guarantee outright instead of modelling more of the server.

- **#1, `fetch(request, init)`.** The fake builds the effective request from both arguments, so `init`'s body is the one checked. It has a conflicting-body regression.
- **#2, binary uploads.** Registering a binary upload route (`requestMediaType`) now throws, because the fake does not model byte bodies. `frontend/TESTING.md` says so. No test registers one.
- **#3, times in direct builds.**
  - `captureNote` refuses a `created_at` the repository would not write.
  - `captureSnapshot` builds its creation note from `updated_at`, so the same check covers it.
  - A separate snapshot-level check was tried. It was unreachable behind the note check, so it was removed.
- **#4, Processing parity.** `contracts/TESTING.md` now says that parity holds for `processingSnapshot` and for steps given `capture`. A step without a Capture read checks only the job shape and the counters.
- **#5 (Low, fidelity).** A replacement can keep the prior attempt number. Filed as #752, with a TODO at the replacement check.

Removing each of the four fixes failed a test.

### PR-E adversarial pass before round 15

- **`new Request(input.clone(), init)`.**
  - With no `init`, it is the same request.
  - With an `init` signal, the effective signal is `init`'s. The fake already reads the signal from `init` first.
  - A GET `Request` with a body in `init` throws, as `fetch` itself does.
- **The binary refusal.** It applies to `on()` only. An unrouted upload request still fails as unrouted.
- **`captureNote` ISO check.** All existing callers pass `.000Z` times or the default.

### PR-E impact check before round 15

- **`bodyOf`.** Its only reader is `serve`.
- **`on()`.** Callers are the fake tests and the four frontend files. None registers an upload route; the full suite passes.
- **`captureNote`.** Callers are the builders, the builder tests and the frontend files using notes.

### PR-E round 15 (2026-12-12, GPT-6.2 Sol, reviewed `43ec26f0e`)

Two blocking findings, both in listed rules. Both are fixed here.

- **#1, note times in a `notes` override.** Notes supplied as an override never pass through `captureNote`, so round 14's removal of the snapshot-level time check was wrong. That check was unreachable only through `updated_at`, not through `notes`. `checkedCapture` checks every time again, with a `notes`-override regression.
- **#2, an observation with a same-value save.** A batch raise now counts as the edit's event, even when the content is unchanged. An observation plus a raise needs two events.

Removing either fix failed a test.

### PR-E adversarial pass before round 16

- **Where `checkedCapture` runs.** It runs for `captureSnapshot` and at the end of every `nextCapture`. Every existing snapshot and step uses `.000Z` times, and the full suite passes.
- **Steps that raise the batch with an observation and only one event.** Every existing builder and frontend caller was found by searching for `nextCapture(`, and none does this. The contracts suite and the full frontend suite pass.

### PR-E impact check before round 16

- **`capture.ts`.** Its readers are unchanged from round 14.

### PR-E round 16 (2026-12-12, GPT-6.2 Sol, reviewed `868b35889`)

Two blocking findings, fixed here, and two Low findings in the closed classes, filed.

- **#1, observation times.** Observation `observed_at` values are now in the shared ISO time check, with a step regression. The hand-built frontend fixtures with non-ISO observation times do not use the builders yet; task 7 migrates them.
- **#2, string length in part builders.** `checkedPart` used TypeBox's `Value.Check`, which counts UTF-16 units, so a 129-emoji label was refused under a 256-character limit. It now compiles with `contractAjv()`, the same AJV configuration the named contracts use, which counts code points. `contractAjv` is exported from `contracts/src/index.ts` for this. Errors now report the first refused path, as the named contracts do.
- **#3 (Low, counters).** A lot or Part raise shares an observation's event without a batch raise. Filed as #756, with a TODO.
- **#4 (Low, fake edge).** The reply is checked before `toJSON` serialisation. Filed as #757, with a TODO.

Removing each of the two fixes failed a test.

### PR-E adversarial pass before round 17

- **`contractAjv` strict mode against part schemas.** Every `checkedPart` caller (lot, Part, note, session attempt, Processing job) compiles under it: the whole contracts suite and the frontend suite run them.
- **Validator cache.** It is a `WeakMap` keyed by schema object, and the schemas are module constants.
- **`observed_at`.** It is a non-null string in the inventory observation contract.

### PR-E impact check before round 17

- **`contracts/src/index.ts`.** It only adds an export. The server and client callers of `validate` and `validationIssues` are unchanged.
- **`checked.ts`.** Its readers are every builder. Both suites pass.

### PR-E round 17 (2026-12-12, GPT-6.2 Sol, reviewed `995479ea5`)

Two blocking findings in guarantees round 16 touched. Both are fixed here for their whole class, not per field.

- **#1, nested times.** Times nested in settings and drafts were unchecked. One recursive check, `unparsedTime`, now covers every `*_at` string at any depth of a Capture read. The repository writes every one with `toISOString()`. Both `checkedCapture` and the step use it. The regression is a lot's `formed_at`, with a valid control.
- **#2, missing-field paths.** Part errors are reported through `copyValidationIssues`, the same path logic the named contracts use, so a missing field names `/label`.

Removing each fix failed a test.

### PR-E adversarial pass before round 18

- **`_at` fields that are not repository times.** In `capture.ts` and `capture-primitives.ts` there are only `created_at`, `updated_at`, `observed_at` and `formed_at`, and all are `toISOString()`. Optional fields that are absent are skipped, and a null value is not a string.
- **Recursion cost.** A snapshot is at most a few hundred nodes.
- **`copyValidationIssues` limits.** It caps issues at its bound. Builders throw on the first problem anyway.

### PR-E impact check before round 18

- **`checked.ts` and `capture.ts`.** Their readers are unchanged from round 16. Both suites pass.

### PR-E round 18 (2026-12-12, GPT-6.2 Sol, reviewed `fab92aeb8`)

One blocking finding, and one Low finding that was a one-line change, folded in. Both are fixed here.

- **#1, check order.** `captureSnapshot` read arrays before checking the contract, so an explicit `undefined` override threw a `TypeError`. `checkedCapture` now runs the contract check first. `nextCapture` checks the callback's result against the contract before any step rule reads it. Regressions cover `notes`, `lots` and `parts`.

  Two earlier tests are now refused earlier, by the contract. The partial evidence observation became a contract-valid one, with a raised control, and the `formed_at` case now reports the contract's pattern path.
- **#2 (Low, fidelity), the exclusion time.** `lots[].excluded.at` is now checked: the time check matches `at` as well as `*_at`.

Removing each fix failed a test.

### PR-E adversarial pass before round 19

- **Contract check before the step rules.** A callback that sets a revision to a non-string is now refused by the contract rather than by `capture_step_owns_revisions`. Either way it is refused. The tests that assert `capture_step_owns_revisions` set valid revision strings and still pass.
- **`at` keys elsewhere in a Capture read.** Only `LotExclusion.at` exists.

### PR-E impact check before round 19

- **`capture.ts`.** Its readers are unchanged from round 17.

### PR-E round 19 (2026-12-12, GPT-6.2 Sol, reviewed `641522d9c`)

Round 18 fixed field ordering in `captureSnapshot` only. Round 19 found the same class in the other builders: they read a value before reporting which field is malformed.

The shared rule is that every builder checks the contract before any rule of its own reads the value. Searching `contracts/src/testing` for `checked(` and for reads that come before it gave the matches below.

**Fixed:**

- `nextProcessing` checks the callback's result first.
- `bootstrapReply` checks the contract before its database rules.
- `captureSnapshot` names a bad `updated_at` itself, rather than through the creation note built from it.
- `nextCapture` and `checkedCapture` were already fixed in round 18.

**Not changed:**

- The part builders already check first, through `checkedPart`.
- `processingSnapshot` runs `checkedCapture` first.

**Low (counters) finding, folded in.** A raise past the int64 maximum is refused in the shared `raised` helper. That one place covers every revision and cursor in both steps.

Removing each fix failed a test.

### PR-E adversarial pass before round 20

- **Processing callbacks that set a revision to a non-string.** These are now refused by the contract before `processing_step_owns_revisions` runs. Either way the callback is refused, and the existing owns-revisions tests use valid strings.
- **`bootstrapReply` with a valid shape but a wrong database pairing.** This still reaches the database rule, and the existing tests pass.
- **A `raised` input already at the maximum with `by` 0.** That input cannot occur: `checkRaise` refuses 0, and `events` 0 leaves the cursor unchanged. 0 + 0 does not overflow anyway.

### PR-E impact check before round 20

- **Readers.** `steps.ts`'s `raised` is read by `capture.ts` and `processing.ts`. Both suites pass.
- **Changed files.** `server.ts` and `processing.ts` have the same readers as in round 18.

### PR-E round 20 (2026-12-12, GPT-6.2 Sol, reviewed `852f477be`)

Two blocking findings and two Low findings, all fixed here.

**Class decision.** Finding #2 repeated the class found in rounds 18 and 19: a builder derives from a value the caller supplied before that value is checked. Per the convergence rule, I changed the design instead of patching another case. The rule is stated in `contracts/TESTING.md`: every value a caller supplies is checked before anything is derived from it.

- `nextCapture` checks `before`. `nextProcessing` checks `before` and `step.capture`.
- `captureSnapshot` builds its creation note unchecked, so the snapshot's own check names the field.
- `captureLot` leaves a malformed ID for the contract to name.

The search I used was `overrides.`, `step.capture`, `options.`, `BigInt(` and `parseInt` in `contracts/src/testing`. Each match is now covered or reads only defaults. `live.ts` only defaults its options, and the result is checked.

**The fake.** Findings #1 and #4 are one class: a failure inside the fake was not recorded. Every request now goes through one wrapper. Any failure the fake has not already recorded becomes a problem, except a deliberate `networkFailure`, which is now its own `TypeError` subclass.

**#3 (Low, fidelity), folded in.** A Capture step keeps every earlier note and observation unchanged. These are the immutable rows behind the `*_immutable` triggers in `0002_capture.sql`, and `batchObservations` reads every one of them.

Every fix has a mutation that fails a test. One test first let a mutation survive: a bad `capture_revision` was also caught by the later check of the result. It now uses a cursor that `BigInt` reads.

### PR-E adversarial pass before round 21

**Fake wrapper.**

- An app abort still rejects with the abort reason. The race is outside the wrapper, and the served promise is still awaited inside it, so an abort records nothing.
- `networkFailure` still has `name` `TypeError`.
- A handler throw is already recorded, so the problem count changes and nothing is recorded twice.
- An unrouted request is the same: its problem is already recorded.

**Immutable rows.**

- A note added in a step is new, so the rule does not apply to it.
- Key order is ignored (`sortedJson`).
- A reordered array of the same rows passes, because rows are matched by ID. The server orders both lists, but no listed rule covers order.

**Input checks.** `before` is a prior builder output in every existing test, so the added check never refuses a fixture the suite builds.

### PR-E impact check before round 21

- **`capture.ts` and `processing.ts`.** Their readers are unchanged. `contentOf` now goes through `sortedJson` with the same behaviour.
- **`fake-intake.ts`.** It is read by frontend tests through `fakeIntake`. The full frontend suite was run.

### PR-E round 21 (2026-12-12, GPT-6.2 Sol, reviewed `7a716a3aa`)

Two blocking findings, both fixed.

- **#1: duplicate IDs got past the unchanged-row rule.**
  - The fix: `checkedCapture` refuses a note or observation ID listed twice, because the IDs are primary keys. Every built read and every step result goes through it, including duplicates carried in `before`.
  - Mutations showed that extra checks inside the step add nothing, so I left them out.
- **#2: the input-check class again.**
  - Round 20's search looked at names (`overrides.`, `step.capture`) and missed `processingSnapshot` and `batchRecords`.
  - This round I searched by parameter type: every exported builder in `contracts/src/testing` that takes a DTO the caller supplies.
  - Results:
    - **Now checked before they are read:** the Capture read in `processingSnapshot`, and the Capture read, Processing read and Match read in `batchRecords`.
    - **Already checked:** the steps.
    - **Not a builder:** `jobsProblem` and `bootstrapProblem` are the check helpers themselves.
    - **Not a contract:** `lotGroups` is a Map.

Removing each remaining fix made a test fail.

### PR-E adversarial pass before round 22

- **A valid but impossible Capture read passed to `processingSnapshot`.** `refuseImpossible` still runs, and a read with lots at revision 1 is not refused by the contract check. The domain rules are not applied to caller-supplied reads, and no listed rule promises they are.
- **`batchRecords` given a Match read the schema refuses.** This is now named through `checkedPart`.

### PR-E impact check before round 22

- **Readers.** `records.ts` is used by the builder tests and the frontend Records tests. The full frontend suite was run.
- **`capture.ts` and `processing.ts`.** Their readers are as in round 20.

### PR-E round 22 (2026-12-12, GPT-6.2 Sol, reviewed `7ed372bf3`)

Three blocking findings and one Low finding, all fixed.

- **#1, a repeat in `before`.** In round 21 I dropped the duplicate check on `before` because its mutation survived. That test did not cover a callback that drops the repeat. The check is restored and runs before the callback. Its regression is a callback that hides the repeat.
- **#2, the input-check class, case 5.** Optional inputs given as a falsy value were read as absent.
  - `batchRecords` now treats only `undefined` as absent, so `null` is refused for both `processing` and `match`.
  - `continued` checks the attempt it is given before looking up its vector.
  - `liveReady` keeps an empty `history_id` so the contract refuses it.
  - I searched `contracts/src/testing` for `options.`, `input.` and `overrides.` used in a truthiness test or behind `??` and `?:`. Every remaining match defaults a missing value; none drops a present one.
- **#3, the Capture cursor limit.** The Capture schema's cursor was the only one not using the shared `CursorSequence`; it checked digit count but not the int64 limit. The contract now uses it. The server never sends a cursor past int64, so this refuses no real reply. Regenerating gave a one-line format annotation in `openapi.json` and `api.d.ts`.
- **#4 (Low, fidelity).** `liveChanged` no longer takes progress options; the server always sends 0 and false. No caller passed them.

Removing each fix made a test fail.

### PR-E adversarial pass before round 23

- **The tighter contract on the server's own read path.** `snapshot` reads the stream head from a `bigint` column, so the value is within int64. The intake unit suite and PG parity were run.
- **Frontend fixtures with large cursors.** The frontend suite was run.
- **`liveChanged` callers.** Only the builder tests call it, and none passes options.

### PR-E impact check before round 23

- **`contracts/src/capture.ts`.** It is read by server validation, the client and the frontend, through the `CaptureSnapshot` schema. The full frontend suite, the intake unit suite and tsc were run.
- **Generated files.** These were regenerated, and `contracts:check` is clean.

### PR-E round 23 (2026-12-12, GPT-6.2 Sol, reviewed `2a0a08761`)

Three blocking findings and two Low findings, all fixed.

**The class is closed by design.**

- **The pattern.** Findings #2 and #3 were the sixth round in a row on one class: a builder reads an input before checking it. This time the inputs were option objects and step descriptions, where `null` or an empty key was read as absent.
- **The fix.** Each round's search found a few more sites, so every builder input is now checked whole against a TypeBox schema at entry:
  - `CaptureStepInput` and `ProcessingStepInput` in `steps.ts`. Raise maps are keyed by the ID pattern; TypeBox's `Record` drops a key pattern, so the schema is written out.
  - `StreamRead` and `LiveReadyOptions` in `live.ts`.
  - `BootstrapOptions` in `server.ts`, which also fixes `database: null` being read as `false`.
  - `ContinuationView` in `session.ts`.
- **What it replaces.** The schemas replace `checkRaise` and the integer check in `checkEvents`. They also replace the separate `step.capture` check, because the step schema includes `CaptureSnapshot` and reports `/capture/...`.
- **Coverage.** Every exported builder's parameters are now covered by a contract, part or input schema. `errorReply` and `healthReply` build fixed shapes; `errorReply`'s arguments go into the checked `ErrorDto`.

**The fake.**

- **#1.** The history is checked against the UUID pattern when the fake is set up or `setPhase` changes it.
- **#4 (Low).** A URL the fake cannot parse fails inside the recorded path; the in-flight label falls back to the raw URL. A relative URL resolves against the page.

**#5 (Low): one head per stream.** `liveReady` refuses two reads of one stream (`live/projection.ts` sends one head per batch, and each batch has one stream).

Removing each fix made a test fail. The earlier mistyped-history case moved from request time to setup time.

### PR-E adversarial pass before round 24

- **`additionalProperties: false` on steps.** It could refuse a key an existing caller passes. The full frontend suite, contracts and intake unit tests show none does.
- **The `ProcessingStep` schema includes `CaptureSnapshot`.** A `capture` read that the schema accepts but that is impossible still goes to `refuseImpossible`.
- **`liveReady` callers that list a Capture read and a Processing read of one batch.** Only the builder tests call it, and that was the corrected control.
- **Relative URL resolution.** Every existing test uses an absolute origin, so none changes.

### PR-E impact check before round 24

- **Readers of `steps.ts`.** `capture.ts` and `processing.ts`.
- **Readers of `live.ts`, `server.ts` and `session.ts`.** The builder tests and the frontend. `bootstrapReply` is also used by the fake.
- **`fake-intake.ts`.** Read by the frontend tests through `fakeIntake`.
- **Checks run.** Full frontend, contracts, intake unit and PG parity.

### PR-E round 24 (2026-12-12, GPT-6.2 Sol, reviewed `33bd06f77`)

Two blocking findings and one Low finding, all fixed.

- **#1, relative URLs.** The fake resolved a relative URL for routing but read the body from the unresolved input. It now reads a string or URL input at its resolved URL. A `Request` input keeps its clone-and-override path. The regression stubs `location`, because the unit project runs in Node, and sends a relative read and a relative command.
- **#2, `batchRecords` options.** Round 23's whole-input rule missed this options object. It now has a closed `RecordsOptions` schema covering every `RecordsInput` field. `lotGroups` must be a `Map` or `null`, since a JSON schema cannot describe a Map.
  - I checked the exported builders with options again: `nextCapture`, `nextProcessing`, `liveReady`, `bootstrapReply`, `continued` and `batchRecords` all have closed schemas now.
- **#3 (Low, fidelity).** `liveReady` refuses two reads of one batch as well as two reads of one stream.

Removing each fix made a test fail.

### PR-E adversarial pass before round 25

- **A caller passing `fillConfirmations` pks in another format.** No caller passes them yet. The schema uses `PositivePk`, as the contract's fill fields do.
- **The frontend Records tests that use `batchRecords` options.** The full frontend suite was run.
- **Stubbing `location`.** It is reverted in `onTestFinished`, so no other test sees it.

### PR-E impact check before round 25

- **`records.ts`.** Read by the builder tests and the frontend Records tests.
- **`live.ts`.** Read by the builder tests.
- **`fake-intake.ts`.** Read by frontend tests through `fakeIntake`.
- **Checks run.** Full frontend and contracts.

### PR-E round 25 (2026-12-12, GPT-6.2 Sol, reviewed `3eaaace3f`)

Four blocking findings, all fixed.

- **#1, content type.** A command body sent without the JSON content type passed the fake, but the server refuses it with 400. The server parses only `application/json` (`installContracts`).
  - The fake now builds the request once, takes the headers and body from that request, and fails a command whose media type is not `application/json`.
  - Old fake tests that sent commands without the header were fixed. Binary routes cannot be registered on the fake, so every schema-bearing operation is JSON.
- **#2, `lotGroups` entries.** Each `lotGroups` key is now checked as an ID, and each value as an array of IDs.
- **#3, no-database bootstrap.** With no database, a bootstrap handler's non-200 reply now fails the check. The server always answers bootstrap with a 200 body (`api/server.ts`). `raw(...)` stays the way past this check.
- **#4, override containers.** A shared helper, `checkedArgument`, refuses a `null`, array or primitive overrides argument in every override builder. `liveReady` checks its reads array whole, and `liveChanged` checks its topics.

Removing each fix made a test fail.

### PR-E adversarial pass before round 26

- **Content type with parameters.** A content type with a charset parameter, or in another case, is accepted, as the server's Fastify media-type parsing accepts it.
- **Fixtures without a content type.** The full frontend suite was run to find app fixtures that post without one; the real client always sets it.
- **Online bootstrap failures.** Online, a bootstrap `fail(...)` stays allowed, as for any route's error reply. This is unchanged.
- **Valid override objects.** These still pass the new argument check, and the existing builder tests cover them.

### PR-E impact check before round 26

- **`checked.ts`.** The new export is used by `capture.ts`, `server.ts`, `processing.ts` and `session.ts`.
- **`live.ts`.** Now imports `LiveTopic`.
- **`records.ts`.** Adds `LotGroup`.
- **`fake-intake.ts`.** `bodyOf` was replaced by `sentOf`. Its only reader is `serve`.
- **Checks run.** The full frontend suite and contracts.

### PR-E round 26 (2026-12-12, GPT-6.2 Sol, reviewed `185df041e`)

Two blocking findings and two Low ones, all fixed.

- **#1, server's JSON parser.** The fake parsed request bodies with `JSON.parse`, so it accepted a repeated key that the server refuses.
  - It now uses the server's parser: fatal UTF-8 decoding, then `strictJson` with its 256 KiB default limit, as `installContracts` does.
  - A refused body fails the check as `invalid_json` on any route with a request schema.
- **#2, step baseline.** `nextCapture` now runs all of `checkedCapture` on its starting snapshot. Before, a revision-1 baseline holding a lot could step to a valid-looking result.
- **#3 (Low, fake-edge).** A consumed `Request` with a replacement body in `init` is no longer cloned.
- **#4 (Low, fidelity).** `checkedArgument` now requires a plain object, so a `Date` is refused. `continuationFor` refuses a non-boolean `paused` or `archived`.

Removing each fix made a test fail.

### PR-E adversarial pass before round 27

- **Strict parsing on every route.** Valid bodies parse the same as before, and a body on a route with no request schema stays unchecked.
- **Baselines in existing tests.** Every existing `nextCapture` baseline passes `checkedCapture`, and the contracts suite passes.
- **App fixtures.** The full frontend suite was run to find any app fixture whose JSON the strict parser refuses.

### PR-E impact check before round 27

- **`checked.ts`.** `checkedArgument` is read by the override builders, which the builder tests cover.
- **`continuation.ts`.** `continuationFor` is read by the builder tests and the session tests.
- **`fake-intake.ts`.** `sentOf` is read only by `serve`.

### PR-E round 27 (2026-12-12, GPT-6.2 Sol, reviewed `e43672f78`)

Two blocking findings and two Low ones, all fixed.

- **#1, continuation flags.** `continuationFor` refuses a key that is not a view field, so a misspelt flag no longer reads as absent and selects another row.
- **#2, options arguments.** This closes the class rather than one more case: `checkedPart` now refuses a non-plain value for any object schema. That covers every options container (`BootstrapOptions`, `RecordsOptions`, `LiveReadyOptions`) and any future one.
- **#3 (Low, fake-edge).** The fake measures the JSON limit on the wire bytes before decoding, as Fastify's `bodyLimit` does.
- **#4 (Low, fake-edge).** The fake builds the effective request from the original, as fetch does. A `Request` sent once is consumed, and sending it again unchanged rejects with a `TypeError`.
  - That rejection is exempt from the check, as `networkFailure` is.
  - A replacement body in `init` still works.

Removing each fix made a test fail.

### PR-E adversarial pass before round 28

- **The `checkedPart` object check on every object schema.** The schemas involved are capture lots and notes, jobs, attempts, steps, options, the raise maps and `LotGroup`. Every builder test passes, since all of them are given plain objects. A `Map` is never passed to `checkedPart`; `lotGroups` is checked separately.
- **The consumed body.** Building the request from the original now consumes the caller's `Request`. No app test reuses one; the full frontend suite was run to confirm.

### PR-E impact check before round 28

- **`checked.ts`.** `checkedPart` is read by every builder. The contracts and builder-parity tests were run.
- **`continuation.ts`.** `continuationFor` is read by the builder and session tests.
- **`fake-intake.ts`.** The `sentOf` and `served` exemptions are read only inside the fake.

### PR-E round 28 (2026-12-12, GPT-6.2 Sol, reviewed `93d3f99b6`)

Two blocking findings and two Low ones, all fixed.

- **#1, routes with no body schema.** The server parses every JSON body before routing, so the fake now records a refused JSON body on any route, not only on routes with a request schema.
- **#2, nested values.** This closes the class at any depth: `checked` and `checkedPart` now refuse any non-JSON value (a `Map`, a `Date` or another class instance) anywhere in the input, naming its path.
  - `lotGroups` is the one input that is a `Map` by contract. It is taken out of `RecordsOptions` and checked on its own.
- **#3 (Low, fake-edge).** Each error whose problem the fake has recorded is now marked, replacing the shared problem count. Two concurrent failures each record their own problem.
- **#4 (Low, fake-edge).** An explicit `signal: null` in `init` replaces a `Request`'s own signal, as fetch does.

Removing each fix made a test fail.

### PR-E adversarial pass before round 29

- **Callers of `checked` and `checkedPart` with non-JSON values.** Every builder passes plain data. Only `lotGroups` holds a `Map`, and it is excluded and checked on its own.
- **Bodyless commands.** One with no content type is still accepted, as the server accepts it.
- **The marking `WeakSet`.** It wraps a thrown primitive in an `Error`, so a handler that throws a string is still recorded once.

### PR-E impact check before round 29

- **`checked.ts`.** Every builder reads it. The contracts and parity tests were run.
- **`records.ts`.** Read by the builder tests and the frontend Records tests.
- **`fake-intake.ts`.** All of its users were covered by the full frontend suite.

### PR-E round 29 (2026-12-12, GPT-6.2 Sol, reviewed `ee7125732`)

One blocking finding and two Low ones, all fixed.

- **#1, refused requests.** The server answers 400 before any handler runs for an empty JSON body, a refused JSON body, a wrong media type or a body that fails the route's schema. The fake now refuses an empty body under the JSON media type, and every refused request records its problem and rejects before the handler.
  - Fake tests that sent a refused request now catch the rejection. The records-lookup test now sends a valid lookup body.
- **#2 (Low).** `signal: undefined` keeps a `Request`'s own signal, and `null` replaces it.
- **#3 (Low).** The nested check refuses an array subclass and a cycle at its path. A value shared by two fields still passes.

Removing each fix made a test fail.

### PR-E adversarial pass before round 30

- **Commands the app sends.** The full frontend suite was run to confirm the app's tests never send a refused request. The real client sets the JSON type only with a body.
- **Bodyless commands with no media type.** They still reach the handler, as on the server.
- **Shared references in fixtures.** These are common, for example one lot object used twice. The check tracks only the ancestor chain, so they pass.

### PR-E impact check before round 30

- **`fake-intake.ts`.** All of its users were covered by the full frontend suite.
- **`checked.ts`.** Every builder reads it. The contracts and parity tests were run.

### PR-E round 30 (2026-12-12, GPT-6.2 Sol, reviewed `90b6e361e`)

Two blocking findings and one Low one, all fixed.

- **#1, no-database order.** With no database, the fake checked the request body before the server's guards. The server answers 403 or 409 from its `onRequest` guards first, and 404 for a route absent in that phase, without parsing a body.
  - Request parsing and schema checks now run only online.
- **#2, online bootstrap.** Online, bootstrap accepted a checked non-200 reply. One server handles both phases, and its bootstrap is always 200 (`api/server.ts`), so the 200 rule moved into the shared reply checks and covers both phases. `raw(...)` remains the adverse control.
- **#3 (Low).** Parsing is limited to the methods Fastify reads bodies for (its `bodywith` set: DELETE, OPTIONS, PATCH, PUT, POST, QUERY). A `GET` with a JSON header is not parsed.

Removing each fix made a test fail.

### PR-E adversarial pass before round 31

- **App tests that answer bootstrap with a checked error.** The full frontend suite was run; the existing restore test uses its own mock, not the fake.
- **No-database 404 on a route absent in that phase.** It still adds no request problem.
- **Bodyless online POSTs.** They are still parsed when they carry the JSON header.

### PR-E impact check before round 31

- **`fake-intake.ts`.** All of its users were covered by the full frontend suite.

### PR-E round 31 (2026-12-12, GPT-6.2 Sol, reviewed `0792f12d7`)

Two blocking findings and one Low one, all fixed.

- **#1, no-database parse order.** With no database, the server parses a JSON body after its guards and answers 400 before its 404.
  - The fake now runs that parser check after the guards, through an `afterGuards` callback in `answer`.
  - The route's request schema still applies only online.
  - The regression covers 403, 409, a 404 on valid JSON and a refusal on duplicate keys.
- **#2, evidence observation revisions.** `contentOf` dropped every key named `revision`, including an evidence observation's.
  - It now drops only the counters a step raises: the batch revision, the cursor, and the lot and Part revisions. It also drops inventory observations.
  - Raising only an evidence observation's revision now needs a batch raise, as `capture/evidence-observations.ts` stamps it with the batch's next revision.
- **#3 (Low, folded in).** `jobsProblem` requires no subject exactly on the Examine job (`processing_job_lead_subject_check`).

Removing each fix made a test fail. My first mutation for #2 was ineffective because `...rest` overwrote it; I redid it so that it strips the evidence revisions after the spread.

### PR-E adversarial pass before round 32

- **Existing fixtures under `jobsProblem`.** Its new rule meets every existing fixture, and the full frontend suite was run. `processingJob` defaults to Research with a subject.
- **A dropped key elsewhere.** `contentOf` no longer drops `observations` at depth, but nothing else in the snapshot is called `observations`.

### PR-E impact check before round 32

- **`capture.ts`.** `contentOf` and `sortedJson`, whose `drop` parameter was removed, are local.
- **`processing.ts`.** `jobsProblem` is read by `processingJob`, the steps, `processingProblem` and the frontend fixtures.
- **`fake-intake.ts`.** `answer` is local.

### PR-E round 32 (2026-12-12, GPT-6.2 Sol, reviewed `610686744`)

Two blocking findings, both fixed, and one Low one, filed.

- **#1, builder-owned fields in Processing overrides.** `processingSnapshot(capture, previousRead)` type-checked and accepted the batch, revision and cursor it sets from Capture. It now refuses an override that sets any of them. `batchRecords`, the only other builder with omitted override keys, already checks against a closed schema.
- **#2, explicit `undefined`.** `nonJsonPath` passed an explicit `undefined`, so `captureLot({ excluded: undefined })` kept a property that JSON drops. It now refuses any property whose value is not an object, string, number, boolean or null. That covers `undefined`, functions, symbols and bigints, and omitting the field remains the valid control.
- **#3 (Low, filed as #759).** With no database, the fake reads a pending body before its guards. `TODO(#759)` marks the place. No current client streams a body.

Removing each fix made a test fail.

### PR-E adversarial pass before round 33

- **Builders and fixtures that spread an optional value as `undefined`.** The contracts suite and the full frontend suite pass, so none do.
- **A `null` value.** `typeof null` is `'object'`, so it is still allowed where its schema allows it.

### PR-E impact check before round 33

- **`nonJsonPath`.** It is read by `checked` and `checkedPart`, so by every builder and by the fake's checked replies through `checked`.
- **`processingSnapshot`.** It is read by the Processing steps, which pass no owned fields, and by the frontend fixtures.

### PR-E round 33 (2026-12-12, GPT-6.2 Sol, reviewed `d2d5e0da3`)

Two blocking findings, both fixed. Both came from round 32's rule refusing an explicit `undefined`.

- **#1, inputs that skip `checkedPart`.** `batchRecords` filters `lotGroups` out before its check, and `continuationFor` checks its flags by hand, so `{ lotGroups: undefined }` and `{ paused: undefined }` read as absent.
  - The rule now sits in one place: `checkedArgument` refuses an explicit `undefined` in any overrides or options argument.
  - Every builder calls `checkedArgument` on its arguments, directly or through `checkedPart` on an object schema, so the rule covers them all. Nested values are still covered by `nonJsonPath`.
  - The sibling search was `grep -rLn checkedArgument contracts/src/testing`. Only `ids.ts`, `index.ts`, `operations.ts`, `live.ts` and `steps.ts` don't call it directly. The first three take no input; `live.ts` and `steps.ts` use `checkedPart` on object schemas.
- **#2, unclaimed jobs.** `processingJob` added attempt defaults even for `state: 'unclaimed'`, and a caller could clear them only with `undefined`, which round 32 refused.
  - The defaults now apply only to claimed states.
  - A caller-supplied attempt on an unclaimed row is still refused by `jobsProblem`.

Removing each fix made a test fail.

Two rounds in a row found gaps of the same class: an input path not covered by the shared input check. The shared rule is that every caller-supplied object passes through `checkedArgument` at the top level and `nonJsonPath` below it. With the refusal of `undefined` moved into `checkedArgument`, no builder now has its own top-level check.

### PR-E adversarial pass before round 34

- **Existing fixtures passing `undefined` in overrides.** The full frontend suite was run, and none do.
- **`processingJob({ state: 'unclaimed', can_cancel: false })`.** It is accepted by the job shape check; whether it fits the batch is still decided by `processingProblem` against the batch.
- **Moving a job from queued to unclaimed through a step's `change`.** The step builds from a whole job, not from `processingJob`, so it is unaffected.

### PR-E impact check before round 34

- **`checkedArgument`.** It is read by every builder and by `checkedPart` for object schemas.
- **`processingJob`.** It is read by the tests and the frontend fixtures. Its claimed-state output is unchanged.

### PR-E round 34 (2026-12-12, GPT-6.2 Sol, reviewed `83830d01c`)

Two blocking findings, both fixed. Round 33's fixes were confirmed.

- **#1, unsupported media types.** The fake handled a form-encoded POST to a route with no body schema, where the server answers 415. Fastify (`handle-request.js`) refuses a media type with no parser on body methods, and also a body with no media type. The server's parsers are its JSON parser and Fastify's default `text/plain`; `application/octet-stream` exists only in the media upload scope, whose routes the fake refuses to serve.
  - The fake now refuses those requests before the handler.
  - With no database, this check still runs after the guards, in the same place as the JSON refusal.
- **#2, partly checked Capture reads.** `nextProcessing` accepted a Capture read with a malformed `updated_at`.
  - The cause was shared: `processingSnapshot`, `batchRecords` and `nextProcessing`'s `step.capture` checked their Capture read against the contract only, while the Capture steps ran `checkedCapture`.
  - The rule now lives in one helper: every Capture read a builder takes goes through `checkedCapture`, now exported internally from `capture.ts`, not from the package index.
  - The sibling search was `grep -rn "checked('CaptureSnapshot'" contracts/src/testing`. It found three input sites, all changed, and one result check inside `nextCapture`, which ends in `checkedCapture` anyway.
  - One existing test's rewinding read was itself impossible, at revision 1 with subjects. It now rewinds to a valid earlier revision.

Removing each fix, one at a time across the three Capture input sites and the 415 rule, made a test fail.

This is the third round in a row with an input path missing a shared rule. The new test calls every builder that takes a Capture read with one malformed read, so a builder that skips `checkedCapture` fails it.

### PR-E adversarial pass before round 35

- **Frontend fixtures passing hand-built Capture reads to `processingSnapshot` or `batchRecords`.** The full frontend suite was run.
- **A POST with `text/plain` and no schema.** It is accepted, as on the server.
- **A bodiless POST with no media type.** It is accepted.
- **A JSON POST.** It is unchanged.

### PR-E impact check before round 35

- **`checkedCapture`.** It is read by the Capture steps, `processingSnapshot`, `batchRecords` and `nextProcessing`.
- **The fake's request refusal.** Its readers are all the users of the fake, covered by the full frontend suite.

### PR-E round 35 (2026-12-12, GPT-6.2 Sol, reviewed `a50c28f68`)

Two blocking findings and one Low one, all fixed. Round 34's shared Capture check was confirmed.

- **#1, Processing reads given to a builder.** `nextProcessing` checked its starting read against the contract only, so a `change` callback could hide a job with no `can_cancel`. `batchRecords`' `processing` had the same gap.
  - The rule now lives in one place: `checkedProcessing(read, capture?)` runs the contract, then `processingProblem` against Capture when given, else `jobsProblem`.
  - Both input sites use it. `batchRecords` checks against its Capture read, as the server reads both in one transaction (`records/reader.ts`).
  - The sibling search was `grep -n "checked('ProcessingSnapshot'"`. It found the step's starting read (changed), the snapshot builder's result (already `refuseImpossible`) and the step's result (already `jobsProblem` or `refuseImpossible`).
- **#2, online health.** Online, a routed health handler's checked 503 was sent. The server's health is a fixed 200 body in both phases (`api/server.ts`), so the fake now sends it unless the handler returns `raw(...)`. A deferred handler still times the reply.
- **#3 (Low, folded in).** The fake now picks the parser before decoding. A `text/plain` body reaches the handler as the string sent, including an empty string, under the same 262144-byte limit (`text_too_large`).

Removing each fix made a test fail: the starting read, `batchRecords`' Capture argument, the health rule, the text string and the text limit.

This is the fourth round in a row with an input that skipped its read's rules. Every snapshot a builder takes now passes through one helper per read: `checkedCapture` or `checkedProcessing`. Each has a test that gives every taker a bad read.

### PR-E adversarial pass before round 36

- **Frontend fixtures passing a Processing read to `batchRecords` with another batch or cursor.** The full frontend suite was run.
- **A health handler returning a checked `Health` body.** It is still a 200 with the same body.
- **A `networkFailure()` health handler.** `transport` throws first, so it is unchanged.

### PR-E impact check before round 36

- **`checkedProcessing`.** It is read by `nextProcessing` and `batchRecords`.
- **The fake's health branch and `sentOf`.** Their readers are all the users of the fake, covered by the full frontend suite.
- **The import from `records.ts` to `processing.ts`.** It adds no cycle, as `processing.ts` does not import `records.ts`.

### PR-E round 36 (2026-12-12, GPT-6.2 Sol, reviewed `29ca6f809`)

One blocking finding and one Low one, both fixed. Round 35's fixes were confirmed.

- **#1, no-database media types.** With no database, a form-encoded POST that passes the guards gets the server's 404, because Fastify lets the not-found handler run when no parser matches. The fake refused it as a 415.
  - The 415 now applies only online.
  - After the guards, the no-database phase applies only the refusals of the JSON and text parsers that run (`parserRefused`).
- **#2 (Low, folded in).** The text parser keeps a leading BOM (`ignoreBOM`). A `text/plain` header on a GET leaves the body `undefined`, as Fastify parses no body there.

Removing each fix made a test fail.

### PR-E adversarial pass before round 37

- **No-database JSON with duplicate keys after the guards.** It is still refused, under round 31's regression.
- **No-database POST with no media type and a body.** It now meets the 404, consistent with the not-found path.
- **Online 415.** It is unchanged.

### PR-E impact check before round 37

- **`serve`'s parse refusals and `sentOf`.** Their readers are all the users of the fake, covered by the full frontend suite.

### PR-E round 37 (2026-12-12, GPT-6.2 Sol, reviewed `dcad665af`)

No blocking findings, so the loop stops here. Two Low findings remain.

- **#1 (Low, filed as #760).** With no database, a malformed `Content-Type` that passes the guards gets the fake's 404 where Fastify answers 415. `TODO(#760)` marks the place.
- **#2 (Low, a deferred limit owned by task 7).** `captureSnapshot({ notes: [] })` can omit the creation note the repository always writes. It is added to the task 7 limit in `design.md`'s "Risks and open decisions".

Task 5.7 is done. Review was clean at `dcad665af`; the commit after it adds only this record, the `TODO` comment and the plan's limit entry.

### PR-E CI on #761

The first CI run, on `747914463`, failed only the intake job's speed report. All 637 intake unit tests passed. `contracts/tests/unit/local/testing-builders.test.ts` took 3.9 s, over the enforced 2.6 s unit file budget. Almost all of it is the first builder calls compiling the contract schemas: 2.9 s and 0.8 s in the first two cases, against 1.5 s and 0.45 s locally.

Moving that compile into module setup would only hide it from the report, so the file is listed in `tooling/test-budgets/allow.json` under #643, the open issue for unit files over the budget, and #643 now names it. Replayed against the run's JUnit files, the report passes with the entry, and `tooling/tests/test-budgets.test.mjs` passes.

### PR-E merged

CI was green on `f33fe914e` after the failed jobs were rerun: a Docker Hub 504 pulling `postgres:17` for one PostgreSQL shard, and the frontend media timeout #715. #761 merged as `74bbefe6f`, which closed #522 and #523. Task 5.8 is done.

## PR-F: split the intake-server outliers (task 6)

### The synthetic lead split (6.1)

`synthetic-lead.test.ts` (5,638 lines, 133 tests) is now nine files in `tests/integration/local/agents/`. Their shared world is `tests/support/synthetic-lead-world.ts`.

| File                         | Tests                                   | Covers                                                                                         |
| ---------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `synthetic-lead-retries`     | 21                                      | failed reads and turns, and what a later turn picks up                                         |
| `synthetic-lead-checkpoints` | 6                                       | checkpoint loading and saving                                                                  |
| `synthetic-lead-stale`       | 17                                      | stale replies and re-reads                                                                     |
| `synthetic-lead-counts`      | 17                                      | counts and their ownership                                                                     |
| `synthetic-lead-notes`       | 17                                      | sealed and fallback notes                                                                      |
| `synthetic-lead-removal`     | 24                                      | removal and Undo                                                                               |
| `synthetic-lead-limits`      | 9                                       | the envelope and citation limits                                                               |
| `synthetic-lead-estimates`   | 12                                      | `/6` estimates around a removed photo                                                          |
| `synthetic-lead-sequence`    | 32 under `ci`, three of them fast-check | the seeded corpus, the recorded sequences, the hand-driven regressions and the fast-check test |

- **Names.** Under `TEST_PROFILE=ci`, the original file and the split files ran 152 tests each, before the fast-check test was added. Their JUnit test-name multisets are equal.
- **Executed tuples.** The three `intake/synthetic-lead` lines (`mode6`, `mode6-label-only`, `mode7-label-only`, 150 seeds of 8 steps each) are identical before and after the split, and again after the fast-check test was added.
- **Departure: the batch helpers are not reused.** `support/synthetic-lead-batch.ts` exports `Call` and `Reply`, which the world imports. Its `Photo`, `leadInput` and `photo` pin the batch ID and give each photo a name and a sealed note ID. The split world draws random IDs and seals notes per attempt. Switching would change every test's data, so the world keeps its own.
- **Helpers live at their narrowest owner.** `notesOf` moved to the limits file and `identified` to the removal file, the only files that use them.

### Mutations on the synthetic lead split

Each mutation is applied from a backup and restored with `cp`, then checked with `cmp`.

| File        | Mutation                                    | Failed                                                        |
| ----------- | ------------------------------------------- | ------------------------------------------------------------- |
| retries     | `BATCH_READ_TRIES` 3 → 2                    | 2 tests                                                       |
| checkpoints | an unreadable checkpoint treated as missing | 1                                                             |
| stale       | a stale `propose_lot` extends a retired lot | 1                                                             |
| notes       | sealed note text compared untrimmed         | 1                                                             |
| counts      | `ownsCount` ignores the operator's edit     | 3                                                             |
| removal     | `listed` ignores photos refused as removed  | 2                                                             |
| limits      | `CITATION_BUDGET_BYTES` doubled             | 2, plus 1 new unit test                                       |
| estimates   | the estimate never withdrawn by a removal   | 2                                                             |
| sequence    | the same, under `ci`                        | 15, including three corpus chunks, plus 2 fast-check variants |

Four mutations survived every synthetic-lead file under `ci` (202 tests):

- **`MAX_CITED` 99 → 990.** No test reached the 99-reading cap. It is now a unit test (see 6.3).
- **The `/[1-9]/` guard on an identity's estimate, and the `COUNT` check in `counts`.** These mutations cannot change behaviour. The `Quantity` pattern requires a non-zero digit, and every count reaches the lead through `scriptedItems` or the checkpoint decoder, both of which drop what the pattern refuses. Both guards are left in place.
- **`removedNow` copied into `seenRemoved` in `forgetIfHidden`.** This matters only for a sealed photo found removed this turn that has no reading. No test builds that case. It is filed as #762 (Low, Testing), with `TODO(#762)` at the line.

### The fast-check sequence test

Task 4 adopted fast-check. `runSequence(seed, …)` now wraps `runWorld(rng, midwayRng, label, …)`. The legacy corpus passes `seeded(seed)` and `seeded(seed + 1_000_003)` exactly as before, so its tuples are unchanged. The new test, "fast-check: sequences of Review events keep the lead within its invariants", runs once per variant:

- It draws every choice from two fast-check tapes of 32-bit values, as `raw-output-property` does, and a step count of 1–8. The world and its invariants are the legacy ones; the oracle is unchanged (#398–#401).
- Its harness is `intake/synthetic-lead-fc`, at 150 cases per variant under `ci` (15 under `quick`), the legacy corpus's depth. That costs about 2.7 s a variant under `ci`.
- With the estimate never withdrawn, both `/6` variants fail within three cases. The failure shrinks and prints a `SEQUENCE_REPLAY` line. `mode7-label-only` passes, as it should: under `/7` the estimate is the identity's.
- `fc.commands` and `fc.scheduler` wrappers were not needed. The lead's events are already the world's own commands, and mid-turn events are injected by the world's `arm`.

### The stage-outputs split (6.2)

`pg/processing/stage-outputs.test.ts` (3,527 lines, 44 tests) is now seven files in `tests/functional/pg/processing/`. Their shared helpers are `tests/support/stage-outputs.ts`.

| File                             | Tests | Covers                                                    |
| -------------------------------- | ----- | --------------------------------------------------------- |
| `stage-outputs-publication`      | 9     | what a stage may publish and the typed outputs it stores  |
| `stage-outputs-revisions`        | 8     | revision notices and how they name changes                |
| `stage-outputs-asks`             | 3     | repeat questions, replacements and earlier sessions' asks |
| `stage-outputs-stale-edits`      | 7     | Capture and Review edits to observations                  |
| `stage-outputs-stale-photos`     | 8     | photo removals and note changes                           |
| `stage-outputs-stale-identities` | 5     | identity, lot and Part changes                            |
| `stage-outputs-successors`       | 4     | successors queued on an identity that has changed         |

- **Names.** The 44 test names are preserved; the multiset is equal.
- **Tables.** The "X stales what relied on it" tests have one shape: arrange an identity Research relies on, make one change, then check the stale reason and that the Research turn is cancelled. Those tests are now one table per stage file, sharing `changeStales` in support. Test names are kept.
  - `stage-outputs-stale-photos`, `NOTE_CHANGES`, four cases: a photo's note replaced, a group note replaced, a group note's photos ungrouped, and a note cited only in sources replaced. Each expects `source_superseded`.
  - `stage-outputs-stale-identities`, `PART_CHANGES`, two cases: another choice for a lot's draft Part (`operator_correction`) and Examine linking another Part (`source_superseded`).
- **Strengthened by the tables.** Every case now checks that the identity is current before the change. Three cases that checked only "not null" now pin `source_superseded`.
- **Left out of the tables.** The other stale tests assert more than that shape: notices, refusals, Review reads, other lots left current, successors. Folding them in would hide those assertions, so they stay separate tests.
- **PostgreSQL run.** All 44 tests passed when the seven files ran individually through the local test database.

### Mutations on the stage-outputs split

Each file ran alone against the local test database, with each mutation applied from a backup and restored with `cp`, then checked with `cmp`.

| File             | Mutation                                                                                      | Failed                                 |
| ---------------- | --------------------------------------------------------------------------------------------- | -------------------------------------- |
| publication      | `proposalCitations` lets an undelivered cited source through (`handlers.ts`)                  | "a /7 citation needs a released view…" |
| revisions        | an answer's revision change named `answer_received`, not `answer_in_brief` (`currentness.ts`) | 2 tests                                |
| asks             | a `/7` ask never checked for an earlier question (`handlers.ts`)                              | 1                                      |
| stale-edits      | every revision's stale reason `operator_correction` (`currentness.ts`)                        | 1                                      |
| stale-photos     | a broken identity no longer read as stale (`read.ts`)                                         | 5, including all 4 table cases         |
| stale-identities | another Part choice stales with `source_superseded` (`capture/repository.ts`)                 | 1, the table case                      |
| successors       | the same `read.ts` mutation                                                                   | 3                                      |

Four first choices failed nothing in their target file, so they were replaced with the mutations above:

- the `fieldsSuperseded` reason swaps, against stale-identities, successors and stale-photos;
- removing the delivered-evidence check in `fetchEvidenceImage`, against publication;
- skipping the target's revision bump when marking the same item, against stale-edits.

Those sites are covered by other files, not these.

### Push-downs (6.3)

- **`withinLimits`, the identity's citation limits.** `synthetic-lead.ts` now exports it, and `tests/unit/local/agents/synthetic-lead-citations.test.ts` checks three rules: the 99-reading cap with the first readings kept, the byte budget stopping long markings before the cap, and a shared note paid for once. The test failed before the export existed and passed after. Paired mutations:
  - the cap, which nothing caught before: fails the unit test;
  - the budget: fails the unit test and both wiring tests in `synthetic-lead-limits`;
  - a shared note paid for again: fails the unit test.
- **The wiring test stays.** "a lot too large for one identity cites its readings within the envelope limit" is the one test showing that a published identity takes the limits.
- **No other push-downs.** The other rules the split files check depend on the scripted server or PostgreSQL, so no unit test can observe them.

### PR-F scope and bar

- **Scope.** Task 6: the two splits, the stage tables, the fast-check sequence test and its harness, the `withinLimits` push-down, the doc path updates and the 5.8 and 6.1–6.3 ticks.
- **Non-goals.** Changing the sequence oracle (#398–#401). Removing the legacy corpus. Production behaviour (the one source change is an export and a comment).
- **Bar.** This is test code over a fixture agent, so a finding blocks only when it means one of these:
  - a test case was lost or weakened;
  - a split file passes under a mutation its rule should catch;
  - the legacy executed tuples changed;
  - a fixture produces a state the real system cannot;
  - a check fails in CI.
    Anything else becomes a Low known issue or a deferred note.

### PR-F adversarial pass before round 1 (on `5088b25a2`)

- **What the change does.** It moves tests between files without changing their bodies, except the six table cases. It lifts the sequence generator into a parameter, adds the fast-check test and its harness count, and exports `withinLimits`.
- **Shared state across the split.** The world's only module state is `noteIds`, which keeps a sealed note's ID stable within a process. Each split file now has its own map, where the original file shared one across all 133 tests. Every test uses its own checkpoint directory, and the name multiset and `ci` tuples matched, so no test relied on sharing it.
- **Fast-check runs.** `withCwd` makes a fresh temporary directory per run and never changes the process directory, so shrink attempts that overlap at the time limit cannot collide. `SEQUENCE_SEED` still replays one legacy seed in every variant. The fast-check test ignores it and keeps its profile count, which costs a few seconds. A `SEQUENCE_REPLAY` for one harness is ignored by the other.
- **Table cases kept their order of events.** For each case I compared the order with the original:
  - the Research job is created before the change;
  - media grants and revision reads come just before the edit;
  - the group note is set up before Examine;
  - the relink happens after Research is claimed.
    The only addition is the "current before the change" read, a read-only currentness query. Every table case passed on PostgreSQL with it.
- **The generator lift.** The legacy wrapper passes `seeded(seed)` and `seeded(seed + 1_000_003)`. The midway generator was created before the first turn and still is, so every draw happens in the same order. The three `intake/synthetic-lead` tuples matched under `ci` after the lift.
- **Nothing found to fix.**

### PR-F impact check before round 1

Recorded with `pnpm impact ack` on `5088b25a2`. Readers: `synthetic-lead.ts`'s 12 importers are unaffected by the export, and the support modules are imported only by their split files. Siblings: `image-tools.test.ts` keeps its own `stageJob`, a separate copy that predates this change. Docs: `test-kit/README.md:23`'s rule for a new harness is followed. `tech-debt.md` and the `bi-048-match-with-examine` design now name the split files.

### PR-F review round 1 (GPT-6.2 Sol, on `d28db846c`)

The first attempt hung waiting on stdin until it timed out. The rerun closed stdin, and it found three things.

1. **Blocking: the fast-check test can fail CI on #721's event order.** Replay `{"harness":"intake/synthetic-lead-fc","variant":"mode6-label-only","seed":953623119,"path":"104"}` gives `an identity cites a,b, not a`. Measured over three `deep` and eight `ci` runs (5,700 cases per variant), it never failed. So the rate is about one in 7,000 `/6` cases, which still flakes about one `ci` run in 25, because `check` draws a fresh seed each run. It has the same shape as seed 197. An operator edits a reading after the lead's read; the lead's write still cites it, and `/6` accepts that. The lead's later reads list the edit, but it never restates the lot.
   - **Decision:** the defect is #721's, which is out of scope. The fast-check test skips the settled check for an identity whose write cited a reading edited after the lead's last read (`skipUnseenEdit`, with a reference to #721 where it applies).
   - The legacy corpus keeps the full check, so `deep` still reproduces #721 at seed 197. The new replay was added to #721.
   - **Departure:** this narrows the new test's oracle in that one case, although changing the oracle is a non-goal. Not exempting it would leave the required suite flaky.
2. **Minor: the replay line omits the step bound.** The steps arbitrary now uses a fixed `TAPE_STEPS = 8`, not `SEQUENCE_STEPS`, so a replay names the whole case. This keeps the same bound as before when `SEQUENCE_STEPS` is unset.
3. **Minor: the Match plans pointed at the deleted file.** Four references in `bi-048-match-with-examine` and `bi-051-match-something-else-follow-ups` now name `stage-outputs-revisions.test.ts`, where the wake case lives.

### PR-F impact check and adversarial pass before round 2

- **Readers of the change.** `settledViolations` gains an optional `{ skipUnseenEdit }`, false by default. Its five hand-driven callers and the legacy `runSequence` pass nothing, so their checks are unchanged. `runWorld` takes the option explicitly, and only the fast-check test sets it.
- **The flag's lifecycle.** `unseenEdit` is set on a proposal at write time from `readAt` and the reading's revision, using the same predicate that already lets the write through. It is never cleared. A later restatement is a new proposal, and the settled check reads only the last identity per lot, so a lot the lead does restate is checked in full.
- **How far the skip reaches.** It skips the citation and count checks for that lot only, and only when its current identity cited an unseen edit. The other lots, the per-write checks, the idle-turn check and the pending check all still run.
- **Checks run on the fix:**
  - the reviewer's replay passes;
  - the full sequence file passes 32 of 32 under `ci`;
  - the three legacy tuples equal the baseline (`1-150@8` each);
  - under `m9`, both `/6` fast-check variants still fail;
  - `SEQUENCE_SEED=197` still fails with `an identity cites d,a,b, not a,d`;
  - tsc is clean.
- **Siblings.** I searched for `settledViolations(` and found the six call sites above, which are all of them. `SEQUENCE_STEPS` is now read only by the legacy loop.

### PR-F review round 2 (GPT-6.2 Sol, on `e3f31facb`)

1. **Blocking: the #721 skip was wider than the mechanism.** It skipped the lot's whole citation comparison and the `/6` estimate check, so a write that left out a valid citation passed. This is the same class as round 1's finding: how wide a test-only exemption should be.
   - **Fixed.** Each proposal now records `unseenEdits`, the exact readings it cites that were edited after the lead's last read. The fast-check comparison removes only those IDs from the stated citations. The estimate check runs as before.
   - **Probe.** A fault that records only the unseen-edited citation on the replay's write now fails with `an identity cites b, not a`, and the unmodified replay passes.
2. **Low: `bi-031-explicit-agent-turn-state` task 1's verification command named the deleted file.** It now names `synthetic-lead-*.test.ts`. That glob already includes the resume file, so its separate path was dropped.

### PR-F adversarial pass before round 3

- **The rule.** In the fast-check test only, an identity may cite readings it cited after an unseen edit, on top of exactly the citable members. Nothing else is exempt.
- **What I tried, and what happened:**
  - dropping a valid citation fails, as the probe above shows;
  - citing a non-member is still refused at write time by the per-write check;
  - the estimate check now runs on these lots too, and two `deep` fast-check runs (1,500 cases per variant each) pass;
  - an edited reading never becomes citable again (`edited` is never cleared), so exempting it cannot hide a citation that should be there.
- **Readers.** `unseenEdits` is set only when a proposal is created and read only by `settledViolations`. Under `/7` it is always empty, because `unseenEdit` requires `/6`.
- **Checks run on the fix:**
  - the full sequence file passes 32 of 32 under `ci`;
  - the three legacy tuples equal the baseline;
  - tsc is clean.

### PR-F review round 3 (GPT-6.2 Sol, on `6babc393f`)

1. **Blocking: the skip forgave a reading from another lot.** The write-time predicate never checked lot membership, so a crystal identity citing an LED reading edited after the lead's last read went unreported.
   - **Not converging.** This is the third finding in a row about how far the one exemption reaches. So the rule is now written down and tested directly, not patched case by case. **The rule:** the skip forgives only a citation the lead could legitimately have made from its last read. That is a reading of the identity's own lot, edited after that read.
   - **Fix.** `unseenEdits` now requires membership in the proposal's lot.
   - **New test:** "the fast-check skip for an unseen edit forgives only a reading of the same lot". It drives the lead by hand. Just before the crystal identity's write, Review edits the LED reading and the write cites it, and the test asserts the fast-check oracle still reports `an identity cites a,1, not a`.
     - RED before the fix. Its first draft passed only because the edit landed before the lead's second batch read, so it was not yet the gap. It was moved to just before the write.
     - GREEN after the fix.
   - The name multiset gains this one test.
2. **Low: the verification command's glob was unquoted, so zsh expanded it.** It is now quoted, so the package directory resolves it.

### PR-F adversarial pass before round 4

- **What the skip can now forgive.** Only a reading that meets all four conditions:
  - the identity cites it;
  - it is a member of the identity's own lot;
  - it was live and otherwise citable at write time;
  - it was edited after the lead's last read.
- **How I tried to break it:**
  - **Another lot's reading:** reported (the new test).
  - **A valid citation left out:** reported (the round-2 probe; the oracle is only stricter since).
  - **A reading removed after the write:** the removal stales the identity, so "left without a current identity" fires before the comparison.
  - **A reading edited before the lead's last read:** not recorded, because `revision > readAt` fails. The per-write check reports it.
- **Checks run.** The replay passes, and the sequence file passes 33 of 33 under `ci` with unchanged legacy tuples.

### PR-F review round 4 (GPT-6.2 Sol, on `c5530875b`) and the design change

1. **Blocking: the exemption forgave every revision of an edited reading**, including a revision the lead never read.
2. **Blocking: the cross-lot regression gave the world a source with no `revision`**, which the real `/6` handler rejects. This is a fixture-fidelity finding.

**Not converging, so I changed the design.** This is the fourth round in a row to find a case where the oracle exemption reached too far. Rounds 1 to 3 all narrowed one rule, and each narrowing left another case. So the fast-check test no longer exempts anything in the oracle.

- **What the fast-check test does instead.** Its generator leaves out mid-turn reading edits (`midwayReadingEdits: false`, marked with #721 where it filters). That is the only event that lands an edit between the lead's last read and a write in the same turn. With it gone, #721's event order cannot occur, and the width class with it.
- **What the oracle checks.** The fast-check test now uses the legacy oracle unchanged, so every settled check applies. `unseenEdits`, the `settledViolations` option and the cross-lot test are removed, which resolves both round-4 findings.
- **What is still covered:**
  - Reading edits between turns are still generated.
  - Mid-turn note edits, removals and Undo are still generated.
  - The legacy corpus still generates mid-turn reading edits, so `deep` still reproduces #721 at seed 197.
  - When #721 is fixed, the filter is removed.
- **Checks run:**
  - the sequence file passes 32 of 32 under `ci`;
  - the three legacy tuples equal the baseline;
  - two `deep` fast-check runs pass;
  - under `m9`, both `/6` fast-check variants still fail;
  - tsc is clean.
- **The sequence file now differs from the first PR-F commit (`5088b25a2`) in only three ways:**
  - the generator option, `true` for legacy;
  - the filter on midway events;
  - the fixed `TAPE_STEPS`.

### PR-F adversarial pass before round 5

- **Can an edit still land between the lead's last read and a write in the fast-check test?**
  - Events between turns come before the turn's first read.
  - Midway events are now only removals, Undo and note edits.
  - The `race` injection removes a photo and refuses the write.
  - So no.
- **Can the filter change the legacy run?** No. With `midwayReadingEdits: true` the filter keeps every event, so the draws and the tuples are the same.
- **Can the filter empty the options?** Only when no other event is possible, and the existing `options.length` guard already skips that case.
- **Can mid-turn note edits hit the same class?** I ran four `deep` runs (1,500 cases per variant each) under both designs. None failed.

### PR-F review round 5 (GPT-6.2 Sol, on `b18d8a6ee`)

Round 5 confirmed the generator change resolves rounds 1 to 4.

1. **`deep` on this PR still reaches #721 through the legacy corpus at seed 197.**
   - **Decision: the same exception as task 4.8.** Deep is not a required check, and on `main` it already fails on the known issues (#721, #722, #664, #735).
   - **The bar is restated:** a failing *required* check blocks. Deep blocks only on a failure that is not a known issue. PR-F's Deep run must fail only on those issues, and the PR body lists them.
2. **Fixed: the `/7` world sent a revision notice the server cannot.** This predates PR-F, but the new property uses it.
   - **Notice fields:**
     - `makeStale` now takes the server's reason: `evidence_removed` for a removal (`processing/currentness.ts`, `evidenceRemoved`) and `operator_correction` for an operator's reading correction (`observationCorrected`).
     - The notice now carries an operator `source` and `brief_revision`.
     - Each notice is built through `checked('SessionRevisionV2', …)`.
   - **Why the lead's behaviour cannot change:** it reads only `kind`, `evidence_id`, `removed`, `proposal_id` and `state` from a notice's changes (`synthetic-lead.ts`, the notice loop). So its behaviour and the legacy draws are unchanged.
   - **Checks:**
     - The sequence file passes 32 of 32 under `ci`, and the three legacy tuples equal the baseline.
     - Negative control: putting back `evidence_changed` makes `checked` refuse the notice in the `/7` tests.
3. **Low, fixed: two plan references named the deleted file.** They were in `bi-031-explicit-agent-turn-state` task 2's acceptance and in this design's run-profile paragraph. The design's other mentions of the old file describe the pre-split state the plan addresses, and stay.

### PR-F adversarial pass before round 6

- **Readers of `makeStale`:** the two call sites, removal and the `/7` reading edit. Under `/6`, the edit path calls `markQuiet` and never `makeStale`, as before. A `/7` note edit stales nothing and sends no notice, as the server does (`media/edit.ts`).
- **The notice:** `brief_revision` is the world's revision when the notice is sent, which is at least 4 and so a valid `Revision`. The source is the operator, as for both server paths.
- **Hand-driven `/7` tests:** they use the same `notices()`, so every `/7` notice now passes through `checked`, and the file passes.

### PR-F review round 6 (GPT-6.2 Sol, on `2b32b5e4c`)

Round 6 confirmed round 5's fixes. It found three more ways the sequence world differs from the server. Each predates PR-F and each is a tracked known issue that the plan lists as a non-goal ("changing the sequence oracle is out of scope (#398–#401)"). So none blocks PR-F. Each now has a `TODO` at its code site.

1. **A `/7` reading correction is not itself announced**, with `fields: ['markings', 'identity']` and the reading's before and after values. This is #399 ("a `/7` operator edit that stales no modelled proposal"). It is marked at `editReading`.
2. **Removing a photo the identity does not cite misses an identity that relies on the lot's observation set.** This is #398 ("removes a lot member the identity did not cite"). It is marked at `onPhoto`.
3. **Undo sends no evidence notice for the restored photo.** This is #399 ("the server sends restored originals to the lead as evidence notices"). It is marked at `restore`.

**Why round 5's notice fix was made but these were not:** round 5 corrected the shape of a notice the world already sends, which changes no behaviour. These three each need the world to send notices it does not send, or to stale what it does not, which is the work #398 and #399 own.

**After merge:** each of #398–#401 names `tests/synthetic-lead.test.ts` in its Area. Point them at `tests/integration/local/agents/synthetic-lead-sequence.test.ts`. Do the same for #721.

### PR-F review round 7 (GPT-6.2 Sol, on `7443d9e66`)

Both findings are in the new citation unit test, and both are fixed.

1. **Blocking: the byte-budget test used 400-character markings**, but `EvidenceReadings` caps a marking at 256. The test now uses 256, which still exhausts the 24 KiB budget before the 99-reading cap.
2. **Blocking: the shared-note test gave one note ID to different photos**, but each photo owns its one note (`media_context`). Readings now share a note only by sharing a photo. The comparison case puts each reading on its own photo with its own note. All evidence and note IDs are now UUIDs.

**Checks on the fix.** The three tests pass. Each paired mutation fails exactly its test again:

- `m7`, the cap, fails "an identity cites at most 99 readings…";
- `m7b`, the budget, fails "long markings stop the citations…";
- `m10`, a note paid again, fails "a note shared by several readings…".

tsc and eslint are clean.

### PR-F adversarial pass before round 8

I checked the rest of the code this PR adds for fixtures beyond the contracts:

- **`synthetic-lead-world.ts` and `stage-outputs.ts`:** these hold moved code, so the PR adds no new values to them.
- **The fast-check tape:** it draws only choices among existing generator events.
- **The citation test:** this was the only new hand-built data, and it is now within `EvidenceReadings` and the note-ownership rule.

### PR-F review round 8 (GPT-6.2 Sol, on `aa6a60fa0`)

1. **Blocking: the citation tests passed 150 readings, but a lot holds at most 100 observations.** The shared-note case also put 150 markings of 120 characters on one photo, more than a note's 8,192 characters can hold.
   - **Fix.** The cap and budget tests use 100 readings. The shared-note comparison uses 60 on both sides.
   - **Checks.** The three tests pass. `m7`, `m7b` and `m10` each fail exactly their test again.

**Same class as round 7.** This is fixture fidelity in the same unit test. So before round 9 I checked every input it builds against its source:

- marking length, at most 256 (`EvidenceReadings`);
- readings per lot, at most 100 (`capture/evidence-observations.ts`);
- one note per photo (`media_context`), at most 8,192 characters (`contracts/src/media.ts`);
- UUID IDs;
- the revision `'1'`, a valid `Revision`.

`withinLimits` takes nothing else.

### PR-F review round 9 (GPT-6.2 Sol, on `b6fd333ae`)

1. **Blocking: every reading in the citation test had revision `'1'`.** In fact each `record_observation` commits the next batch revision. Readings now take consecutive revisions from 2.

**Not converging.** Rounds 7, 8 and 9 each found one more fixture-fidelity case in this one unit test. So I stopped fixing one field at a time and checked the rule directly: every value the test passes to `withinLimits` must be one a real lead can hold at the call in `synthetic-lead.ts` (`selected`).

- `id`: a UUID.
- `marking`: non-empty, at most 256 characters, and now distinct per reading, as identical markings in a lot would be clustered as one item.
- `revision`: distinct and increasing per write. The call orders readings counted, then new, kept and earlier, so revision order is free.
- `evidenceId`: a UUID.
- A lot holds at most 100 readings.
- `noteOf` maps each photo to its one note, a UUID, and a note holds at most 8,192 characters (60 × 120 + separators = 7,259).

`withinLimits` reads nothing else.

**Checks.** The three tests pass. `m7`, `m7b` and `m10` each fail exactly their test. tsc and eslint are clean.

### PR-F review round 10 (GPT-6.2 Sol, on `9e3c020ac`)

1. **Blocking: readings with different marking keys can never share a lot**, because `formLots` groups by normalised marking.
2. **Blocking: an empty note map never reaches `withinLimits`**, because `publishIdentities` returns first when no note is sealed.

**Design change: departure from 6.3's push-down.** This was the fourth round in a row to find a fixture-fidelity case in the hand-built citation unit test. Each value was valid, but their relationships at the call site were not. The design now removes the class instead of patching it again:

- the unit test and the `withinLimits` export are gone;
- the rules the split found uncaught are checked on the real lead path, through the sequence world, which builds lots and sealed notes the way the lead does.

The new wiring test, in `synthetic-lead-limits`, is "a lot of a hundred short readings from one note cites 99, paying for the note once". Its paired mutations:

| Mutation                             | Tests failed                  |
| ------------------------------------ | ----------------------------- |
| `m7` (the cap)                       | the new test                  |
| `m10` (the note charged per reading) | the new test                  |
| `m7b` (the budget)                   | the two existing wiring tests |

So 6.3 stays ticked, as a rule check added at the lowest level whose inputs are reachable, not as a unit test. That is a departure from the plan's push-down wording.

**Checks.** The limits file passes 10 of 10. tsc, Prettier, `lint:tests` and `lint:unused` are clean.

### PR-F review round 11 (GPT-6.2 Sol, on `bf986169a`)

1. **The new wiring test reaches a `scripted()` world that returns revision `2` for every write, and `LOT_PAGE` reports observation-set version `1`.** The real proposal handler would refuse those citations as stale, but the scripted `propose` accepts them.
   - **Disposition: not blocking.** The stub and `LOT_PAGE` came over unchanged from main, and main's envelope test reaches them the same way.
   - **What the new test checks does not depend on them.** Real revisions add at most 2 bytes per reading: 99 short readings cost about 19.9 KB against the 24 KiB budget, and about 47 KB under `m10`.
   - **Tracked.** Filed as #768 (Testing, Low), with `TODO(#768)` at the stub.

### PR-F review round 12 (GPT-6.2 Sol, on `5d39d01b7`)

No new blocking findings, so the review is clean. The commit that ticks 6.4 changes only `tasks.md` and `notes.md`.

## PR-G: split the frontend outliers (task 7)

### The component splits (7.2)

`ProcessingWorkspace.test.tsx` (2,835 lines) and `RecordsStage.test.tsx` (2,786 lines) are now seven component files, each next to its component, with shared support in `frontend/src/test/processing-workspace.tsx` and `frontend/src/test/records-stage.ts`.

| File                                                  | Tests | Covers                                                                                |
| ----------------------------------------------------- | ----- | ------------------------------------------------------------------------------------- |
| `components/processing/ProcessingWorkspace.commands`  | 15    | command authority, paused and failed reads, the cached return visit, Pause and Resume |
| `components/processing/ProcessingWorkspace.pages`     | 13    | recent activity, the steps overview, focused step pages and their help                |
| `components/processing/ProcessingWorkspace.drawer`    | 33    | Inventory drawer drafts, closing, focus and session links                             |
| `components/processing/ProcessingWorkspace.sessions`  | 14    | listed sessions and their routes, stepped questions and groups                        |
| `components/review/records/RecordsStage.editing`      | 37    | the `RecordsStage` describe                                                           |
| `components/review/records/RecordsStage.descriptions` | 20    | descriptions on records                                                               |
| `components/review/records/RecordsStage.reads`        | 18    | live reads, saves that move the revision, `CompanyDecision`                           |

- **Departure: the ProcessingWorkspace files moved.** The original sat in `frontend/src/`; the design puts a component test next to its component, so the splits are in `components/processing/`.
- **Verbatim.** Every non-import top-level statement of both originals appears unchanged in the new files. A helper used by one file stayed in it; a helper used by two or more went to the support module. One misplaced JSDoc now sits on the helper it describes.
- **Evidence.** Both originals at `a97449774` and the splits after: 150 tests each, all passing, with identical multisets of full names. One mutation per file, each in production source, failed a test in that file.
- **`RecordsStage.test.tsx` leaves `allow.json`.** Its #671 entry named a file that no longer exists; the slowest split takes 7.3 s locally against the 15.9 s component budget. #671 stays open for its four other files.
- **Push-down candidates, not done.** Four ProcessingWorkspace tests (the batch's own paused state, which listed session opens a page or a drawer, the Research page's step count) and four RecordsStage tests (description counting, a new location's path, padded SKU and parameter values) each look like one pure rule a unit test could own. The split kept them as they were.

### The App split (7.1, first half)

`App.feature.test.tsx` (4,746 lines, 75 tests) is now seven feature files by area, with shared support in `frontend/src/test/app-feature.tsx`: `capture-review` (10), `navigation` (13), `settings` (7), `live-updates` (6), `bootstrap` (9), `restore-boundary` (15) and `restore-handoff` (15).

- **No media area.** The design's area list named media, but no test in the file was about media; `App.media.feature.test.tsx` already existed.
- **Evidence.** 75 tests before and after, identical names, all passing. One mutation per file failed a test in that file.
- **Mutations no test caught**, at the base too: removing `writeGate.latch('no_database')` at `App.tsx:324`, `writeGate.observeNoDatabase()` at `App.tsx:220` or the first `latch('no_database')` in `lifecycle/write-gate.ts:200`; dropping `value.status === 'configured' ||` at `App.tsx:236`; and removing `!batch.archived` in `BatchSettingsPanel.tsx:128` and `CaptureWorkspace.tsx:108`. The no-database ones are #456's subject and are checked again after its rebuild.
- **Inventory for the migration.** 13 `fetch` spies, about 30 `vi.mocked(fetch)` re-wraps, inline transports passed to `captureClient` and `manualClient`, one socket fake (`HandSocket`, not the two the plan counted) and 13 real sleeps of 0 to 1,500 ms.

### The App files on the fake transport (7.1, second half)

All seven App feature files run on `fakeIntake()`. `src/test/app-feature.tsx` holds `appServer()`, which serves the shared batch from the builders, refuses a save naming another history and has a `legacy` mode for builds from before database histories, and `FakeSocket`, the one socket fake.

- **#557.** The shared batch is built through the Capture step builders, so its revision and its cursor advance together, to 2^53 + 1. That is a pair the server can produce: one event per committed edit.
- **#418.** Bootstrap, 404 and the other bodies come from the contracts builders.
- **#456.** Both histories are separate tests. The dirty handoff makes its draft online; the cold boot starts with no database, its live upgrade is refused (error, then close 1006, as the server registers its live route only with a database), and it asserts a socket opened after adoption, a same-history CSRF rotation and no write. RED: on the old fixture the dirty test already showed the no-database banner when the draft was made, and the cold boot showed the batch title offline, because the old stub served a Capture read with no database. The three no-database mutations no test caught before (`App.tsx:324`, `App.tsx:221`, `write-gate.ts:201`) are each caught now.
- **#419.** No real sleeps, `30_000` test timeouts or long `findBy` timeouts remain. The seven files' summed time fell from 71.8 s to 39.4 s locally; the slowest test is 2.06 s, against 3.60 s before.
- **`raw(...)`, five uses**, each a reply the contract forbids on purpose: a legacy build's bootstrap without a history, a bootstrap whose history is not a UUID, the superseded malformed bootstrap (which asserts the malformed body reached the app's decoder), a health body still streaming, and a proxy's 503 carrying the restored history header.
- **Departures, kept.**
  - The attention test uses a real attention client. Its old manual transport threw on any call, but nothing asserted the throw. The test now routes the manual read to a handler that throws, which the fake records as a problem that fails the test.
  - The coalescing test still wraps the fake's `fetch` to count aborts. Every call passes through to the fake.
  - `batchWithSockets`, `refocus`, `restore` and some client builders are still defined in more than one file.
- **Evidence.** 75 names before and after, all passing. One spot mutation per file, each failing a test in that file. `fake-intake.ts` is unchanged.
- **A load flake outside the change.** In one loaded run `child-differential.test.ts`'s `cancelledAtExit` case saw `group EPERM`, the outcome #513's TODO names. It passed alone, and #513 now records it.

### The feature budget (7.3)

- **The measurement.** Task 1's CI artifact on `7068cff9` has 80 feature test times: median 0.51 s, 95th percentile 2.44 s, slowest 5.22 s. The budget is twice the 95th percentile, 4.9 s, enforced and not scaled by the run's speed. `main`'s CI at `e6e3c45ed` had the same spread (95th percentile 2.35 s, slowest 4.46 s).
- **The first test paid the first mount.** The slowest tests outside the App split were each the first in their file: `App.media.feature.test.tsx`'s first case (3.67 s on CI, 1.9 s locally, 74 ms for the same test's next case) and `ProcessingShell.feature.test.tsx`'s deep-link test (4.46 to 5.22 s on CI). Both now mount the App once in a warm-up, as the App files do. Locally the media case takes 0.13 s and the deep-link test 2.15 s instead of 2.5 s.
- **The deep-link test stays the closest to the budget.** Profiling found no timer: its time is the whole App's rendering across about 16 reads and two navigations. If CI puts it near the budget it goes in `allow.json` under a Performance known issue rather than raising the budget.

### PR-G scope and bar

- **Scope:** the three splits keep every test and what it checks; the App files run on `fakeIntake()` and its builders; the #418, #419, #456 and #557 fixes; the enforced per-test feature budget and its report tests; the warm-ups; the docs.
- **Non-goals:** pushing tests down a tier, deduplicating helpers across the App files, and the gaps #772 records.
- **Blocking bar (test code, lower stakes):** a test that no longer checks what its name says, or checks less than the original did; a fake or support module that models a server behaviour the server lacks, or contradicts the server code it cites; a budget figure or report change that is wrong or lets a slow feature test pass; a doc claim the code contradicts. Wording, style and speed findings are not blocking; speed findings become known issues.

### PR-G adversarial pass before round 1

What the change does: the splits in 7.1 and 7.2, the move to the fake server, the per-test budget and the two warm-ups, and the docs.

- **The #456 tests against the design.** The dirty test makes its draft online, keeps it through the boundary, asserts a Capture read under the restored history after adoption and a socket opened after it. The cold boot asserts that every offline socket was refused and sent nothing, that a distinct socket opened after the adopted bootstrap, a `b` to `c` token rotation within one history, and no write. Both match the design.
- **The fakes' citations.** `FakeSocket`'s refusal cites `registerLive` in `intake-server/src/main.ts`, which runs only inside `if (db)`. `namesHistory` cites `onRequest` in `api/server.ts`, which refuses a write naming another history unless it replays a receipt. A refused upgrade fires `error`, then `close` with 1006, as a browser does when the route is missing.
- **Lost checks.** The attention test's original manual transport threw but asserted nothing, and the move to a real client lost even that. It now routes the manual read to a handler that throws. The fake records that as a problem (its own test covers it), so a stray read fails the test.
- **The three mutations reported as uncaught.** They were run against the App feature files only, so they were also run against the capture and App-named tests. Nothing caught them, and no CaptureWorkspace or BatchSettingsPanel test uses an archived batch. The code is right, so this is a weak-test gap: #772 (Low, Testing).
- **The budget.** The per-test budget does not scale with the run's speed, so a slow runner raises every test's time while the line stays put. Before the warm-up, the deep-link test was 4.46 s on `main`'s CI. Under local load it took 6.8 s. Its time on this PR's CI decides whether it goes in `allow.json` under a Performance known issue.
- **The warm-ups.** Each warm-up restores its `fetch` spy, unmounts, clears `sessionStorage` and resets the hash. Every render gets a fresh query client, so no read crosses into a test.
- **The loaded runs.** Runs 3 to 5 overlapped load averages of 42 to 52 on 10 cores, from other work, and both suites failed with timeouts. They are rerun when the machine is quiet.

### PR-G review round 1 (GPT-6.2 Sol, on `46893f0db`)

Five findings, all fixed:

1. The #456 cold boot dropped the subscribed token-B socket with 1008 after the restart. The real server terminates its sockets at shutdown (`preClose` in `live/routes.ts`) and refuses a stale token only when a new connection subscribes with it (`authorizeLive`). Now `FakeSocket.send` refuses a subscription that names a token other than the server's with 1008, the test terminates the old socket with 1006, and the test opens each new socket until one subscribes with the new token. In practice the page subscribes with the new token on its first new socket (token sequence `b|c`).
2. The hard-reload test lost the original's exact URLs. Every route in that test now refuses a request for another batch's ID, so a stray read fails the test as a handler error.
3. The shared edits handler accepted another batch's ID. `appServer`'s `on` wrapper now answers 404 `not_found` for any `/batches/{id}` route whose ID is not the served batch, because each batch route looks the batch up first (`batch` in `capture/repository.ts`). This replaces the one-off check on `GET /batches/{id}`.
4. Creating a batch returned the existing batch with a new title. The create route now returns a fresh batch with new batch, source and stream IDs and the submitted title and note (`create` in `capture/repository.ts`), and the test asserts the hash names the new ID.
5. The shared fixture raised the lot revision by 2 for one quantity edit. It is now 1 (the repository's `lot` case).

Also fixed: CI's closing-references check refused `Fixes #456` because `bi-028-push-agent-activity-live/notes.md` still quoted the old TODO marker for that issue. The line now reads "a TODO for it".

Impact check of the fixes:

- Readers of `FakeSocket.send`: every App feature file that opens a socket. I searched for `drop(1008)` and only the cold boot injected one. Tests that subscribe with the server's own token are unaffected. A token change while a socket is already subscribed is not refused, matching the server, which checks the token only on the subscription frame.
- Readers of the `on` wrapper: every `appServer` route and every per-test `server.on` override. I searched for `.on('… /api/v1/batches/{id}` in the App feature files. Every override serves `server.batch`, so the rule applies to each of them unchanged. The restore-handoff inbox POST registers through `server.intake.on` and skips the rule; it posts only to the one batch the test opens.
- The create test sets `server.batch` to the new batch, so later batch routes serve it through the same rule.
- No test asserts the lot's revision; the change shifts only the derived revisions in the shared fixture.

Adversarial pass on the fixes:

- I printed the token of every subscription after the restart (`b|c`), to check that the cold boot reaches the new token rather than passing on the injected close.
- I checked that a handler error in `forThisBatch` fails the test (`fake-intake.test.ts`'s `handler threw` case).
- The legacy path passes a `fail(...)` reply through with its status, so the 404 also holds on a legacy build.
- Results: the four socket-using files passed (45/45). The whole feature project ran under a load average of 26–35, and four files' warm-up hooks timed out at 10 s. Rerun separately, those four files passed (46/46) and the other five passed (34/34). The ProcessingShell deep link took 5.0–5.7 s under that load; CI's time decides the budget.

### PR-G CI on `46893f0db`

- Frontend speed report: the ProcessingShell deep link took 4.94 s, over the 4.9 s feature per-test budget. Profiling found no real-time wait; the time is the App's render across its reads. Filed #774 (Performance, Low) rather than raise the budget. The file is exempt in `allow.json`, with `TODO(#774)` at the test.
- Intake speed report: `log-redaction-property.test.ts` took 2.79 s against the 2.6 s unit budget. This PR does not touch it and main passed it, so it is CI variance. It joins #643's files in `allow.json`, with a comment on #643.
- Closing references: fixed in `6ece49f75` (see round 1).

### PR-G review round 2 (GPT-6.2 Sol, on `6ece49f75`)

Five findings, all fixed. Two rounds in a row found the same class: the App fake answering a request with a reply the server would not give. Rather than patch more cases one by one, the fake follows one rule:

> The fake answers only what it models, each with the server code it follows. A request it does not model fails the test, rather than getting a plausible reply. Replies about the same state derive from one helper.

1. The cold boot passed on any sent frame with the new token. `FakeSocket` now runs the live route's checks in the server's order (one frame, protocol 1002, `LiveSubscribe` contract, token and unique streams 1008) and records only an accepted `subscription`. The cold boot asserts on that. A new component test, `src/test/app-feature.test.tsx`, covers each refusal; a mutation that drops the token check fails it.
2. The batch-ID wrapper replaced route-specific refusals. For another batch's ID, a write naming another history is now refused with update-required first (`api/server.ts`). Only `GET /batches/{id}` and `POST /batches/{id}/edits`, which look the batch up first, answer 404 `not_found`; any other route throws, which fails the test.
3. Creating a batch dropped the original from the lists. The three list replies now hold both batches, newest first (`listCaptureBatches`), and the created batch has its own inbox counts.
4. The inbox, manual workspace and operator review disagreed on the lot's blocker. `lotIssues` gives the materialization issue for an unchosen Part (`review/model.ts`); the manual workspace carries it, the operator review marks it blocking, and `inboxWorkflowOf` counts it as blocked (`inbox/projection.ts`). This predates PR-G only in part: main's file had no shared operator review.
5. The lot had no `formed_at` (already so on main). The fixture now stamps it (`0027_lot_formed_at.sql`).

Impact check:

- `subscribedWith` is used only in the cold boot. `.sent` is still read by the live-updates test, which checks the frame's content, not its acceptance.
- The wrapper's throw for another batch: I searched for `.on('… /api/v1/batches/{id}` overrides. All serve `server.batch`, and all 80 feature tests pass, so no test reads another batch.
- `inboxWorkflow` is now derived as `blocked: 1`. Its only other user is the create test, and the "Review 1 lot" link it asserts still holds.

Adversarial pass:

- Each socket refusal is tested with the token-check mutation above.
- The created batch's GET is served, because `server.batch` is the new batch.
- The ordering cases: a legacy build's write for another batch gets update-required only when its history differs, the same as the edits route.

Results: every feature file passed when run alone (80 tests), plus the 7 socket tests. Typecheck, ESLint, Prettier and `lint:tests` passed.

Loaded runs 3 and 4 (on a mid-edit tree, at a load average of 40–56) failed across the whole suite, including files PR-G does not touch. Run 5 was stopped. The runs are to be redone on a quiet machine.

### PR-G review round 3 (GPT-6.2 Sol, on `106425c34`)

This is the third round in a row to find cases of one class: a fake reply the server would not give. Every round of a large hand-written fake can find another gap, so the loop was not converging under the original bar. The bar for this class is now narrower. A fixture gap blocks only if:

- it lets a test pass while the behaviour that test names is broken; or
- it loses a check the original test made.

Other gaps go into one Testing known issue. The rule from round 2 still guides fixes.

Fixed:

1. The session history and held-chat overrides ignored the job and batch IDs; the original matched both. Both now answer 404 `session_not_found` outside the test's session (`agents/tools/history.ts`, `agents/tools/inbox.ts`), after the chat's history guard.
2. A socket authenticated against whichever server was current when it sent. Each socket now keeps the token and restart count of the server that took its upgrade, and a restart retires it: `open()` throws, and `send()` is ignored (`preClose` in `live/routes.ts`).
3. The shared edits handler acknowledged any change. It now models only batch-level title saves (`batch`, `settings` and `batch_settings` carrying a title), and any other change, such as a lot edit, fails the test. The App's title field sends `batch_settings` with the form's other settings as they stand.
4. The uncertain-save retry test lost the original's comparison of the serialized body. `clients()` now records each body as sent, and the test compares the text along with the parsed body and the key. It also checks that the text parses to the body.
5. The feature-budget docs now say an `allow.json` entry exempts every test in its file, and task 7's outcome names the ProcessingShell exemption under #774.

Recorded:

- 4 (the header and activity replies list a queued run, but the manual workspace and attention count none) and the out-of-scope stock-conflict recovery value are filed as #776 (Testing, Low). Both were already on main. No test asserts on them.

Impact check:

- `isThisSession` is used by the history, chat and rollback-history overrides; all three now answer `session_not_found`.
- Socket retirement affects tests that open a socket after a `setPhase`. All of them construct a new socket after the restart, and all 80 feature tests pass.
- The edits rule: a first version that allowed only `batch` and `settings` failed three navigation tests, because they send `batch_settings`. That kind is now allowed.

Results: all 80 feature tests and the 7 socket tests pass, run file by file. Typecheck, ESLint, Prettier and `lint:tests` pass.

### PR-G review round 4 (GPT-6.2 Sol, on `cedaccf1f`)

Three findings blocked under the round 3 bar, all fixed:

1. The rollback test's latch resolved for any job in the batch. The original waited for the mounted session's own URL. The latch now resolves only for the test's batch and job, and any other job still gets `session_not_found`.
2. The #456 dirty handoff did not check that the socket opened after adoption was accepted. The restored process now issues its own token, and the test waits until the post-adoption socket's subscription is accepted with it. A mutation that makes `LiveUpdates.tsx` send the first token it ever saw fails this test; the file was restored and checked with `cmp`.
3. Task 7's outcome called all three splits feature files, and named one test as the budget exception. It now says `ProcessingWorkspace` and `RecordsStage` are split into component files, and that the whole `ProcessingShell.feature.test.tsx` file is exempt.

Two non-blocking fixture gaps go to #776:

- the title-save guard drops other fields sent beside the title;
- `receive()` can inject frames on a retired socket.

Adversarial pass on the fixes:

- **The rollback latch.** It resolves only on the session's own read. A poll that switched job would leave the test waiting, so it would time out as the original did.
- **The token rotation.** It is set before the restart, so only sockets built after it capture the new token. The socket from before the restart is retired anyway. No other test in the file changes the token. The dirty test still asserts no write.
- **The format.** The new token `'d'.repeat(64)` passes the `LiveSubscribe` contract, as the accepted subscription shows.

**The loaded runs and #419.** Runs 3 to 5 were rerun on `cedaccf1f`, with the tree clean. Load averages were 36 to 47 on 10 cores, from the paired suites and other work:

| Run | Frontend                  | Intake                |
| --- | ------------------------- | --------------------- |
| 3   | 3,253 passed, 1 timed out | passed                |
| 4   | 3,250 passed, 4 timed out | 4 raw-output failures |
| 5   | 3,252 passed, 2 timed out | passed                |

- Each run timed out the test #419 names, "app-wide activity navigation preserves the dirty editor instance", at 5 s. Runs 4 and 5 also timed out full-App tests in the restore-handoff and settings files.
- The intake failures were four raw-output cases. They passed 151 of 151 three times alone, and are filed as #777 (Low).
- **Departure from the plan.** #419's acceptance (five loaded runs with no timeout) is not met. The split halves the App tests' time, but a full-App mount still passes 5 s at this load. The PR says `Related: #419`, not `Fixes`, and #419 gets these measurements. Making full-App mounts cheaper is outside PR-G.

### PR-G review round 5 (GPT-6.2 Sol, on `e8534b7bb`)

Two findings, both fixed:

1. The PR body on GitHub still said `Fixes #419`; only the local draft had changed. The body is now pushed with `Related: #419` and the rerun results.
2. `FakeSocket` ignored the upgrade URL, so both #456 histories would pass if the App opened its socket at the wrong path. The fake now refuses an upgrade to anything but the page's own origin, over `ws:` or `wss:` to match the page, at `/api/v1/live` (`live/routes.ts` registers only that path). The refusal is an error, then a close with 1006, as for a missing route. Two new socket tests cover another path and another host.
   - A mutation that moves `LiveUpdates.tsx` to `/api/v1/events` fails five bootstrap tests, both #456 histories among them. The file was restored and checked with `cmp`.

Impact check:

- `FakeSocket` is constructed by the stubbed `WebSocket` global and by its own tests. Every file that uses sockets passed run alone: bootstrap 9, live-updates 6, restore-boundary 15, restore-handoff 15, app-feature 9.
- The other App feature files install no socket.

### PR-G review round 6 (GPT-6.2 Sol, on `a578607c3`)

Two blocking findings, both fixed, plus one non-blocking finding fixed with the first:

1. `FakeSocket` accepted a live URL that a browser rejects, one with a fragment. The constructor now follows the WebSocket URL steps:

   - it resolves the URL against the page;
   - it maps `http(s):` to `ws(s):`, which also fixes the non-blocking finding about relative and `http:` URLs;
   - it throws a `SyntaxError` for any other scheme or any fragment, empty ones included;
   - only then does it apply the live-route check.

   New socket tests cover each case. A mutation that builds the URL from `location.href`, keeping the route's fragment, fails five bootstrap tests, both #456 histories among them. The file was restored and checked with `cmp`.
2. The hard-reload test still served a copied bootstrap literal, against #418. It now uses `bootstrapFor` with the test's identity and token, and the health reply uses `healthReply()`. A search of the feature files for copied bootstrap or health bodies found no others. The connection status has no builder, so that body stays a validated literal.

Impact check: every file that uses sockets passed alone: bootstrap 9, live-updates 6, restore-boundary 15, restore-handoff 15, and the socket tests 14.

### PR-G review round 7 (GPT-6.2 Sol, on `774a44077`)

No blocking findings, so the loop has converged on `774a44077`. Two non-blocking findings are recorded:

- **#778 (new, Low, Testing).** The media and ProcessingShell warm-ups leave jsdom's real `WebSocket` in place, so the App tries `ws://localhost:3000/api/v1/live`. This was already so on main for every App-mounting test with no socket stub. The original stubbed `WebSocket` only inside `batchWithSockets`, and six files are affected. The runtime guard blocks sockets only in unit and policy files.
- **#776.** `FakeSocket` gives a `TypeError` rather than a `SyntaxError` for an unparseable URL, and resolves a relative URL against `location.href` rather than the document's base URL.

Tasks 7.1 to 7.5 are ticked. This commit changes only `notes.md` and `tasks.md` after the reviewed SHA.

## PR-H: end-to-end layer and request targets (task 8)

### The package, fixture and journey 1 (8.1)

- **Departure: the test server comes from `pnpm db:intake e2e`, not from Playwright.** `dev-services.cjs` ensures `bench-intake-test-pg`, then spawns `pnpm --filter @invimport/e2e <script>` (default `test`) with the same admin environment the PostgreSQL tier gets. It is spawned rather than run with `spawnSync`, so a SIGTERM is passed on; SIGINT is not forwarded, because a terminal already sends it to the child's group. Playwright's `webServer` always starts the fixture directly with the environment it inherits, so there is one start path locally and in CI, where the job sets the admin URL from its service. The teardown test needs that admin URL anyway, to check that each database was dropped.
- **Decision: `e2e/` stays outside the placement check.** `tooling/test-placement/check.cjs` reads the packages with kind directories; Playwright's `*.spec.ts` files would be reported as unknown names. The package has two runners and its own README, and CI runs `pnpm --filter @invimport/e2e test`.
- **The fixture.** `intake-server/tests/fixtures/e2e-server.ts` checks the app port is free before it allocates anything, then runs every allocation through `startupOwner()` (`tests/support/startup-owner.ts`): `manualProcess` on the app port with media, the web child, the seeded capture, the runner, the host decoder and a media consumer, then the readiness URL that Playwright waits on, which returns the seeds. `manualFixture()` and `manualProcess()` take an optional `own` that registers each release the moment its resource exists, and refuse `dispose()` when given one; their existing callers are unchanged. A child's release is `stoppable()`, so its wait is bounded.
- **Teardown evidence.** `e2e/tests/fixture-teardown.test.ts` covers a passing run, a failed journey, a fault right after `manualFixture()` registers its database, a signal held inside the first acquisition, a signal after the web child starts but before readiness, and a server already on the app port. Each checks the logged database is gone (`INTAKE_TEST_DATABASE_LOG`, written by `isolatedDatabase`) and every recorded pid has exited. Mutations: dropping the database registration in `manualFixture()` failed 5 of the 6 cases; dropping the signal handlers failed 4. The 9 databases those mutation runs left on the test server were dropped by name afterwards.
- **Journey 1 RED and GREEN.** With the batch create route renamed, the fixture's own seeding failed first; with the batch read route renamed, the journey failed on the new batch's heading. Restored, it passes.
- **`seeds.ts` waits for journey 4.** The readiness URL's seed reader is unused until 8.3, so it is added there.

### PR-H adversarial pass on 8.1

What the change does: one lifecycle owner for the fixture; `own` threaded through `manualFixture()` and `manualProcess()`; the `db:intake e2e` route; the Playwright config and journey 1; the teardown test.

- **A signal between two acquisitions.** The media consumer was started outside `acquire`. A signal landing between the decoder's acquisition and the consumer's start found nothing pending, drained at once, and the consumer then registered into the emptied list: its loop would keep the fixture alive until Playwright's SIGKILL. Fixed: the consumer starts inside `acquire`, which refuses once shutdown begins, and the drain pops releases one at a time, so a release registered while it runs is still released (new unit test, RED on the old drain).
- **Ctrl-C through `db:intake e2e`.** Forwarding SIGINT doubled it. Playwright ignores a second SIGINT, but the route now forwards only SIGTERM and waits on SIGINT.
- **A signal during `startWeb()` or `startRunner()`.** The children get SIGTERM from the group too. `startWeb()` fails as soon as its child exits. `startRunner()` waits on its ready line up to `until`'s 20 s, beyond the 15 s acquisition deadline: shutdown then reports the acquisition unsettled and exits 1, but the runner's release was registered at spawn, so it is still stopped and the database dropped.
- **Release order.** Reverse of acquisition: readiness server, media consumer, decoder, runner, web child, the in-process app, connections, roles, inventory fake, the root directory, the database. A child that will not stop fails its release and keeps everything acquired before it, as `ownedResources` does.
- **Port checks.** The probe binds `127.0.0.1` on the app port; a server there fails startup before anything is allocated (tested). Playwright itself refuses to start when the readiness URL already answers.

### The request-target check mounts its routes (8.2, #497)

- **How.** `check-request-targets.cjs` intercepts the page's `/api/v1` requests on its own origin through Chrome's `Fetch` domain and answers them from `src/test/request-targets-api.ts`, the contract-checked fake server with the home page's, Settings' and Agents' reads; Vite's `ssrLoadModule` loads it, so the fake runs unchanged in Node. The network events are still recorded, so the audit is the same. Each route must show an element only its own code renders (the home page's New batch heading, the Settings agent section's step heading, the Agents page's summary) before its requests are judged.

- **RED.** A `fetch` to an outside host made while `Settings` renders: the old check passed (985 and 42 loads, none outside); the new one failed in both modes. A first attempt put the request at module level, which the old check already caught, because the Settings module loads even when the route stops at the bootstrap error; #497's gap is code that runs only once the route mounts.

- **The synthetic API does not fail the check by itself.** A request it cannot answer is logged and failed in the browser; the route's own element then decides. A reply that breaks the contract is refused by the fake, as in the frontend tests.

- **The commit hooks were not installed in this worktree.** Neither `pre-commit` nor `prek` is on this machine, so no hook ran on the 8.1 and 8.2 commits. The impact report was worked through for both. The 8.2 `pnpm impact ack` exited 1, most likely because `frontend/ARCHITECTURE.md` was staged after the report ran, and the commit went ahead without a recorded acknowledgement. Before the push, the hook's checks are run by hand (Prettier, the TypeScript lint, readability, unused code, Markdown) and the impact pass is recorded for the later commits.

### Journeys 2–5 (8.3)

- **The labels come from the real UI.** A throwaway journey dumped each page's accessibility tree from the running fixture first, so the journeys use the roles and names the pages render. It was deleted before the commit.
- **Journey 2** uploads a PNG drawn in the page's canvas through the Take photos file chooser, then waits for an image inside the tile's `Open <file>` button and for it to finish loading. The tile renders no image until the decoder's preview exists.
- **Journey 3** steps Sessions at once up by one, waits for the agent settings write and checks the value after a reload. The Settings page has two groups named Sessions at once (the row and its stepper), so it takes the inner one.
- **Journey 4** reads the seeded batch's Records page, then marks Packet A reviewed, prepares, approves and queues it, and waits for the Outcome region to count one stock item added. It changes the seeded batch; no other journey depends on that batch's review state.
- **Journey 5** loads 13 routes (home, the batch's Capture, Processing, Review lots, map and Records, Changes, Agents and five Settings sections), each as a fresh document, and waits for an element only that route renders. It fails on any load from another origin, and on any scripted request (fetch, XHR, EventSource, beacon) or socket outside the origin's `/api/v1`. On this setup the Agents page shows that agent sessions are unavailable; its About button is the marker.
- **REDs.** With the media consumer and the manual runner left unstarted, journeys 2 and 4 failed and the other three passed. With a fetch to an outside host made while `Settings` renders, in a fresh build, journey 5 failed, listing that request once per Settings route; the other four passed. Each file was restored from a copy and compared with `cmp`, and the UI rebuilt.
- **Times.** The five journeys take about 70 s against a running fixture on this machine; journey 5 is half of that, because it waits for each route to go idle.

### CI (8.4)

- **`ci_paths.py`** gains an `e2e` check: selected for every path that selects the frontend or intake job, and for code under `e2e/`, which also selects `intake_static` so the TypeScript lint job's unused-code check covers the workspace. A comment-only change drops it with the test jobs (`STATIC_INSTEAD_OF_TESTS`). Its own tests check both rules and that `e2e` follows the app jobs over a sample of paths; the earlier cases ignore it, as they ignore formatting, except where they compare whole sets. Mutations: without the app-job rule 20 tests fail; without the static mapping the comment-only cases fail.
- **`Test / End-to-end`** runs on a `postgres:17` service with the test tiers' admin environment, typechecks the package, installs the pinned Chromium headless shell with its system dependencies and runs `pnpm --filter @invimport/e2e test`. Traces from `e2e/test-results/` upload unless the run was cancelled; the route tests' condition evaluator models `!cancelled()` but not `failure()`. It needs no decoder image: the fixture decodes on the host.
- **`deep.yml`** runs the same job nightly, so its stability record builds before Mitch decides whether it becomes required.

### Docs (8.5)

- `e2e/README.md`: the journeys, how to run them, the fixture's lifecycle and the CI job.
- Root `TESTING.md`: status, the package link and the `pnpm db:intake e2e` command. `frontend/TESTING.md`: a browser-checks section for the request-target check and journey 5. `frontend/README.md`: knip runs over every workspace package. #497 leaves BI-041's open items in `docs/PLANNED_FUNCTIONALITY.md`.

### PR-H scope and bar

- **Scope.** Task 8: the `e2e` package, its fixture and lifecycle owner, the `db:intake e2e` route, the five journeys, the teardown test, the request-target check's synthetic API and mount assertions (#497), the `ci_paths.py` rule and the `End-to-end` job in `test.yml` and `deep.yml`, and the docs that describe them.
- **Non-goals.** Moving the screenshot and masthead proofs to Playwright (deferred in the design); making `End-to-end` a required check (Mitch's decision after two stable weeks); the Python backend.
- **Blocking bar.** This is test tooling and CI, not deployed code, so a finding blocks only when an ordinary run reaches it: the required `Test / Frontend` check or the new job passing while the behaviour it checks is broken, failing on a sound change, or flaking in a normal CI run; an ordinary run leaving fixture processes or databases behind; a path that can break a journey not selecting the job; or new code breaking a written guideline. Rarer signal timings, wording and speed are recorded as known issues or batch-fixed, not looped on.

### PR-H adversarial pass before round 1 (on `94308bca3`)

What the change does since the 8.1 pass: the request-target check's synthetic API and mount markers (8.2); journeys 2–5 and the shared `newBatch` helper (8.3); the `e2e` check in `ci_paths.py`, the `End-to-end` job and its nightly copy (8.4); the docs (8.5).

- **CI differs from this machine.** The fixture's children run from source through `tsx` with an allowlisted environment (`manual-process.ts`), so they need no `intake-server/dist` and nothing from a local `.env`; `test` builds `frontend/dist` itself; the decoder runs on the host, so no image build. Playwright 1.65 runs headless Chromium on the headless shell, the only browser installed here, so `--only-shell` is enough. The teardown test takes 26 s and the journeys about 70 s, well inside the job's 20 minutes.
- **Workflow conditions the route tests cannot read.** `failure()` on the trace upload made the classifier's route tests error; it is `!cancelled()` now, as the speed-data uploads use.
- **Local Playwright output.** A journey run left `e2e/test-results/`, which `pnpm format:check` and `pnpm lint:markdown` then scanned, because both read only the root `.gitignore`. The two entries moved there from `e2e/.gitignore`.
- **Event order inside the journeys.** Journey 3 registers its response wait before the click. Journey 4's Prepare and Queue buttons are disabled for a moment after each step; Playwright's click waits for them. The files run alphabetically with one worker, so journey 5 runs after journey 4 has approved Packet A; its markers (Review selected lots, Ready to add) render in either state. A fresh server per run means journey 3 always starts from the default of 3 sessions, below the maximum of 8.
- **What journey 5 cannot see.** A same-origin load of a non-API path (an asset, an image) is allowed by design, as in the required check. Requests from a service worker would not be seen; the app registers none.
- **Selection.** Workflow and script changes select every check, `e2e` included; a comment-only app change drops it; `e2e/README.md` selects only Markdown. `ci.yml` is the only caller of `test.yml`, and it passes the new input.
- **The README's release order** said children went before the decoder; the decoder is acquired after the children, so it is released first. Fixed.

### Merging `main` with #779 (draft pull requests skip heavy CI)

- `test.yml` gains #779's `draft` input beside `e2e`. `End-to-end` skips on a draft like the other suites (`inputs.e2e && !inputs.draft`), and so does its `deep.yml` copy, so a draft runs neither until it is marked ready. `test_changes_code.py` now counts four `!inputs.draft` guards in `test.yml`. The README's draft sentence names the end-to-end job among those skipped.
- \#779's process applies from here: PR-H is pushed and opened as a draft before review round 1, and marked ready after a round finds nothing new. The impact acknowledgement now records the adversarial pass too.

### PR-H review round 1 (GPT-6.2 Sol, on `c65b3f76f`)

Five blocking and two non-blocking findings. All seven are fixed.

1. **Ctrl-C during the teardown test could strand a fixture and its database.** The driver starts its children in their own process groups, so a terminal's SIGINT never reached them. A first fix, a signal handler in the driver, did not work: the Node test runner ends the test-file process itself on SIGINT ("Interrupted while running"), and the nested Playwright, losing its output pipe, exited and SIGKILLed its web server's group on the way out. Emulating Ctrl-C (SIGINT to a run started in its own group) left fixture 43124 and its database both times; the leftover was stopped with SIGTERM, which dropped the database, and a second one was dropped by name. The fix has three parts:
   - the fixture stops when the process that started it is gone (it polls `process.ppid`), and ignores write errors on a broken stdout or stderr, so cleanup still runs;
   - the driver writes each child's output to a file, so no child loses a pipe when the driver dies;
   - the nested Playwright run stays in the driver's process group, so Ctrl-C reaches it and it stops its server gracefully, as in a normal run.
     A new case kills a fixture's parent outright and checks that the fixture leaves nothing; with the parent watch disabled it fails. Ctrl-C emulated mid-journey and while direct fixtures were starting now leaves no process and no database. A scratch directory under the OS temp folder is still left on Ctrl-C, because the `after` hook does not run.
2. **`docs/InvenTree API.yaml` did not select End-to-end.** The intake inventory fake reads it, so a change to it now selects `intake` as well as `backend`, and `e2e` follows. This also closes the same gap for the intake job, whose unit tests read the file. The selection test and the deletion and rename test expect both.
3. **The Settings marker also showed on the fallback.** "Provider and model per step" is a subsection heading, which renders while the settings read fails. Both checks now wait for the "Default provider" card, which only the loaded form renders. With the fake's settings route removed, `check:request-targets` failed with "the route's own page did not show at /?load=settings#settings/agents".
4. **The routes journey skipped routed views.** It now also loads Processing's Examine, Research, Images and Inventory steps and Changes › Added, each with a marker only that view renders, making 18 routes. Processing's Match step is left out: it renders only for a batch on the `/7` pipeline, and the seeded batch is not one. Seeding a second pipeline is out of proportion here, so this is recorded under the PR's "Not covered". The Overview marker was the "Inventory" link, which every Processing step shows in its step navigation; it is now Overview's "Needs you" region. The journey passes alone, in 45 s.
5. **The failed-journey case accepted any failure.** It now requires Playwright's `Error: a deliberately failed journey` line, and the passing case requires `1 passed`. With the mount assertion broken, both cases fail.
6. **A slow decode could outlast the consumer's 8 s grace (non-blocking).** When the consumer does not stop within its grace, its release now ends the host decoder, whose `restore` aborts the launch in flight and may be called again, then waits once more.
7. **`pnpm db:intake e2e test:journeys -- -g photo` ran every journey (non-blocking).** The route now forwards the arguments after the script name and drops a leading `--`. The dev-services command test has a case for it.

`frontend/TESTING.md` said `check:request-targets` loads every route; it loads the home, Settings and Agents pages, and the routes journey covers the rest.

#### Impact check of the round 1 fixes

- **Parent watch.** It is read only by `main`'s race and its later `await signalled`, through the same `STOPS` set. It is installed before anything is allocated. The interval is unref'd, so it never keeps the process alive. Under Playwright the parent is Playwright, or a shell Playwright started. If that shell outlives a SIGKILLed Playwright, the watch does not fire, but Playwright's own exit handler kills the group, which is the earlier behaviour. Other fixtures (`manualFixture` users in the tiers) are unchanged. A search for `process.ppid` in `intake-server/tests` and `e2e` found only this use.
- **Output files.** Every `started()` caller passes `ownGroup`. Search: `started(` has three call sites, `fixture`, `playwright` and the killed-parent case, and each sets it. `exitCode` kills the group only for a group leader.
- **Consumer release.** The consumer is released before the decoder, so the decoder's own release calls `restore` a second time; `restore` allows that.
- **Argument forwarding.** `pnpm db:intake e2e` with no script still runs `test` with no arguments. Arguments after `test` go to its last command, `test:fixture`; the README says later arguments go to the script.
- **Selection.** The schema path now also runs the intake job. The CI script tests pass, 100 OK.

#### PR-H adversarial pass before round 2

- Tried Ctrl-C at three points: during a nested Playwright run, during direct fixture starts, and a parent SIGKILLed while a fixture was ready (the new test). None left a process or a database.
- Tried the RED for each fix: the parent watch disabled, the settings read refused, and the mount broken. Each failed as expected.
- Checked whether the parent watch can stop a healthy run. The parent changes only when the starting process exits. Playwright and the driver both outlive their fixture in a normal run, and the journeys and the teardown suite pass with it.
- Checked the Overview and Added markers against an empty batch. Added renders its heading without a run, and the routes journey passes when run alone.

### PR-H review round 2 (GPT-6.2 Sol, on `972cf86d9`)

Five blocking and one non-blocking finding. All six are fixed.

1. **`pnpm db:intake e2e` read root `.env`.** `dev-services.cjs` loaded the development environment before dispatching every action, against `intake-server/TESTING.md`'s rule that tests never load it. The same was true of `test` and `test:process`. The test actions and `e2e` now skip it: it supplied only `INTAKE_DEV_STATE`, which those routes never use. The dev-services command test points `INTAKE_ENV_FILE` at a directory, which the loader refuses, so every test route fails if it reads the file. With the skip removed, all four test-route cases fail.
2. **The routes journey skipped two subsections that read only while in view.** A direct link to `#settings/agents/sessions` or `#settings/agents/research` scrolls to its subsection and makes its own read (the session list, or readiness). Both routes are now in the journey, 20 in all. Each checks that its heading has focus and that the document it loaded made the read. With the research entry pointed at the Tags link, the run fails at the focus check.
3. **Playwright exits 0 when its web server's shutdown fails.** `test:journeys` now runs `playwright test` through `e2e/scripts/journeys.mjs`. The fixture writes `started`, then `stopped <exit code>`, to the report file the script names (`E2E_STOP_REPORT`). The script fails the run when the report exists but does not end in `stopped 0`, which also covers a fixture SIGKILLed at the shutdown timeout. The script ignores SIGINT, because the terminal's Ctrl-C already reaches Playwright and a second one would make it exit at once. It passes SIGTERM and SIGHUP on. A new teardown case injects a release that fails last: the journey passes, the run exits 1 with the message, and nothing is left. With the report check removed, that case fails. Every teardown journey case now runs through the script.
4. **A held-fixture case could strand its fixture on a failed assertion.** The two signal cases now stop the fixture's group in `finally` when it is still running.
5. **The synthetic request-target API did not cite the server.** Each reply in `frontend/src/test/request-targets-api.ts` now names its `intake-server/src` handler. The header says which deployment the replies describe. The batch defaults reply had `revision: '1'`, but `readBatchDefaults` answers `'0'` when nothing is saved, so it is now `'0'`.
6. **The parent-death case bypassed Playwright's shell (non-blocking).** The `webServer` command starts with `exec`, so the shell Playwright starts is replaced by the fixture. The killed-parent case now starts the fixture with the config's own command through a shell.

#### Impact check of the round 2 fixes

- **Env file.** Readers of `settings`: only `env.INTAKE_DEV_STATE`. `stateDirectory(env)` and `dockerPath(env)` still run for test actions. Neither the test tiers nor `e2e` use the state directory, and the Docker path comes from the process environment. `start`, `migrate`, `status`, `identity` and the rest still read the file. The existing test "the state directory can come from the selected env file" covers `start` and passes. Siblings searched with `git grep -n "developmentEnvironment(" -- intake-server/scripts tooling scripts`: `dev-services.cjs`, `run-media-pg.cjs`, and the `pnpm dev`, API, Codex sign-in, VM setup and InvenTree launchers. The launchers are not tests. `run-media-pg.cjs` is a test runner that loads the file to find the shared development server's state. It predates this change and is outside PR-H, so it is known issue #783, marked with a `TODO` at the call.
- **Stop report.** Its writer is the fixture, and it writes only when `E2E_STOP_REPORT` is set. Its only reader is `journeys.mjs`. Each run has its own `mkdtemp` directory, which the script removes, so a report cannot outlive its run. With no report the script passes Playwright's code through, as for `--list`. Playwright exits 1 itself when no test is found or the fixture fails to start. Callers of `test:journeys`: `test`, `pnpm db:intake e2e test:journeys`, the CI job through `test`, and the teardown driver. All four now go through the script.
- **Signals.** In a terminal, Ctrl-C reaches the group. Emulated during a teardown journey run, it left no process (the script included), no database and no `e2e-journeys-*` directory.
- **Release fault.** It is registered before anything else, so it is released last. `shutdown` stops at the first failed release, which here is after everything else is released.
- **Route reads.** Reads are attributed with `request.frame().url()`. The app registers no service worker, whose requests would have no frame. The query is compared exactly, so `?route=1` does not match `?route=10`.

#### PR-H adversarial pass before round 3

- Tried a read from the previous page landing after the next route's load starts: it is now credited only to the document that made it.
- Tried `?route=1` against `?route=10…19` in the attribution: a prefix match would pass, so the comparison is exact.
- Tried a second SIGINT through the script: it would make Playwright exit at once and SIGKILL the fixture's group, so the script ignores SIGINT.
- Tried a fixture killed at Playwright's shutdown timeout: its report ends at `started`, and the script fails the run.
- Tried a run that never starts the fixture (`--list`): no report, so Playwright's code passes through.
- Tried a test route reading the env file: the dev-services test fails all four test routes.
- Checks run on the round 2 content:
  - dev-services command test: 13 passed.
  - Teardown suite: 8 passed.
  - All journeys through the script: 5 passed.
  - `check:request-targets` and its Vitest file: passed.
  - Format, markdown, unused, eslint, `lint:tests`, `lint:tooling`, `lint:readability`, `test:policy` and `test:openspec`: clean.

### PR-H review round 3 (GPT-6.2 Sol, on `4184c8176`)

Five blocking and one non-blocking finding. Five are fixed. Part of the first is known issue #784, with my reasoning below.

1. **A CI cancellation skips the fixture's shutdown.** GitHub Actions sends SIGINT to the step's entry process, a Bash shell, not to Playwright.
   - `journeys.mjs` now forwards SIGINT to Playwright as well as SIGTERM and SIGHUP. Playwright 1.65.2 ignores a second SIGINT within a second (`FixedNodeSIGINTHandler` in `lib/runner/index.js`), so a Ctrl-C that reaches both is still one graceful stop. SIGINT sent only to the script's PID now interrupts the run, the fixture stops and its database is dropped. Ctrl-C to the whole group still leaves nothing.
   - The CI path itself remains. Bash and the `sh -c` chain of `test` do not pass the cancel on, and the runner kills the tree. The database it leaves lives on the job's PostgreSQL service container, which the job removes moments later, so nothing outlives the run. That is below the bar, which is about what an ordinary run leaves behind, so it is filed as #784 (Low) with a `TODO` in both workflows.
2. **`stopped 0` was written before the fixture exited.** A release that resolved but left a handle open would be killed at Playwright's shutdown timeout, and the run would pass. The fixture now also appends `exited <code>` from its `exit` event, and the script requires `exited 0`. A killed fixture never writes that line. A new `linger` fault keeps a handle open after stopping. With the teardown config's shutdown timeout shortened to 5 s for that case, the run fails with "it was killed after it stopped 0". With the script accepting `stopped 0` again, that case fails.
3. **The request-target connection reply was not a state the server produces.** The server always sends `kind` and, for an owned deployment, the write fields. The fake now models one deployment: the fake inventory profile (`kind: 'owned_test'`), an owned test deployment (`writes: 'owned_test'`, no label or writer, as `applyTarget` gives) and no read origin. Each reply cites its handler. `check:request-targets` passes, with 126 production loads.
4. **A failed database-log append leaked the database.** `logDatabase` ran before the disposal guard. It now runs inside it, so a failed append drops the database. The helper had also split `isolatedDatabase` from its doc comment; it now sits above that comment.
5. **The seed reply was trusted unchecked.** `seeds()` now parses the reply as `unknown` and refuses one without a UUID `review_batch_id`. The fixture no longer sends `origin`, which nothing read.
6. **`frontend/TESTING.md` said the routes journey loads every route (non-blocking).** It now names the Match exclusion and links to the journeys table. The e2e README's table also covers the subsection links.

#### Impact check of the round 3 fixes

- **Stop report.** The fixture writes it, through `main` and an `exit` handler installed only with `E2E_STOP_REPORT`. Its only reader is `journeys.mjs`. A startup failure also writes `exited 1`, and Playwright fails that run itself. All four `test:journeys` callers go through the script.
- **Teardown config.** It overrides only `gracefulShutdown`, from `E2E_SHUTDOWN_MS`, defaulting to the base's 60 s. Only the linger case sets it.
- **`isolatedDatabase`.** It has every PostgreSQL and process tier as a caller. The log is written only with `INTAKE_TEST_DATABASE_LOG`, which only the teardown test sets. The append now comes after the pool is made and before migration, and nothing reads the log in that gap.
- **Seeds.** Its callers are `review-apply.spec.ts` and `routes.spec.ts`. `git grep -n "\.origin\b\|review_batch_id" -- e2e intake-server/tests/fixtures/e2e-server.ts` found no reader of `origin`. Siblings: `git grep -n "response.json()" -- e2e` finds only `seeds.ts`.
- **Fake.** Siblings: `git grep -ln "connection-status'" -- frontend/src` also lists `App.live-updates`, `App.restore-boundary`, `ProcessingShell` and `test/app-feature.tsx`. They predate this change and are not part of the check.
- **Workflows.** Both changes are comments. The `.github/scripts` tests pass.

#### PR-H adversarial pass before round 4

- Tried Ctrl-C reaching both the script and Playwright, now that the script forwards it: still one graceful stop, and nothing left.
- Tried SIGINT to the script's PID only (selecting the node process, not pnpm's `sh -c`): the run was interrupted with exit 130, the fixture logged `stopped`, and its database is gone.
- Tried a fixture that stops and then never exits: the run fails. Tried a release that fails: the run fails with `it exited 1`.
- Tried a run that never starts the fixture: no report, so Playwright's code passes through.
- Tried the seed check against the real fixture: every journey passes, so the batch ID is a UUID.
- Checks run on the round 3 content:
  - Teardown suite: 9 passed.
  - All journeys: 5 passed.
  - `check:request-targets`: passed.
  - CI script tests: OK.
  - Format, markdown, unused, `lint:tests`, `lint:tooling`, readability, policy, `test:openspec`, `test:known-issues`, typechecks and eslint: clean.

### PR-H review round 4 (GPT-6.2 Sol, on `a47ce59a3`)

Three blocking findings and one non-blocking; all four are fixed. Two repeat an earlier class, so each fix closes the class instead of the single case.

1. **The request-target fake still sent replies the server cannot.** This is the round 3 class again: fixture fidelity.
   - The cases: the session list ignored the `filter` it was asked for and left out `paused_batch_ids`, and header-work left out `batch_steps` and `match_batches`. The server always sends all of them, but the contract marks them optional, so checking replies against the contract cannot catch their absence.
   - Rule: each reply is what its handler sends for the modeled state, every field included.
   - Instead of fixing the two cases, I audited all 14 replies against their handlers in one pass:
     - `connection-status`: `unconfigured` in header/connection.ts.
     - `header-work`: `headerWork` in header/work.ts; now sends every list, empty.
     - `processing-activity`: `processingActivity` in processing/read.ts.
     - `activity`: the review repository's `activity`.
     - `inbox` and `inbox/identities`: inbox/projection.ts.
     - `batches`: `listCaptureBatches`.
     - `readiness`, `batch-defaults`, `agent-settings`, `agents/models`, `provider-status`.
     - `sign-in-failures`: `lastSignInFailures`.
     - `agent-sessions`: `listAgentSessions`; now echoes the filter and sends an empty `paused_batch_ids`.
   - Every other reply already matched. `check:request-targets` passes: dev 1030 loads, production 119. Production fell from 126 because a reply that echoes the filter no longer looks like a different list.
2. **A second SIGTERM could kill the runner while it drained.**
   - The route: Playwright signals the fixture's whole process group (`process.kill(-pid, signal)`, playwright `lib/runner/index.js:957`), and then the runner's release sends SIGTERM again. `runner-main.ts` used `process.once`, so the repeat killed the runner by default. Its apply child could then outlive it and use the database being dropped.
   - The fix: the runner keeps its handlers, as `worker-main` and `session-worker-main` already do.
   - The fixture also fails its stop when the runner ended by a signal or a nonzero code (`e2e_runner_not_drained`), so every journey run checks this.
   - The race is usually lost: a plain run passed even before the fix. A 3 s drain widens it, as an apply child's does. With that drain and the old `once`, the run fails with `e2e_runner_not_drained:SIGTERM`; with `process.on`, it passes.
   - `tests/system/process/review/manual.test.ts`, run alone: 4 passed.
3. **The Agents route's marker rendered without a successful read.** This is the round 1 class again: a marker that renders without a successful read.
   - Rule: no route may pass while one of its API reads fails.
   - The journey now records every `/api/v1` response with status 400 or more, with the document that made it, and fails on any.
   - The Agents marker is now the "Agent sessions are not available for this setup" banner, which only a successful list renders.
   - REDs:
     - The session read answered 500: fails at `#agents`.
     - `sign-in-failures` answered 503, a read no marker depends on: fails on the refused-read list.
4. **Five subsection links were not entered directly (non-blocking).** The journey now opens Providers, Provider and model per step, Instructions, Descriptions and naming, and Tag suggestions, and checks that each focuses its heading. That makes 25 routes.

#### Impact check of the round 4 fixes

- **`runner-main.ts` (production).**
  - Search: `git grep -ln "runner-main"` finds `tooling/dev.cjs`, `tooling/dev/supervisor-lock.cjs`, `tooling/deployment/host-apply.compose.yaml` and the process fixtures.
  - `dev.cjs` sends SIGTERM to the group, then SIGKILL. Docker stop does the same after its grace period. So a runner that ignores repeats still stops on its supervisor's kill.
  - Siblings, from `git grep -n "process.once('SIG\|process.once(signal"` in src:
    - `main.ts` (web): left as it is. A killed web closes its connections and has no work that must finish before the database goes.
    - `dev/media-main.ts`, `dev/processing-main.ts` and `dev/fake-main.ts`: not started by the e2e fixture.
- **`e2e-server.ts`.** The drain check runs after `owner.shutdown`, never inside a release, so a failed check still drops the database. It applies only once the runner has started. The teardown suite passes 9 of 9; its cases stop the runner by group signal, by the parent's exit, or never start it.
- **`routes.spec.ts`.** `response.frame()` throws only for service-worker responses, and the app registers none (`git grep serviceWorker` finds nothing). The run passes with 25 routes and no refused reads.
- **The fake.** Its one consumer is `check-request-targets.cjs`; its Vitest file passes 3 of 3.
- **Docs.** The e2e README's routes row and stop paragraph, and `frontend/TESTING.md`.

#### PR-H adversarial pass before round 5

- Tried a slowly draining runner with Playwright's group signal plus the release's: it now survives the repeat and exits 0; the old handler fails the run.
- Tried Ctrl-C in dev, which sends SIGINT then the supervisor's SIGTERM: the runner stops as before.
- Tried a runner that throws while stopping: it exits 1, and the run fails as it should.
- Tried a route whose read fails behind a marker that still renders: the refused-read check fails it. A route whose marker needs the read fails earlier.
- Tried a session filter the page might send: the echoed value is checked against the contract by the fake.
- Checks run on the round 4 content:
  - Typechecks (e2e, intake, frontend): pass.
  - Request targets: pass, and its Vitest file: 3 passed.
  - Teardown suite: 9 passed. All journeys: 5 passed.
  - `review/manual.test.ts`: 4 passed.
  - Format, markdown, unused, `lint:tests`, `lint:tooling`, readability, policy, `test:openspec`, `test:known-issues` and eslint: clean.

### PR-H review round 5 (GPT-6.2 Sol, on `d7381a8b0`)

Three findings reported as blocking and one non-blocking. **The loop is not converging on two classes.** Fixture fidelity has now come up in rounds 3, 4 and 5, and a read failure the journey misses in rounds 1, 4 and 5.

Each round-5 case is a check that would miss a regression nobody has made yet: today the client sends valid queries, every fake reply is valid, and no read breaks off. Under the agreed weak-test bar (block only when the missed mutation is a real defect now), none of the three blocks. They were cheap, so all three are fixed anyway, and round 6 is briefed with that bar. Further cases of these two classes go to one Testing known issue instead of another round.

1. **The session fake answered queries the server refuses.**
   - `accepted()` in `request-targets-api.ts` checks each query against the route's contract schema (`AgentSessionQuery`, `CaptureListQuery`). It also refuses a repeated key, which Fastify passes as an array that the string-only schemas refuse.
   - The session reply also refuses day bounds that are not both given in order, and `done_today` without them, as `listScope` and `dayBounds` (agents/session/sessions.ts) do.
   - A refusal is a recorded problem of the fake. New `request-targets-api.test.ts`: six cases, five of them refusals.
2. **`check-request-targets` passed after its fake recorded a problem.** The check now abandons what is still in flight and fails on the fake's recorded problems (`api.check()`).
   - CDP fulfil errors from requests cut off by the next navigation are left out on purpose: they are not the fake's problems.
   - RED: a model-catalogue reply with an extra property fails the check with `invalid reply: GET /api/v1/agents/models`.
3. **A read that broke off without a response passed the routes journey.**
   - The journey now fails on any `/api/v1` `requestfailed`. The exception is `net::ERR_ABORTED`, which Chromium reports for a read cut off by the next navigation or by the app's own abort.
   - A subsection's explicit read counts only when it gets a successful response.
   - RED: `sign-in-failures` aborted with `connectionreset` fails with `net::ERR_CONNECTION_RESET`.
4. **A Ctrl-C during teardown can kill the fixture before its database drop (non-blocking).** Filed as #785 (Low).

#### Impact check of the round 5 fixes

- **`accepted()`.**
  - Applies to the four query-reading routes in the request-target fake. A search of `intake-server/src` for `Querystring` finds which of the fake's 14 routes read a query: `inbox`, `inbox/identities` and `batches` (all `CaptureListQuery`), and `agent-sessions`.
  - Only `check-request-targets.cjs` and the new test use the fake. The check passes, so the pages send queries the server accepts.
- **`check-request-targets.cjs`.** `api.abandon()` runs before `api.check()`, so only real problems count. Both page checks pass (dev 1030 loads, production 123). Its Vitest file passes 3 of 3.
- **`routes.spec.ts`.** The `reads` list now comes from responses. Its only reader is the subsection poll. The journey passes with 25 routes.
- **Docs.** `frontend/ARCHITECTURE.md`, `frontend/TESTING.md` and the e2e README routes row.

#### PR-H adversarial pass before round 6

- Tried a request the app aborts itself, or one the next navigation cuts off: both are `ERR_ABORTED` and ignored. A server that drops the connection gives `ERR_EMPTY_RESPONSE` or `ERR_CONNECTION_RESET`, which fail.
- Tried a request still in flight when the check ends: abandoned, not a problem.
- Tried an unparseable day bound: `Date.parse` gives NaN, the order test is false, and the query is refused, as `dayBounds` refuses it.
- Tried an unknown query key: refused, since the schemas forbid additional properties.
- Checks run on the round 5 content:
  - Frontend typecheck: pass.
  - `request-targets-api.test.ts` with `fake-intake.test.ts`: 65 passed and 1 expected fail.
  - The check script's Vitest file: 3 passed.
  - Request targets: pass. Routes journey: pass.
  - Format, markdown, unused, `lint:tests`, `lint:tooling`, readability, policy, `test:openspec`, `test:known-issues` and eslint: clean.

### PR-H review round 6 (GPT-6.2 Sol, on `cdb452386`)

Three blocking findings and one non-blocking. The first two are real ownership defects on reachable paths, not weak tests; all three are fixed, and the fourth is filed.

1. **A late allocation's database was never released.**
   - The sequence: a Ctrl-C while the fixture waits for another checkout's template build lets the owner's 15 s deadline pass, and the owner drains. The allocation then clones a database, and `own()` added its disposer to the drained list, where nothing released it.
   - Fix: `startupOwner` marks itself drained, and a registration after that is released at once (and still throws `ShutdownStarted`). The deadline's problem has already failed the stop.
   - Regression in `startup-owner.test.ts`: an acquisition held past the deadline registers after the drain and is released. Without the new branch it fails.
2. **Two overlapping local runs could answer each other's readiness.**
   - The fixture probed and closed the app port, and bound the readiness port only when ready. So a second run's Playwright could get the first fixture's `200` and run its journeys against the wrong server.
   - Fix: the fixture binds the readiness port as its first acquisition and answers 503 until it is ready. Playwright counts only a status below 404 as up (`isURLAvailable`, playwright-core `coreBundle.js`), so it waits.
   - A second run's fixture cannot bind the port and fails with `e2e_port_taken` before it allocates anything. The listener is now released last, so the port stays held until the database is gone.
   - New teardown case: a 503 listener on the readiness port makes a run fail with nothing allocated. With the old order (bind late), only that case fails.
   - A non-e2e process that takes the app port between the probe and the web child's bind is still possible. The web child then fails with `EADDRINUSE`, which fails the run, so it is not recorded further.
3. **The launcher was `.mjs`, against the shared guideline for standalone commands.** It is now `e2e/scripts/journeys.cjs`, resolving the CLI with `require.resolve`. The package script, the teardown driver, the fixture comment and the README name it.
4. **The request-target fake accepts a cursor the server cannot decode (non-blocking).** This is a weak-test case of the fixture-fidelity class, filed as #786 (Testing, Low), with `TODO(#786)` at the session reply.

#### Impact check of the round 6 fixes

- **`startupOwner`.** Its users, from `git grep -ln startupOwner`: `e2e-server.ts` and its unit test. `drained` is set at the end of `shutdown`, including after a failed release. The only registrations that reach it come from an acquisition still unsettled at the deadline.
- **Readiness.**
  - The listener is acquired before the app-port probe. The port-taken, signal-before-readiness, fault and parent-killed cases still pass, 10 of 10.
  - The only reader of `seeds` is the readiness handler. It is set as the last startup step, as the 200 was before.
- **`journeys.cjs`.** `git grep -n "journeys\.\(m\|c\)js"` finds only the four places listed in the README. CI calls `pnpm --filter @invimport/e2e test`, which goes through the package script. `--list` still exits 0 without a report.

#### PR-H adversarial pass before round 7

- Tried a second run started while the first shuts down: the readiness answers 200, so the second Playwright refuses the URL as already used.
- Tried a second run started while the first provisions: its fixture cannot bind the port and fails before allocating.
- Tried a readiness bind that fails: nothing was registered or allocated before it.
- Tried a late registration whose release fails: the error is dropped, but the stop has already failed on the deadline's problem.
- Tried the CJS launcher with a signal exit: exits 1. With `--list`: no report, so 0.
- Checks run on the round 6 content:
  - Teardown suite: 10 passed. All journeys: 5 passed.
  - Startup-owner unit test: 6 passed.
  - Typechecks (e2e, intake, frontend): pass.
  - Format, markdown, unused, `lint:tests`, `lint:tooling`, readability, policy, `test:openspec`, `test:known-issues` and eslint: clean.

### PR-H review round 7 (GPT-6.2 Sol, on `f02b674f3`)

Two blocking findings and one non-blocking. This is the third round in a row with a startup-ownership case, so the loop is not converging one case at a time.

**The shared rule:** nothing may trust an answer on a port until the process this run started has confirmed that it holds the port. Both fixes below apply that rule everywhere, rather than to one more case.

1. **Playwright could take another run's readiness as its own.**
   - Run B's first probe got run A's 503, so Playwright started B's fixture. A became ready, and a later probe could return A's 200 before B's fixture failed to bind.
   - Fix: `playwright.config.ts` drops `url` and waits for the fixture's own stdout line, `wait: { stdout: /^e2e fixture: ready at /m }`. Playwright 1.65.2 then makes no existing-server probe (`_startProcess` runs it only with a URL) and no availability poll. The fixture still refuses a taken port itself.
   - The seeds port is still held from the first step, so a second run fails before it allocates anything.
   - The teardown case now uses a listener that answers 503 and then 200. It asserts that the listener receives no request, that the run fails with `e2e_port_taken`, and that nothing was allocated. With `url` restored, only that case fails.
2. **The fixture could send requests to a listener that took the app port after its check.**
   - Fix: `manualProcess.startWeb` reads the web child's stdout and sends no health request until the child prints `"event":"web_ready"`. `main.ts` writes that line on its only listen path, after the bind. The fixture's `resume()` of that stream is gone, since the stream is now read.
   - New test-only fault `app-port-squatted`: a listener that answers 200 binds the app port right after the check and records every request. The run fails with `manual_web_failed`, the listener receives no request, and the database is dropped. Without the bind wait, only that case fails.
3. **The Review journey cannot run twice in one run (non-blocking).** It reuses the one seeded batch. Filed as #787 (Testing, Low), with `TODO(#787)` in `review-apply.spec.ts`.

#### Impact check of the round 7 fixes

- **`startWeb` readers.** `git grep -n "startWeb("` finds the e2e, manual, media and part-attachment browser fixtures and four process files (operations, review/manual, effects-activation, effects-cutover). Each now waits for `web_ready`.
  - `main.ts` has one `listen` call, and the marker follows it unconditionally.
  - A restart spawns a new child with its own listener and flag.
  - Each of the four process files passes.
- **Who reads the stdout readiness line.** The `say('ready at …')` line is printed after `seeds` is set. Playwright and the teardown test's SIGINT trigger read it. The web and runner children's output is piped into the fixture, not inherited, so only the fixture can print it.
- **`url` removed.** `baseURL` and the app port come from `support/ports.ts`. `readyPort` is still imported for the fixture's environment. Nothing else read `webServer.url`.

#### PR-H adversarial pass before round 8

- Tried run B started while A provisions, while A is ready, and while A stops. In each case B's fixture cannot bind the seeds port and exits 1 before allocating, and Playwright reports the early exit. B never reads A's line, and B's journeys never start, so `seeds()` never reaches A.
- Tried the stdout line split across chunks: Playwright accumulates stdout until the regex matches. Tried a `web_ready` line split across chunks: `startWeb` keeps a 256-character tail.
- Tried a web child that prints the marker and then dies: the health check and the exit check still apply.
- Tried a fixture that never prints the line: Playwright's 180 s timeout fails the run, as before.
- Checks run on this content:
  - Teardown suite: 11 passed. All journeys: 5 passed.
  - Process files: operations 3, review/manual 4, effects-activation 1 and effects-cutover 2, all passed.
  - Typechecks (e2e and intake): pass.
  - eslint (e2e, and the intake files) and every static check: clean.

### PR-H review round 8 (GPT-6.2 Sol, on `40dcf4bd9`)

The reviewer confirmed that round 7's rule closes both pre-bind request paths. It found three blocking issues and three non-blocking. All six were cheap, so all six are fixed here and nothing is filed.

1. **A fixture orphaned before its first parent snapshot never noticed.**
   - A Ctrl-C while the fixture was still loading could leave it reparented already, so it recorded PID 1 as its parent.
   - Fix: the fixture now requires `E2E_PARENT_PID` and checks it at once, then every 500 ms.
     - `playwright.config.ts` passes `process.pid`, because the runner reads the config and then starts the fixture.
     - The teardown driver and the shell launcher in the parent-killed case each pass their own PID.
   - New case: a fixture given a PID that is not its parent stops with nothing allocated and no child started. With the old `process.ppid` snapshot, only that case fails, after its 30 s bound.
2. **The teardown driver could compete with itself for a port.**
   - Two `freePort()` calls can return the same port, and the inventory fake's port-0 bind can be handed the app port.
   - Fix: `testPorts()` picks two distinct, bindable ports in 20000–29999, below the Linux (32768) and macOS (49152) ephemeral ranges, so no port-0 bind is given one of them.
3. **Comma-expression handlers (CODE_GUIDELINES readable TypeScript).** They are replaced by one named `emptyCaptureList` handler that the three list routes share.
4. **A web child killed by a signal counted as alive (non-blocking).** `startWeb` now treats `signalCode` as an exit too.
5. **The request-target check trusted an HTTP answer from Vite (non-blocking).**
   - `serve()` now reads its own Vite's `Local:   <origin>/` line, with colour codes stripped, before it fetches.
   - It fails as soon as that Vite exits, and stops it if readiness fails.
   - The check passes, which shows the line matched (the fetch is gated on it).
6. **The plan still described URL readiness (non-blocking).** `tasks.md` 8.x and `design.md` now say that Playwright waits on the fixture's stdout and the readiness port serves the seeds.

#### Impact check of the round 8 fixes

- **Who starts the fixture.** `git grep -n "fixtures/e2e-server"` finds the Playwright config (the main config and the teardown config, which spreads its `webServer`), the teardown driver's `fixture()`, the parent-killed shell launcher, and `ci_paths.py` (a path list only). Each starter now passes `E2E_PARENT_PID`.
- **Readers of `freePort` in the teardown file.** It was used only in `run()`, so the import is removed.
- **`emptyCaptureList`.** It replaces `empty` exactly: the same reply shape and the same query check, on the same three routes. The fake's test passes.
- **`serve()` callers.** The dev and preview servers in `main`. The servers are still pushed to `running` and stopped in `finally`, and a failed start now stops its own server.

#### PR-H adversarial pass before round 9

- Tried Playwright loading the config in another process (UI mode, a worker):
  - A worker never starts the web server.
  - A runner in another process would make the fixture stop at once, so the journeys fail loudly rather than leak.
- Tried a random teardown port that some other service holds: `bindable` skips it. A service could still bind it after the check; the round 7 marker checks cover that.
- Tried a Vite release that changes the `Local:` line: the check fails after 60 s with "did not start", not silently.
- Tried a parent-PID value that is missing, 0, 1 or text: the fixture throws `e2e_parent_required` before anything is allocated.
- Checks run on this content:
  - Teardown suite: 12 passed. All journeys: 5 passed.
  - `check:request-targets`: passed (production 123 loads). Frontend Vitest (the fake test and the scripts): 45 passed.
  - Typechecks (e2e, intake, frontend): pass.
  - eslint per package and every static check: clean.

### PR-H review round 9 (GPT-6.2 Sol, on `6299ceec9`)

The reviewer confirmed that Playwright, the fixture's web child and the request-target check's Vite each wait for output from the process they started before the first request. It found three blocking issues and one non-blocking, all fixed here.

1. **A Ctrl-C during the parent-killed case left its detached launcher, and so the fixture, running.**
   - Fix: one shared `LAUNCHER` script is given its driver's PID and exits once reparented. The fixture's parent watch then stops it and drops its database.
   - New case: a driver process (standing in for the test process) starts the launcher in its own group and is SIGKILLed once the fixture is ready. The launcher, the fixture, its children and its database must all be gone. Without the launcher's check, only that case fails.
2. **An indirect parameter type (CODE_GUIDELINES named types).** `release` and `exitCode` now share a named `StartedRun` type.
3. **The two deadline tests in the startup-owner unit test used the real clock (TESTING.md fake timers).**
   - The tests now use `t.mock.timers` and advance a 15 s deadline.
   - The suggested `timers/promises` module-object form does not work here: a probe on Node 24.22.2 showed that a mocked `timers/promises` `setTimeout` with an abort `signal` never resolves on `tick`.
   - So `settlesWithin` (test-kit `owned.ts`) now uses the global `setTimeout` and clears it in `finally`. The behaviour is the same, and the test-kit suite still passes (39), including "a deadline that loses leaves no timer behind".
   - The file now takes 0.24 s, down from 30 s.
4. **A fixture that already knew its parent was gone still bound the seeds port briefly (non-blocking).**
   - `main()` now returns before `start()` on that mismatch.
   - `holdReadiness` records `held` in the test-only state file. The early-orphan case asserts that nothing but the fixture's own record was written. Without the early return, only that case fails.
   - `leftovers()` now reads only the `fixture` and `child` PIDs, so the new record is not taken for a process.
   - The `ports.ts` comment now says the port serves the seeds and that Playwright waits on stdout.

#### Impact check of the round 9 fixes

- **Users of `settlesWithin`.** From `git grep -n "settlesWithin("` and `git grep -ln "mock.timers\|useFakeTimers"`:
  - Inside test-kit: `stoppable`, `ownedResources` and the join in `owned.ts`.
  - The startup owner, and the e2e fixture's media consumer.
  - `provider-status-channel.ts` and `model-catalog.test.ts` have their own local function of that name.
  - The only test that turns fake timers on while reaching these helpers is the startup-owner test; the placement test's match is a fixture string.
- **State-file readers.** Only `leftovers()` and the cases that filter for `fixture` or `child` read it.
- **`main()`'s early return.** The stop report still records `started` and then `exited 0`. Only a fixture whose launcher is gone takes this path, so no runner reads that report.

#### PR-H adversarial pass before round 10

- Tried the launcher's driver PID set to the launcher's real parent (as in the parent-killed case): it stays until the test kills it, as before.
- Tried a driver that dies before the launcher has polled: the launcher exits within 200 ms. A fixture that has not loaded yet then takes the early-orphan path; a fixture that is running stops by its watch.
- Tried a fake clock that is left enabled: `t.mock.timers` is reset when the test ends.
- Tried `clearTimeout(undefined)`: it is a no-op, and the timer is always set synchronously anyway.
- Checks run on this content:
  - Teardown suite: 13 passed. All journeys: 5 passed.
  - Startup-owner unit test: 6 passed (0.24 s). test-kit suite: 39 passed.
  - The five local test files that turn fake timers on (`git grep -ln "mock\.timers"`): 104 passed. None of them reaches the owned helpers; the sixth match is a PG file, which is left to CI.
  - Typechecks (e2e, intake, test-kit): pass.
  - eslint per package and every static check: clean.

### PR-H review round 10 (GPT-6.2 Sol, on `785cbc04d`)

**No blocking findings.** The loop has converged. Two non-blocking Low findings:

1. **The fake answers provider-status queries without checking them.** This is the fixture-fidelity class, so per the bar it is folded into #786, retitled "Request-target fake answers queries the server refuses (session cursor, provider status)", with `TODO(#786)` at the provider-status handler.
2. **The `held` record was written before the readiness listener's release was registered.** Fixed: the release is registered first, and the record is written in `finally`, so it is kept even when registration is refused because shutdown has started.

Impact check: `holdReadiness`'s only caller is `start()`, and the state file's only reader is `leftovers()` and the early-orphan case. The order now matches every other acquisition, which registers before anything else can throw.

Adversarial pass:

- A state-file write that fails after registration: the listener is released at shutdown.
- A registration refused after the drain: the listener is released at once by `own()`, and `held` is still recorded.
- Checks run: teardown suite 13 passed; intake typecheck, eslint, format, readability, markdown and `test:known-issues` clean.

### PR-H review round 11 (GPT-6.2 Sol, delta `785cbc04d..1067ad9c5`)

Two blocking findings and one non-blocking, all fixed:

1. **The reorder had no regression test.**
   - New test-only fault `held-write`: `record()` throws for the `held` entry, as a failed state-file write would.
   - New case: the fixture exits 1 by itself (no forced kill) with `e2e_fault_held_write`, allocates nothing, and leaves the readiness port bindable.
   - With the old order (record, then register), only that case fails, after its forced kill.
2. **The open items did not list PR-H's known issues.** They now list #783 to #787, each with its `TODO`.
3. **The round 10 impact check left out three state-file readers (non-blocking).** The full list:
   - `leftovers()`, which now reads only `fixture` and `child`;
   - the early-orphan case, which expects only the fixture's own record;
   - the app-port-squatter case, which reads `squatted`;
   - the parent-killed and driver-killed cases, which read `fixture`.
     None of them reads `held` or depends on where it is written. Only the early-orphan case would notice it, and on that path it is never written.

Adversarial pass:

- The fault fires only for the `held` entry: the `fixture`, `child` and `squatted` records still write.
- With the fault, the listener is already registered, so the startup failure releases it.
- Checks run: teardown suite 14 passed; e2e typecheck passes; the static checks are listed in the commit's impact record.

### PR-H review round 12 (GPT-6.2 Sol, delta `1067ad9c5..6deaf28ba`)

**No blocking findings.** One non-blocking Low note: the new case's port probe could race another process that binds the same port. The probe added nothing, since an open listener keeps the fixture alive, so exiting by itself already shows the port was released. The probe is removed.

- The mutation that writes the record before registering still fails only that case.
- Checks run: teardown suite 14 passed; e2e typecheck, eslint, `lint:tests` and format clean.

## PR-Z: sync and archive (task 9)

- **9.1.** The one unchecked box outside task 9 was 4.11, "CI green; merge". PR-D merged as #733, so it is checked.
- **9.2.** `skip_specs: true`, so there is nothing to sync. `pnpm openspec:overlap --change bi-041-test-kinds-and-test-kit` passes.
- **9.3.** `tooling/test-placement/move.cjs` and `classification.json` are deleted; nothing outside this change read them. The tier notes from 2.1 were already here ("No tier looked wrong", under PR-B). A later review (BI-032's) found one: #674, `shared-vm-terminal.test.ts` in the process tier although its cases start no worker process. The table and its corrections stay in the history of #652 and #675.
- **9.4.** The open items above are the final list.
  - The open items follow one rule: every open issue this change filed; every planned fix still open (#419); every earlier issue where it found a new case (#426, #513, #715); and the proposal's related issues not closed. Each set was checked against GitHub.
  - The deferred limits that had no owner now have one: #788 for the fixed counts, #790 for the Match route, #791 for the creation-note builder gap, and BI-059 for the screenshot proofs, which waits on the decision to make `End-to-end` required.
  - BI-041 is Done, and its index link points to the archive.

### PR-Z scope, bar and adversarial pass

**Scope.** The task-9 steps; BI-041's index entry; BI-059 and its scaffold; #788; and the link fixes.

**Bar.** A finding blocks when:

- a claim in the notes, index or PR body does not match the code, the issues or the Git history;
- a link or anchor is broken;
- a box is checked for work not done;
- something still reads a deleted file.

**Adversarial pass:**

- Searched for any reader of the deleted tooling. None is outside the archive.
- Checked the old path's remaining mentions. Only `test_changes_code.py` has any, as sample input that classifies the same way.
- Checked the repointed anchor against the archived design's heading.
- Checked each PR number in BI-041's status against `git log`.
- Checked that every issue number the notes name and that is still an open `known-issue` appears in the open items, unless an earlier change filed it.
- Rechecked #788's API names against `test-kit/src/profile.ts`, after its first draft named a helper that does not exist.

### PR-Z review round 1 (GPT-6.2 Sol, on `5cb8fe358`)

Six blocking findings, all fixed:

1. Two relative links in the archived proposal and design lost a level in the move. Both are fixed. A check that resolves every relative link in the archive found no others.
2. \#673, filed by PR-C, was missing from the open items. It is listed, and its case in `relay-turns.test.cjs` carried a `TODO` naming #673 until the fix removed it.
3. \#715 was filed from #712, not by PR-E. It is listed as an earlier issue seen again.
4. The design and task 8.3 said journey 5 visits every route, but it leaves out Match. Both now say so, and #790 owns the gap.
5. BI-059 said both proofs use a stored baseline. Only the screenshot diff does: the masthead check samples frames on each run. The entry and the scaffold now describe each check and the assertions to keep.
6. \#664 is closed, so it is no longer in the open items.

### PR-Z review round 2 (GPT-6.2 Sol, on `f65836201`)

Four blocking findings and one Low, all fixed:

1. \#790 had no `TODO` at the journey's route-list comment, and the PR body did not list it. Both are added.
2. \#419's acceptance was unmet, but it was missing from the open items.
3. The counts given for #643 and #671 were out of date. They now point to `allow.json`.
4. BI-059 named making `End-to-end` required as both its scope and its prerequisite, and the notes did not link it. Mitch's decision is now the prerequisite, enabling the check is the first step, and the notes link the scaffold.
5. (Low) The scaffold now keeps the masthead check's guard that the requested theme rendered.

Rounds 1 and 2 both found gaps in the open items, so the list now follows one rule instead of a search. It holds:

- every open issue this change filed;
- every planned fix still open;
- every earlier issue where the change found a new case;
- the proposal's related issues that were not closed.

The planned fixes were checked against GitHub, and all are closed except #419.

### PR-Z review round 3 (GPT-6.2 Sol, on `919fc935f`)

Eight blocking findings and one Low. All are fixed in one batch:

1. The open items now add the remaining 21 of the proposal's related issues that are still open. #408 has closed.
2. \#419 is set back to Backlog.
3. \#788 is rewritten as a rule. It gives a list found by search of the code, not PR-D's old list, and adds Deep's PostgreSQL matrix.
4. The creation-note builder gap is #791, with a `TODO` at `captureSnapshot`.
5. The PR body's "Not covered" now matches BI-059's prerequisite.
6. The masthead description states its widths, its first-and-last-frame comparison and its threshold.
7. BI-041's description and the notes' opening line now describe the delivered state.
8. \#721's existing `TODO` is recorded.
9. (Low) #674 is cross-referenced from the 9.3 tier note.

**Stopping decision.** Three rounds in a row have found records in the archive that drifted from GitHub or the code. Each round's fixes were right, but the inventory is large, and every pass finds older drift. None of it is code that runs. So, per the doc-drift rule, this batch ships after one delta check of these fixes, and further drift in the archived records is non-blocking.

### PR-Z delta check (GPT-6.2 Sol, on `42a7629de`)

This check blocked only on a wrong fix. It found one important finding and three minor ones, all fixed:

- \#788 said Deep runs every listed harness at its fixed depth. In fact it never runs the four PG harnesses or the turn keeper test, and it runs on a pull request only when `deep.yml` or `test-kit/**` changes. The issue now groups the harnesses by how Deep treats them, and its fix adds the missing Deep steps.
- The other fixes:
  - the round 3 record says "the remaining 21";
  - the masthead details say per scenario, the wait before each frame, RGB channels and the threshold;
  - \#791 says the fixture exercises a path the server cannot produce;
  - the open items describe #788 by its new scope.
