# @invimport/e2e

**Purpose** — Help maintainers use the browser journey suite within its intended boundaries.

**Include** — Local guidance on isolated browser journeys and local verification and how to interpret the results.

**Exclude** — Read [testing policy](../TESTING.md) for general test selection and [architecture](../ARCHITECTURE.md) for application ownership.

The end-to-end layer: Playwright journeys that drive the built UI in Chromium against a running intake server and PostgreSQL. It is a workspace package for tests only. The [root testing guide](../TESTING.md#kinds-of-test) says what an end-to-end test is for; test a rule at a lower kind first.

## Journeys

Each journey is one file in `journeys/`. They run one at a time against one server, started fresh for the run.

| File                   | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `capture.spec.ts`      | A new batch keeps a note captured in it across a reload                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `media.spec.ts`        | An uploaded photo is decoded and its thumbnail loads                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `settings.spec.ts`     | Changed agent settings are saved and still show after a reload                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `review-apply.spec.ts` | The seeded batch's Records show; a lot's flagged problem stops it in Changes until it is resolved; then the lot is reviewed, approved and added to the owned inventory fake                                                                                                                                                                                                                                                                                                        |
| `routes.spec.ts`       | Every route mounts its own page, no API read is refused or broken off (other than by the next route's navigation), and the page requests nothing outside the origin's `/api/v1`. Each route waits for something only a successful read renders. Each Settings › Agents subsection link focuses its heading, and one that reads only while in view (Sessions, Web research) reads successfully. Processing's Match step is left out: it shows only for a batch on the `/7` pipeline |

The server seeds one batch with two physical lots, their Records and a problem flagged on Packet A; `support/seeds.ts` reads its ID and refuses a reply without one. `review-apply.spec.ts` is the only journey that changes it. No agent runs: agent output such as Records is seeded.

## Running them

Run from the repository root. The local route starts `bench-intake-test-pg` and passes its admin configuration on, as the intake test tiers do:

```sh
pnpm db:intake e2e                         # build the UI, run the journeys, then the teardown test
pnpm db:intake e2e test:journeys           # the journeys only, against the last build
pnpm db:intake e2e test:journeys -- -g photo   # one journey by title; later arguments go to the script
pnpm db:intake e2e test:fixture            # the fixture teardown test only
```

`test` builds the UI into `frontend/dist` first; `test:journeys` serves whatever is there. `test:journeys` runs `playwright test` through `scripts/journeys.cjs`, which also fails the run unless the fixture stopped cleanly and exited, since Playwright exits 0 whatever its web server's shutdown does.
It passes Ctrl-C and other stop signals on to Playwright. After Playwright exits it drops any fixture database or role that a killed fixture left behind.
Chromium's headless shell must be installed once for the pinned Playwright: `pnpm --filter @invimport/e2e exec playwright install --only-shell chromium`.
A failed journey keeps its trace in `e2e/test-results/`; open it with `pnpm --filter @invimport/e2e exec playwright show-trace <trace.zip>`.

The server listens on `E2E_APP_PORT` (default 4350) and serves its seeds on `E2E_READY_PORT` (default 4351). If either port is taken, the run fails before any journey starts; it never reuses a running server.
The fixture holds the seeds port from its first step, answering 503 until it is ready, so a second run started meanwhile fails before it allocates anything.
Playwright treats the fixture as ready only when the fixture it started prints `ready at`, never on an answer from a port, and the fixture waits for its web child's `web_ready` line before it sends that child a request.

## The fixture

`playwright.config.ts` starts `intake-server/tests/fixtures/e2e-server.ts` as its `webServer`. The fixture:

- allocates an isolated database the way the intake test tiers do;
- starts the web server and the manual runner with the owned inventory fake, and a media consumer on the host test decoder;
- seeds the batch, then serves the seeds and prints `ready at`.

One lifecycle owner (`intake-server/tests/support/startup-owner.ts`) records each resource as it is made. On `SIGTERM` or `SIGINT`, or when the process that started it is gone, it stops new acquisitions, waits for the one in flight, then releases everything in reverse order: the media consumer, the decoder, the runner and web children, the database, and last the readiness listener, so the port stays held until the database is gone.
Playwright stops it with `SIGTERM` to its process group. The web and runner children run in their own groups and watch the fixture, so that group signal reaches only the fixture, which then stops them; a runner that ended by a signal, or with a failure, fails the run.
A release that fails stops the releases there, keeps what was acquired before it, and fails the run, as does a fixture that never exits.

`tests/fixture-teardown.test.ts` proves that: after a passing run, a failed journey, a setup failure after the database exists, a signal during an acquisition, a signal before readiness, a parent killed outright, a test driver interrupted while its fixture runs, and a second interrupt while the fixture is stopping, no fixture process is left and the database is gone.
A release that fails makes a passing run fail, a server already listening on the port receives no journey request, another run's fixture on the seeds port, even one that becomes ready, makes a run fail before it allocates and is never asked, a listener that takes the app port after the fixture checks it is never sent a request, and a fixture whose launcher is gone before it starts watching (it is given its parent's PID at launch) allocates nothing.

## In CI

`Test / End-to-end` runs `node e2e/scripts/ci.cjs` against the disposable test database (`tooling/intake-test-pg/start-ci.sh`) when `ci_paths.py` selects the frontend, the intake server or `e2e/`.
That script builds the UI, runs the journeys and the teardown test, and forwards a cancel signal to the step in flight so the fixture can stop.
It keeps failure traces as the `e2e-traces` artifact. `deep.yml` runs it nightly too. It is not a required check yet; that is decided once it has run without a flaky failure for two weeks.
