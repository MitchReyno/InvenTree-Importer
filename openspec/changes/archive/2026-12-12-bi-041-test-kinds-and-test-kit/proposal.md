# Change proposal

## Problem and intended outcome

The TypeScript tests are grouped by the environment they need, not by the kind of test they are. `intake-server/tests/` means "no database", `tests/pg/` means "needs PostgreSQL" and `tests/process/` means "starts real workers". Nothing says whether a file is a unit test, an integration test of one seam or a functional test through the public API. Each directory mixes kinds, so:

- The fast suites are not fast. There is no set of cheap, deterministic tests to run while iterating, and the slowest tests sit in the suites meant for the inner loop.
- Rules are mostly checked at the feature level, through the HTTP app or a rendered page. Every wiring or UI change then edits large feature suites, and new work adds about twice as many test lines as source lines.
- Each file builds its own seeded generators, fixtures and fakes, and the frontend's fakes copy server rules by hand, so they can drift from the server.
- No automated test runs the real UI against the real intake server.

The outcome sought is a suite where each test's kind is visible from its path and checked by lint, a unit run that finishes in seconds, one shared test kit for the patterns the project already requires, and a few end-to-end journeys at the top. Existing behaviour coverage is kept; this change reorganises and adds tests, it does not change product behaviour.

## Change identity and linked items

- Change name: `bi-041-test-kinds-and-test-kit`. Branches and subjects use it, for example `test/test-kinds-and-test-kit-intake-moves` and `test(test-kinds-and-test-kit): move intake tests by kind`.

- Linked item: BI-041 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).

- Known issues this change fixes (each delivering PR says `Fixes #n`):

  | Issues                                                   | Fixed by                                                                                              |
  | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
  | #425 fixtures disposed before their users                | the kit's owned-resource disposal                                                                     |
  | #484 sequence-test timeout under load                    | the sequence test split into top-level chunk tests that keep every seed                               |
  | #418, #456, #557 (#419 reduced, still open)              | the `App.feature.test.tsx` split onto the fake transport                                              |
  | #522, #523                                               | contract-validated builders that advance revisions and cursors as the server does                     |
  | #497 request-target check never loads Settings or Agents | a synthetic bootstrap in the existing check, plus an end-to-end route journey against the real server |

