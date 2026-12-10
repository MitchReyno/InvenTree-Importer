# Design assessment

## Context and grounding

This change spans every TypeScript test tier and CI. It moves about 600 files, adds two dev dependencies and a test-kit package, and changes no product code. The proposal's evidence section has the measurements; this design covers the decisions.

Repository facts the design relies on:

- **intake-server** runs `node:test` through `tsx` (Node 24.22.2). Each tier is a package script over a directory glob: `test`, `test:pg`, `test:process:parallel` and `test:process:serial`.
  - CI calls those scripts by name (`.github/workflows/intake-database.yml`, matrix `tier.script`). Sharding (`INTAKE_TEST_SHARD`) and JUnit (`INTAKE_TEST_JUNIT`) are script arguments.
  - Tests import source through `#/` and support relatively. Fixture files are resolved through `import.meta.url` (51 uses).
  - `tests/support/global-setup.ts` runs before `test:pg` and `test:process:parallel`.
  - `scripts/run-media-pg.cjs` names individual PG and process files.
- **frontend** uses Vitest 5.0.5 with one jsdom configuration (`vite.config.ts`, `test: { environment: 'jsdom', setupFiles: ['./src/test-setup.ts'] }`).
  - It has 205 `*.test.tsx` and 57 `*.test.ts` files; 9 of the `.ts` files touch the DOM.
  - Vitest's default include also picks up `scripts/*.test.mjs`.
- **contracts** runs `node --max-opt=1 --import tsx --test tests/*.test.ts`. **media-decoder** runs `tsx --test tests/*.test.ts`.
- **ESLint** (`eslint.config.mjs`) lints `src` in every package plus tooling; it does not lint test directories today.
- **CI** (`ci.yml`) selects the `test`, `intake-database` and `lint` jobs with `.github/scripts/ci_paths.py`. `lint.yml:103` already runs three policy tests (`event-kinds`, `session-failures`, `capture-boundaries`).
- **knip** (`knip.json`) declares `tests/**` entries per package, so moved files stay covered by its globs.

## Goals and constraints

- **Goals:**
  - A test's kind is visible from its path and enforced by lint.
  - A unit run for the inner loop that finishes in seconds.
  - CI keeps at least today's coverage and seed counts.
  - One shared kit for sequence tests, builders and common helpers.
  - A thin end-to-end layer.
- **Constraints:**
  - No assertion is weakened or removed. The move PRs change paths and imports only.
  - CI job names stay the same, so branch protection is unaffected.
  - Active changes keep landing tests during the migration.
  - The full PostgreSQL and process tiers run in CI, not locally (`AGENTS.md`, Testing).

## Decisions and alternatives

### One taxonomy: kind by what is real, environment as a tag

A test's **kind** says how much of the system it makes real. Its **environment** says what it needs to run. The two are separate, because today's directories conflate them.

| Kind | What is real | What may be faked | Typical size | Example today |
| --- | --- | --- | --- | --- |
| Unit | One module or function, in memory | Everything it calls that does I/O | Milliseconds | `tests/synthetic-lead.test.ts` (a pure function despite its size) |
| Component (frontend) | One component or a small tree, rendered in jsdom | API clients, through injection | Tens of ms | `components/ui/Dialog.test.tsx` |
| Integration | One real seam: PostgreSQL, the filesystem, a loopback socket, a child process, Docker | The other side of the seam, if it is external | Up to seconds | `pg/` repository tests; `agent-child.test.ts` |
| Functional (server) / feature (frontend) | A public entry point: the HTTP app, a worker's `main`, a rendered page with its providers | Only external edges: inventory, providers, VM | Seconds | `pg/` route tests through `manualFixture().http`; `App.test.tsx` |
| System | Several real processes: workers, supervisors, DBOS recovery, VM smoke | Only what qualification forbids | Seconds to minutes | `process/` |
| End-to-end | Built UI in a real browser against a running intake server and PostgreSQL | Inventory (owned fake), agents (stand-in) | Seconds per journey | None yet |
| Policy | Source, configuration or generated artifacts read as data | – | Milliseconds | `event-kinds.test.ts`, `theme/theme.test.ts` |
| Contract | A contract schema, its generated artifacts and its validators | – | Milliseconds to seconds | `contracts/tests` |