- Related known issues this change does not close:
  - \#414, the before-and-after timing of the full tiers around the host test decoder. Task 1's per-tier CI measurement is a current snapshot, not that comparison.
  - The flaky process and real-time tests (#390, #391, #392, #426, #505, #513). They move into a tier that matches what they start, but their races are their own.
  - The sequence-oracle gaps (#398–#401, #482, #503, #536, #551, #552, #467, #470). The shared harness makes these cheaper to fix, but each needs a domain change.
  - The missing real-boundary tests (#408, #416, #421, #468, #499, #509, #524, #531, #537), which the "one real test per seam" rule covers going forward.
  - The deployment smoke-script defects (#477, #478), which stay with VM qualification.

## Current behavior and evidence

These counts were measured on `main` at `1f428c9f` (2026-12-11). They come from grep signals plus spot-reading, so expect a few percent of files to change kind when they are moved.

| Location                                     | Files | Unit | Component | Integration | Functional / system | Contract | Policy |
| -------------------------------------------- | ----- | ---- | --------- | ----------- | ------------------- | -------- | ------ |
| `intake-server/tests/` (fast tier)           | 134   | \~68 | –         | \~49        | \~12                | –        | 5      |
| `intake-server/tests/pg/`                    | 115   | 0    | –         | \~37        | \~77                | –        | 1      |
| `intake-server/tests/process/` and `serial/` | 40    | 0    | –         | \~7         | \~33                | –        | –      |
| `contracts/tests`                            | 44    | \~5  | –         | –           | –                   | \~39     | –      |
| `media-decoder/tests`                        | 7     | 6    | –         | 1           | –                   | –        | –      |
| `frontend/src`                               | 262   | \~75 | \~150     | –           | \~35 feature suites | –        | 5      |

- **The fast tier mixes kinds.** It contains about 15 files that spawn child processes. `startup.test.ts`, `media-startup.test.ts` and `inventory-credential.test.ts` start the whole server. Some tests sleep for real: `credential-routes.test.ts:246` waits 11.5 s.
- **`pg/` is mostly functional tests.** About two thirds drive the Fastify app over loopback through `manualFixture().http`. `pg/capture-process`, `pg/inventory-credential-process` and `pg/live-bounds-process` spawn `src/main.ts` through `tests/support/capture-process.ts`, so they are really process tests.
- **Measured run times (2026-12-11, local, all passing):**

  | Suite                   | Tests | Wall-clock     | Slowest                                                                         |
  | ----------------------- | ----- | -------------- | ------------------------------------------------------------------------------- |
  | contracts               | 292   | about 2 min    | one equivalence test takes 102 s                                                |
  | frontend                | 2,792 | about 1 m 50 s | `App.test.tsx` (now `App.feature.test.tsx`) 85 s, `AgentsSection.test.tsx` 40 s |
  | intake-server fast tier | 1,299 | –              | single tests of 18–24 s                                                         |

  The intake-server's 18–24 s tests are seeded sequence and process tests.
- **Size and churn.**
  - intake-server has 134k lines of test support against 98k of source. In the last 60 intake-server and frontend commits, test lines added were 2.1 times source lines added.
  - The test files edited most often since September are feature suites: `AgentSessions.test.tsx` (21 commits), `HeaderStatus.test.tsx` (20), `RecordsStage.test.tsx` (18) and `ProcessingOverview.test.tsx` (16).
  - `synthetic-lead.test.ts` is 5,618 lines with 133 tests and about 220 local helpers. `App.test.tsx` (now `App.feature.test.tsx`) was 4,323 lines with 17 separate `fetch` stubs.
- **Duplicated infrastructure.**
  - The seeded generator (mulberry32) is copied 7 times, each copy with its own environment knobs and seed counts.
  - `synthetic-lead.test.ts:5118` lets `SEQUENCE_SEED` override the seed count, so `SEQUENCE_SEEDS` is ignored whenever it is set.
  - `sha` is defined in 8 places, `freePort` in 4 test files even though `tests/support/manual-process.ts` exports one, and a hand-rolled `Pool` in 8 fast-tier files.
  - 23 frontend files build their own `ServerStateProvider` wrapper instead of using `src/test/render.tsx`.
- **Fakes copy server rules.**
  - `frontend/src/test/continuation.ts` reimplements `decideContinuation` from `intake-server/src/agents/session/continuation.ts`.
  - `ProcessingWorkspace.test.tsx:2613` mirrors `principalForLot` and `questionsByJob`.
- **No top layer.**
  - No automated test drives the UI against the intake server.
  - `frontend/scripts/check-screenshots.cjs` uses a gitignored baseline and is not in CI. `check-masthead-mask.cjs` is not in CI either.
  - The Docker smoke scripts in `tooling/deployment/tests/*.sh` are not wired to any script or workflow.
- **Plumbing.**
  - Typecheck and three policy tests run in the Test jobs for code changes, and in `lint.yml`'s `typecheck` job only for static-only changes (`lint.yml:72–103`). This is not duplication, and it stays.
  - The root `test:dev` script lists 22 tooling tests by hand.
  - `frontend/vite.config.ts` sets no `restoreMocks` or `unstubGlobals`, and three files stub globals without restoring them.
  - Vitest's default include also runs `frontend/scripts/*.test.mjs` under jsdom.
- **References that a move must update.** Twelve active OpenSpec changes, `intake-server/TESTING.md`, `intake-server/src/agents/ARCHITECTURE.md` and `docs/tech-debt.md` cite intake test paths. Tests import source through `#/` (1,111 imports), support relatively (296 imports) and fixtures through `import.meta.url` (51 uses).

## Scope and non-goals

In scope, for `intake-server`, `frontend`, `contracts`, `media-decoder` and the Node tooling tests:

1. **Taxonomy and enforcement.** One written taxonomy (unit, integration, functional, system, policy, plus frontend component and feature tests), with the CI tier kept as a separate path segment. Directory layout and file naming per package. A placement check that fails when what a test can start disagrees with its kind or tier. It reads capabilities (database, process, network, Docker, real timers) through support modules, and ESLint flags direct imports for fast feedback. Speed budgets, checked in CI from the JUnit and Vitest reports.
2. **Mechanical moves.** Every existing test moved to its kind, with runner scripts, CI tiers and every document and active plan that cites a moved path updated. No test bodies change apart from import paths.
3. **Shared test kit.**
   - A seeded sequence harness.
   - Contract-validated DTO builders.
   - Common helpers: `freePort`, `sha`, `until` and a fake pool.
   - A contract-checked fake intake transport for the frontend.
   - Shared parity vectors so frontend fakes and server rules are checked against the same cases.
     Existing duplicates migrate onto it.
4. **Splitting the outlier files.** The five largest test files are split by behaviour onto the kit, and some rule checks are pushed down from feature level to unit tests where a unit can observe the rule.
5. **End-to-end layer.** A few Playwright journeys run the built UI against the intake server, PostgreSQL and the existing fake inventory in CI. Moving the local screenshot proofs into that layer is deferred until `e2e` is a required check (see the design's risks).

Also in scope: a deep CI job, scheduled and manually dispatchable, for high seed counts and the slowest equivalence checks; a glob for the tooling tests; CI path selection for the new packages; and Vitest mock and global restoration.

Non-goals:

- The backend Python tests and their runners.
- Changing product behaviour, or weakening any assertion, to make a test cheaper.
- Rewriting the intake-server suite onto Vitest. Both runners stay.
- Real-VM and real-InvenTree qualification, which stay opt-in, as `intake-server/TESTING.md` describes.
- Coverage percentage targets.

Authorization: this plan grants no provider, inventory, deployment or external-messaging authority. The end-to-end layer uses the owned inventory fake, the host test decoder and seeded data only; no agent runs in it.

## Reuse and dependency assessment

The existing stack covers most of this. Directories, ESLint `no-restricted-imports`, Vitest `projects` (Vitest 5.0.5 is locked), the `node:test` runner's sharding and JUnit reporters, and the Ajv validators in `@invimport/contracts` need no new dependency. Three goals could be served by a package:

| Option and version                                                            | Goal fit and strengths                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Limitations, risks and adoption cost                                                                                                                                                                                                                                                          | Primary evidence (checked 2026-12-11)                                                                                                                                                                                                                            | Unknowns / proof of fit                                                                                                                                                            |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **fast-check 4.11.0** (MIT) for sequence tests                                | Model-based testing with async commands (`fc.commands`, `asyncModelRun`). It prints a `{ seed, path }` that replays one failing run, and it shrinks the executed command list. `fc.scheduler` controls when wrapped promises resolve, which is how the project's rule about injecting events between an agent's calls within a turn can be tested directly. `fc.configureGlobal` sets the run count per tier. Framework-agnostic, so it works under both `node:test` and Vitest. | Migrating an existing hand-rolled generator onto it changes the sequences explored, so current seeds stop replaying. The docs site defaults to the 5.x preview; 4.x docs are at v4.fast-check.dev. It is one more dev dependency.                                                             | [model-based testing](https://fast-check.dev/docs/advanced/model-based-testing/), [race conditions](https://fast-check.dev/docs/advanced/race-conditions/), [global settings](https://fast-check.dev/docs/configuration/global-settings/); `npm view fast-check` | Whether it finds the bugs the hand-rolled harnesses found. Task 4 ports one harness and replays a known historical defect before the decision is final.                            |
| **Custom shared harness** (extract the existing mulberry32 loop into the kit) | Keeps today's sequences and seeds exactly; no dependency; tiny.                                                                                                                                                                                                                                                                                                                                                                                                                  | No shrinking, no scheduler; each test still writes its own interleaving logic, which is the part that keeps finding bugs late.                                                                                                                                                                | `intake-server/tests/unit/local/agents/raw-output-property.test.ts:17`, `intake-server/tests/integration/local/agents/synthetic-lead.test.ts:4648`                                                                                                               | None. This is the fallback if fast-check fails its proof of fit.                                                                                                                   |
| **@playwright/test 1.65.2** (Apache-2.0) for end-to-end tests                 | Starts one or more web servers before the run (`webServer`, each with a URL to wait on). Has a test runner, traces, and screenshot assertions with committed baselines. The project's demo-recording skills already use Playwright.                                                                                                                                                                                                                                              | Adds browser downloads to CI (cacheable). Screenshot baselines depend on the platform, so they are generated and checked on the CI image only.                                                                                                                                                | [web server](https://playwright.dev/docs/test-webserver); `npm view @playwright/test`                                                                                                                                                                            | Whether the intake server, serving the built UI from `FRONTEND_ASSETS` with the owned inventory fake, starts within CI's limits; task 8 proves one journey before adding the rest. |
| **Raw DevTools Protocol scripts** (`frontend/scripts/chrome.cjs`, existing)   | Already present; no dependency.                                                                                                                                                                                                                                                                                                                                                                                                                                                  | No runner, waiting, isolation, traces or baseline management; the existing scripts are not in CI, which is part of the problem.                                                                                                                                                               | `frontend/scripts/check-screenshots.cjs`                                                                                                                                                                                                                         | –                                                                                                                                                                                  |
| **MSW 3.0.10** (MIT) for the frontend fake server                             | Intercepts `fetch` in Node with `setupServer` from `msw/node`, and has Vitest examples.                                                                                                                                                                                                                                                                                                                                                                                          | The frontend's clients already take an injected transport (`ApiClientsProvider`, the contracts client `transport`), and only 11 files stub `fetch` directly. MSW would intercept below that seam and add a dependency to replace a few stubs. Its docs do not say how it behaves under jsdom. | [docs](https://mswjs.io/docs/), [quick start](https://mswjs.io/docs/quick-start); `frontend/src/test/render.tsx`                                                                                                                                                 | –                                                                                                                                                                                  |
| **Contract-checked fake transport** (custom, in the kit)                      | Uses the existing injection seam and validates every request and reply with `@invimport/contracts`, which meets the rule that fixtures must be states the real system can produce.                                                                                                                                                                                                                                                                                               | Custom code to maintain; the route table has to be built.                                                                                                                                                                                                                                     | `contracts/src/client.ts`; root `CODE_GUIDELINES.md` "Testing and tools"                                                                                                                                                                                         | Route coverage needed by `App.feature.test.tsx`, checked in task 5.                                                                                                                |

Recommendations:

- **Sequence tests:** adopt fast-check, after one existing harness is ported and replays a historical defect (task 4). Existing harnesses migrate when their files are split, not all at once. The seeds that ever caught a defect stay as fixed regression seeds after each port. If the proof fails, the kit extracts the custom harness instead.
- **End-to-end:** adopt Playwright. The raw DevTools scripts stay: the request-target check uses them, and the screenshot proofs move only in a follow-up, once `e2e` is a required check.
- **Frontend fake server:** use a custom contract-checked fake transport; reject MSW for now.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. The change declares `skip_specs: true`: it reorganises tests, adds test infrastructure and changes CI and documentation, and changes no product behaviour. The test rules live in the root `TESTING.md` and each TypeScript package's `TESTING.md`, not in a product spec.

## Impact and dependencies

- Test files and test support in `intake-server`, `frontend`, `contracts` and `media-decoder`; the Node tooling tests.
- Package scripts in the root, `intake-server`, `contracts` and `frontend`; `frontend/vite.config.ts`; `eslint.config.mjs`.
- `.github/workflows/*.yml` and `.github/scripts/ci_paths.py`. The tier jobs keep their names, so branch protection is unaffected; see the design.
- Documentation:
  - new: root `TESTING.md` (shared taxonomy and rules), and `frontend/TESTING.md`, `contracts/TESTING.md` and `media-decoder/TESTING.md` (each package's layout, commands and local rules)
  - updated: `intake-server/TESTING.md` (rewritten onto the taxonomy), `AGENTS.md` (Testing), root, frontend and intake-server `CODE_GUIDELINES.md`, `intake-server/src/agents/ARCHITECTURE.md`, `docs/tech-debt.md`
  - path references in the twelve active OpenSpec changes that cite test files
- New dev dependencies, pinned exactly: `fast-check` (if its proof of fit passes) and `@playwright/test`.
- Coordination: active changes keep adding tests while this lands. The move PRs are short-lived and rename only, so Git's rename detection carries other branches' edits across. Tests that other branches add in the old directories are caught by the placement check after the move, and their authors move them.

## Open decisions and assumptions

- **Assumption:** the intake-server layout is kind first, then environment. For example, `tests/functional/pg/` holds functional tests that need PostgreSQL. The alternative, environment first, keeps CI globs simpler but hides the kind again. The design records the layout.
- **Assumption:** the end-to-end layer runs only in CI and on demand, not in `pnpm test`.
- **Open:** when the move PRs land. They touch every intake test path, so they are best merged in a quiet window between other changes' PRs. The recommendation is to merge each move PR on the day it is green.
- **Open, decided in task 4:** fast-check or the custom harness.