The rule for choosing a kind is: **test a rule at the lowest kind that can observe it.** Then add one test at the boundary where the rule's wiring could break. For example, the continuation decision is a unit test; one functional test shows a stopped session's page gets it. Every seam that production crosses (a socket, a process boundary, a SQL statement) has at least one integration test with the real seam. Many of the missing real-boundary issues (#468, #509, #524, #537) are gaps in that rule.

Two tags cut across kinds:

- **deep:** a test or seed profile too slow for the inner loop. It runs in PR CI when its package is selected, and nightly at higher counts.
- **opt-in:** VM and real-inventory qualification. It is skipped unless its environment variable is set, as today.

Rejected:

- **Environment-first directories with a kind suffix** (`pg/foo.functional.test.ts`). CI globs stay simpler, but the kind becomes a naming convention that nothing checks.
- **Test-runner tags.** `node:test` has no tag filter, only name patterns. Vitest has `--project` but no tags for `node:test` packages.

### intake-server layout: kind, then environment, then source area

```
intake-server/tests/
  unit/<area>/                    in memory only
  policy/                         source and artifact scans
  integration/local/<area>/       one real seam without a database
  integration/pg/<area>/          one real seam with PostgreSQL
  functional/local/<area>/        public entry point without a database
  functional/pg/<area>/           public entry point with PostgreSQL
  system/process/<area>/          several real processes, run two at a time
  system/serial/                  must run alone
  qualification/                  unchanged: opt-in measurement scripts
  support/  fixtures/             unchanged
```

- **Areas** are the top-level `src` directories: `agents`, `capture`, `processing`, `media`, `live`, `inventory`, `review`, `operations`, `db`, `http` and so on. A unit test is named after the module it covers. `src/agents/session/continuation.ts` is covered by `tests/unit/agents/session/continuation.test.ts`, so its tests can be found from the source path. Integration and functional tests are named after the seam or feature, under the owning area.
- **Scripts** (Node 24's test runner expands `**` globs itself):
  - `test:unit` covers `unit/**` and `policy/**`.
  - `test` keeps today's meaning, every test that needs no database: `unit`, `policy`, `integration/local` and `functional/local`.
  - `test:pg` covers `integration/pg/**` and `functional/pg/**`.
  - `test:process:parallel` covers `system/process/**`.
  - `test:process:serial` covers `system/serial/**`.
  - CI keeps calling the same script names with the same shard arguments.
- **`global-setup.ts`** keeps running before `test:pg` and `test:process:parallel`.
- **`run-media-pg.cjs`** names the new paths.

The same rule applies to `contracts`, which has `tests/contract/`, `tests/unit/` and `tests/policy/`, and to `media-decoder`, which has `tests/unit/` and `tests/integration/local/`. Both are small enough to stay without area folders.

Rejected: environment first (`tests/pg/functional/...`), because it keeps the kind second-class. Also rejected: a flat kind directory without areas, which leaves the 30-file spread of `capture/repository.ts` tests unfindable.

### frontend: Vitest projects by kind, tests stay next to their code

Tests stay colocated, because the frontend guidelines and existing structure put a component's tests next to it. The kind comes from the file name and the Vitest project:

| Project | Files | Environment |
| --- | --- | --- |
| `unit` | `src/**/*.test.ts` | `node` |
| `component` | `src/**/*.test.tsx`, except feature files | `jsdom` |
| `feature` | `src/**/*.feature.test.tsx` | `jsdom` |
| `policy` | `src/**/*.policy.test.ts` | `node` |
| `scripts` | `scripts/**/*.test.mjs` | `node` (today these run under jsdom by accident) |

- **Commands:** `pnpm --filter @invimport/frontend test:unit` runs `unit` and `policy`. `test` runs every project.
- **Node environment enforcement:** running unit files in `node` enforces the kind for free, because a `.test.ts` file that touches the DOM fails. The 9 `.test.ts` files that use the DOM are renamed to `.test.tsx` in the move.
- **Feature files:** the 13 top-level test files and the workspace and section suites listed in the proposal's evidence become `*.feature.test.tsx`.
- **`src/test-setup.ts`** applies to the jsdom projects only.
- **Restoration:** `restoreMocks`, `unstubGlobals` and `unstubEnvs` become true for every project. The three files that leave stubs in place are fixed in the same PR.

### Placement is enforced by lint and one check

Two mechanisms enforce placement:

- **ESLint, for the import rules.** A new block in `eslint.config.mjs` covers test files only and adds placement rules only. It does not apply the readability rules to tests, which would mean a mass reformat. It runs in `pnpm lint:tests`, which joins `pnpm lint` and the CI lint job:
  - `**/tests/unit/**`, `**/tests/policy/**` and the frontend `*.test.ts` files may not import `node:child_process`, `node:net`, `node:http`, `node:https`, `node:http2`, `node:dgram`, `node:worker_threads`, `pg`, `@dbos-inc/*`, or the support modules that start servers, processes or databases. Those support modules are `support/database.ts`, `manual-process.ts`, `capture-process.ts`, `processing-process.ts`, `host-decoder*.ts` and `decoder-child.ts`.
  - They also may not use the global `setTimeout` or `setInterval`, or `node:timers/promises`. Use `t.mock.timers` or Vitest fake timers instead. A justified exception is an `eslint-disable-next-line` with a reason, which review can see.
  - `**/local/**` may not import `support/database.ts` or `pg`.
- **A placement check script, for what imports cannot show.** `tooling/test-placement/check.mjs`, with its own tests in `tooling/tests/`, fails when:
  - a test file sits outside the approved directories or naming patterns for its package;
  - a file under `*/pg/` never allocates a database through the support module (a database it does not need belongs under `local`);
  - a frontend `*.test.ts` file uses JSX.

  It runs in the CI lint job and in `pnpm lint`.

Rejected: a custom ESLint plugin. `no-restricted-imports`, `no-restricted-globals` and `no-restricted-syntax` cover the import rules, and the remaining checks are about files, not syntax.

### Speed budgets and run profiles

- **Budgets.** They are set from measurement, not guessed:
  - The first PR adds `tooling/test-budgets/report.mjs`. It reads the JUnit (`node:test`) and Vitest JSON reports CI already can produce, and prints each file's duration against its kind's budget.
  - The PR records the CI measurements for every tier on one runner image, which closes #414.
  - Budgets are then set at twice the measured 95th percentile per kind, and enforced from the move PRs onward: unit and component files over budget fail CI.
  - Other kinds report only, because their duration depends on the machine and on shared services.
  - Known exceptions sit in `tooling/test-budgets/allow.json`, each with an issue number, so slow tests are visible instead of silent.
- **Run profiles.** Sequence and property tests read one profile from the kit, `TEST_PROFILE`:

  | Profile | When | Seed and run counts |
  | --- | --- | --- |
  | `quick` | Local default | About a tenth of today's |
  | `ci` | PR CI | Exactly today's counts, so PR coverage does not drop |
  | `deep` | Nightly and on demand | Ten times today's |

  - A test's own seed variables stay as overrides. `SEQUENCE_SEED` replays one seed and no longer overrides the count (the quirk at `synthetic-lead.test.ts:5118`).
  - The local default fixes #484 without lowering CI coverage.
  - The contracts equivalence test that takes 102 s becomes `*.deep.test.ts`. It runs in the CI intake job whenever contracts change, and is out of the local `test` and `test:unit` scripts.
- **Deep workflow.** A new `.github/workflows/deep.yml` runs on a nightly schedule and on `workflow_dispatch`. It runs the `deep` profile across packages and the end-to-end journeys, and reports to the workflow summary. A nightly failure opens no issue by itself; the owner reads the summary.

### The shared test kit

New private workspace package `test-kit/` (`@invimport/test-kit`). It is a dev dependency of intake-server, contracts, media-decoder and frontend; its exports are plain ESM usable by both runners.

| Module | Contents | Replaces |
| --- | --- | --- |
| `profile` | `TEST_PROFILE` resolution and per-profile counts | Per-file seed knobs |
| `sequence` | fast-check configured per profile. Helpers wrap `fc.commands` and `fc.scheduler` so tests can inject events between a turn's calls, and print `{ seed, path }` plus a readable step list on failure | 7 mulberry32 copies and their loops |
| `helpers` | `sha256Hex`, `freePort`, `until` (bounded polling with a named deadline), `deferred` | 8 `sha`, 4 `freePort`, 5 `until` copies |
| `owned` | `owned(t)`: a stack of disposers run in reverse order from one `t.after`, which waits for each and reports every disposal failure | #425's out-of-order `t.after` disposal |
| `fake-pool` | A typed fake `pg` `Pool` and `PoolClient` that records queries and fails unknown SQL | 8 hand-rolled `as unknown as Pool` fakes |

Contract-shaped data lives with the contracts, not in the kit:

- **`@invimport/contracts/testing`** is a new subpath export, built only from test-safe modules. It holds builders for the DTOs tests build most often: bootstrap, Capture batch and lot, Records projection, Processing state, session state and live envelopes.
- **Every builder validates its result** with the contract's own validator, so a fixture cannot exceed a real limit.
- **Revisions and cursors.** The builders that advance a revision also advance the stream cursor the way the server does: one cursor step per committed event, as `intake-server/src/db/authority.ts` and `capture/repository.ts` do. This addresses #522 and #557.
- **Records payloads** come from `projectRecords` itself (#523).

The frontend's fake server stays at the injection seam:

- **`frontend/src/test/fake-intake.ts`** is a fake transport, a function with the same shape as `fetch`. It routes requests by method and path and validates every request body and reply with the contracts validators. It fails the test on any unrouted request.
- **The no-database phase** answers with the real bootstrap and health replies and 404 for routes the server does not register, as `intake-server/src/main.ts` does (#456).
- **App-level tests** install it in place of `globalThis.fetch`; component tests pass it to `ApiClientsProvider` clients.

**Parity vectors** replace hand-copied server rules:

- A rule the frontend fake needs, such as continuation, becomes a table of DTO-level cases in `@invimport/contracts/testing/vectors/`.
- A server unit test runs each case through the real function (`decideContinuation`) and asserts the expected continuation.
- The frontend fake reads its answer from the same table instead of reimplementing the rule.
- If the table and the server disagree, the server test fails. `frontend/src/test/continuation.ts` and the mirrored helpers in `ProcessingWorkspace.test.tsx` are replaced.

Rejected:

- **Moving `decideContinuation` into contracts so the frontend can run it.** It sits beside database code (`continuation.ts` imports `pg` and repository modules), and moving it would change production ownership in a test-only change.
- **MSW.** See the proposal: the clients already take a transport.

**fast-check proof of fit, part of task 3.** Port `raw-output-property.test.ts` (400 seeds) to the `sequence` module, then reintroduce the defect it was written to catch. The candidate defect and its commit are identified from that file's history before porting. The port is accepted if the `ci` profile finds the defect and the failure output replays it with one command. If not, the `sequence` module wraps the existing mulberry32 loop instead, with the same profile and output contract, and fast-check is not added.

### Moving the files

A one-off script, `tooling/test-placement/move.mjs`, is committed with the move PRs and deleted in the final PR:

1. It takes a reviewed classification table: `tooling/test-placement/classification.json`, one row per file with its kind, environment and area. The table is generated from the import signals the analysis used, then corrected by hand.
2. It runs `git mv` for each row.
3. It rewrites relative `../support/` and `./support/` imports, and `new URL('…', import.meta.url)` fixture paths, for the new depth. `#/` imports need no change.
4. It rewrites path references in every non-archived Markdown file, `run-media-pg.cjs`, `lint.yml`, `ci_paths.py` and `knip.json`. This includes the twelve active OpenSpec changes, `intake-server/TESTING.md`, `src/agents/ARCHITECTURE.md` and `docs/tech-debt.md`. Archived changes keep their historical paths.

A rename-only commit lets Git's rename detection carry edits from other branches onto the moved file. A test that another branch adds in an old directory after the move fails the placement check, and its author moves it.

### Splitting the outliers

Task 4 splits five files by behaviour onto the kit:

- `synthetic-lead.test.ts`
- `App.test.tsx`
- `pg/stage-outputs.test.ts`
- `ProcessingWorkspace.test.tsx`
- `RecordsStage.test.tsx`

Each resulting file covers one behaviour area, and the shared helpers move into support. The guideline is a file a reviewer can read in one sitting, about 1,500 lines; it is not enforced.

Where a feature test only checks a rule that a pure function or repository owns, the case moves down to a unit or integration test of that function. One feature test of the wiring stays.

For `App.test.tsx` specifically:

- the 17 `fetch` stubs become the fake transport, which closes #418, #456 and #557;
- the real-time waits become fake timers;
- the full-`App` tests that time out under load (#419) split so each file's mount cost fits its budget.

### End-to-end layer

New private workspace package `e2e/` (`@invimport/e2e`) with `@playwright/test`, pinned exactly.

- **Servers:** Playwright's `webServer` array starts two servers:
  - an intake server with a migrated database and its runner, using the owned inventory fake and the stand-in agent dispatcher that `tests/support/manual-process.ts` and `tests/support/stand-in-dispatcher.ts` already provide;
  - `vite preview` of the built UI.
- **Database:** CI uses the job's PostgreSQL service. Locally the server uses `bench-intake-test-pg` through `pnpm db:intake`.
- **Journeys:**
  1. Bootstrap, then create a batch and capture a line.
  2. Upload a photo and see its thumbnail, using the host test decoder.
  3. Save agent settings.
  4. Review Records, then apply them to the owned inventory fake.
  5. Load every route, including Settings and Agents, and run the request-target check against the real bootstrap. This replaces `check-request-targets.cjs`'s standalone Vite server and closes #497.
- **Screenshot proofs:** the static pages in `frontend/tests/fixtures/*.html` and the masthead-mask check become Playwright screenshot tests. Their baselines are generated and checked only in the pinned Playwright CI container image. `check-screenshots.cjs`, `check-masthead-mask.cjs` and `chrome.cjs` are then removed.
- **CI:** a new `e2e` job in `test.yml` runs when `ci_paths.py` selects frontend or intake, and nightly in `deep.yml`. It is a new job name, so nothing existing in branch protection changes; Mitch decides whether to make it required.

The proof of fit comes first: journey 1 alone, in CI. If the servers cannot start within the job's limits, the layer stops at that journey and the finding is recorded.

### Testing documentation: one root file and one per package

| File | Owns |
| --- | --- |
| Root `TESTING.md` | The taxonomy, "where does my test go", the run profiles, the budgets, the kit's purpose and the cross-package commands. It is linked from `AGENTS.md` (Testing), the project map and the root `CODE_GUIDELINES.md`. |
| `intake-server/TESTING.md` (rewritten) | Its layout, scripts and tiers, the test server, the decoder choice and its discriminating-case rules. The material from today's file that applies to every package moves to the root. |
| `frontend/TESTING.md` (new) | Its Vitest projects, render helpers, the fake transport and builders, and its timer and restoration rules. These move out of `frontend/CODE_GUIDELINES.md` "Tooling and tests", which links to it. |
| `contracts/TESTING.md` (new) | Contract, unit and deep tests, the builders it exports and how they validate. |
| `media-decoder/TESTING.md` (new) | Unit and local integration tests and the decoder fixtures. |

- **Each package file links to the root** and does not restate it. Rules that apply everywhere live only in the root.
- **`AGENTS.md`'s "read the code guidelines first" list** gains the testing files: the root file, plus the file of each package the work touches. Guidelines files keep coding rules and link to testing files for test rules.
- **The two new packages** document their use in their README, because testing is their whole purpose. Those are `test-kit` (its modules) and `e2e` (its journeys and how to run them locally).
- The Python backend is out of scope and gets no file here.

### CI and plumbing

- **Policy tests:** the CI lint job replaces its list of three intake tests with `pnpm test:policy`, which runs every package's policy tests.
- **Typecheck:** `test.yml` drops its typecheck steps, which the `lint.yml` `typecheck` job already runs.
  - The "Require CI checks to pass" ruleset names jobs, not steps: `Changed paths`, `Test / Backend`, `Test / Frontend`, `Test / Intake contracts and HTTP`, `Test / Shared workflow sync`, `Lint / Backend`, `Lint / Formatting`, `Lint / Markdown`, `Lint / TypeScript`, `Intake database / Intake PostgreSQL` and `Intake database / Intake process` (read 2026-12-11).
  - Removing steps inside those jobs keeps every required check. The jobs keep their names.
- **Tooling tests:** `test:tooling` runs every `tooling/tests/*.test.{cjs,mjs}` by glob and replaces the hand-kept `test:dev` list. The existing named scripts stay as aliases. This puts `test:formatting`, which runs nowhere in CI today, into CI.
- **Deployment smoke scripts:** the shell smoke scripts get a `test:deployment:smoke` script and a section in `tooling/deployment/README.md` stating that they are manual qualification. They stay out of CI because they need a paired VM or Docker Compose.

## State, authority and failure behavior

None of this applies: the change adds no persisted state, checkpoint, `memory` field or outbox record, so the design has no state table.

- **Authority:** the end-to-end layer and fakes use owned fakes and stand-in agents only. Nothing contacts a real inventory or provider (`intake-server/TESTING.md`).
- **Failure behavior that matters:**
  - A move must not drop or skip a test.
  - A placement rule must not let an expensive test into the unit run.
  - Profiles must not lower CI seed counts.

  The verification below covers each of these.

## Verification strategy

| Claim | Check | Boundary it establishes |
| --- | --- | --- |
| A move keeps every test | Before and after each move PR, collect test names and pass/skip/todo counts from the JUnit and Vitest JSON reports of every tier, then diff them. The multisets must be identical. | Fast tiers locally; PG and process tiers through CI's JUnit artifacts on the base and the PR |
| Placement rules catch what they claim | `tooling/tests/test-placement.test.mjs` runs each ESLint rule and the check script against fixture files that break exactly one rule each, and against a valid control | The rules and the check, not the classification's accuracy |
| The classification is right | The check passes on the moved tree; a reviewer reads `classification.json` | Grep-based and reviewed, so not proof that every file's kind is ideal |
| Budgets and profiles | Unit tests of `report.mjs` and `profile` over recorded reports; a CI run shows `ci` seed counts equal to today's | CI measurement on one runner image |
| Kit helpers | Their own unit tests. `owned` is tested with disposers that fail and that wait. The fake pool is tested with unknown SQL. | In-memory behaviour |
| Builders produce real states | Each builder's output validates. The revision-to-cursor rule is checked against a PG functional test that commits Capture edits and reads the head. | Server behaviour cited and checked once at the real seam |
| Parity vectors | The server unit test over the vectors fails when one expected value is changed (mutation) | Server rule against the shared table |
| fast-check fit | The ported harness finds the reintroduced historical defect in the `ci` profile and replays it from the printed `{ seed, path }` | One harness; others are proven as each is ported |
| Splits keep coverage | Name multisets as for moves, plus the added unit cases; spot mutations of one rule per split file still fail a test | Per split file |
| End-to-end | Each journey passes in CI, and journey 1 fails when its API route is broken on purpose | Real browser, server and database; inventory and agents are owned fakes |

Commands per PR:

- the owning package checks (`pnpm test`, `pnpm typecheck`, `pnpm lint`);
- `pnpm test:frontend`;
- `pnpm test:intake`;
- only the PG and process files a PR changes beyond renames;
- the full PG and process tiers through CI.

## Migration, rollout and recovery

No runtime effects. Each PR can be reverted on its own until its dependants merge.

- **Rollout order:**
  1. Taxonomy, lint rules and the report-only budget report.
  2. Moves, which also switch on placement and unit budget enforcement.
  3. The kit.
  4. The splits.
  5. End-to-end.
- **Coordination with in-flight work:**
  - Each move PR is rename-only plus path rewrites. It should merge on the day it is green, to keep the window for conflicts short.
  - The PR body lists the old-to-new directory mapping, so authors of other open branches know where their new tests go.
- **Retained effects:** archived OpenSpec changes keep their historical test paths on purpose.

## Risks and open decisions

- **Classification errors.** Some files will land in the wrong kind. The placement check catches the expensive mistakes (a database or process in a unit or local file); cheaper mistakes are fixed when found.
- **Budget flakiness.** CI machines vary, which could make budgets flaky. The mitigations are twice the 95th percentile, enforcement only for unit and component files, and an allow list with issue references.
- **fast-check fit is unproven.** The custom harness is the fallback, decided in task 3.
- **End-to-end stack startup in CI is unproven.** Journey 1 proves it first.
- **Open (Mitch):** whether the new `e2e` job becomes a required check once it is stable. The recommendation is yes, after two weeks without a flaky failure.
- **Open (Mitch):** when the move PRs merge relative to other in-flight changes. The recommendation is the day each is green.
