# Intake test infrastructure

**Purpose** — Diagnose a selected test run or maintain CI isolation.

**Include** — Named files, time limits, database lifecycle, VM image matching and decoder requirements.

**Exclude** — Choose the tier in [testing](TESTING.md) and read [fixture guidance](tests/fixtures/README.md) for simulated inventory behaviour.

Run only affected files locally. Leave complete integration and functional tiers to CI. Use a disposable database. Review [cleanup](#the-test-server) before invoking the launcher.

## Named files

**Named files run through the launcher.** `scripts/run-test-files.cjs` takes test files and runs each under the runner that owns it, serial files last and one at a time.
`test:files`, `scripts/run-media-pg.cjs`, CI's Deep jobs and the host-decoder contention check all call it, and `tooling/tests/direct-runner-calls.test.mjs` fails a new script or workflow that starts a runner on named files itself.

- Usage, from `intake-server`: `node scripts/run-test-files.cjs [--name-pattern=<regex>] [--concurrency=<n>] [--timeout=<ms>|none] [--no-sweep] [--checkout=<dir>] [--] <file>...`.
  Cases get the two-minute deadline unless `--timeout` names another, and files run two at a time unless `--concurrency` says otherwise.
- It prints one line per file, `test-file <pass|fail> <file> runner=<runner> passed=<n> failed=<n> skipped=<n>`, and exits non-zero when a file failed.
- Every test loads `tests/support/quiet-logs.ts` first, so a record the test does not capture is written nowhere and needs no clock: every Vitest project loads it as a setup file (`tooling/test-placement/node-projects.cjs`), and `test:functional:mounted` and this runner preload it with `--import` for the files on the built-in runner.
  A test that reads records calls `captureLogs` from `tests/support/logs.ts`. A `vm-mounted` file started directly, with `npx tsx --test <file>`, has no preload and writes its records to stderr; add `--import ./tests/support/quiet-logs.ts` to match the script.
- The stale-database sweep runs once, with the first files that reach the database, unless `--no-sweep` is given. A selection of unit and policy files needs no database and is not swept.
  A `--checkout` without a launcher is swept before its first file whatever the file's kind, unless `--no-sweep` is given, because its files may be named by directory.
- With `--name-pattern` the placement guard still refuses what the file's kind may not do, but a functional file is not required to start a process, because one selected case may rightly start nothing. The run fails when the pattern ran no case.
- `--checkout` names another checkout to run the files in. One with its own launcher is handed the selection. One without is run with the built-in runner directly, one file at a time, with no placement guard.

CI reports every kind under **Intake Tests**. **Policy** is one job. **Unit**, **Integration** and **Functional** run in shards named for the kind, such as **Unit (1/2)**, **Integration (2/5)** and **Functional (serial)**.
Unit's shards are `test:unit --shard=<index>/2`. Each leaves its own timings for **Test speed**, as `test-speed-intake-unit-1` and `-2`, and Policy leaves `test-speed-intake-policy`.
Use the failed job to rerun just that kind or shard. The checks named **Unit**, **Integration** and **Functional** alone are the rollups, and they are the required ones.

The files the VM smoke tests mount over an app image (`tests/support/processing.ts`, `tests/support/vm-smoke-world.ts` and the `vm-mounted` tests) call the server with its current signatures, so the image must be built from the same checkout as the tests.
An image built while those functions took a logger or a clock fails on its first call.

## Distinct test tiers

Every intake-server test script runs with a default test-runner timeout of [two minutes](../docs/test-runners.md#hang-limits), for cases and hooks alike. A test with no `timeout` option gets it and a finite `timeout` replaces it, so a test stalled on asynchronous work fails with its name.
It is not a process or suite deadline: it cannot interrupt blocked synchronous code or stop a child process the test started. Code that can block the event loop still needs a process deadline.

Under the built-in runner, a `timeout: Infinity` inherits its parent's timeout: a top-level test still gets the default, a test inside a `describe()` without a timeout gets no timer of its own, and a `t.test()` subtest gets its parent test's.
An enclosing test or suite can still cancel its descendants when its own deadline passes. Under Vitest, a `timeout` on a `describe()` is the deadline of each case inside it, not of the suite.

| Tier                       | Command                                            | Required environment and assertion boundary                                                                                                                                                                                                                                              |
| -------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contracts, unit and policy | `pnpm test:intake`                                 | No DB, Docker, key or inventory service. Real HTTP parser/serializer and ephemeral owned HTTP endpoints, plus explicitly injected bootstrap settings. Fixture echo/CSRF routes are test-only and never application routes                                                                |
| Generation and types       | `pnpm contracts:check` and `pnpm typecheck:intake` | Reproducible artifacts and TS consumer compatibility; not evidence of runtime validation or inventory authorization                                                                                                                                                                      |
| Real PostgreSQL            | `pnpm db:intake test`                              | Starts the disposable test server (below) and creates/drops randomized test databases on it. Exercises reviewed migrations, constraints, transactions, grants, exact driver scalars/bytes and lock conflicts                                                                             |
| Real worker process        | `pnpm db:intake test:functional`                   | Same isolated database setup; actual pinned DBOS public API, killed/reaped child, version rejection and recovery. Includes bounded DBOS qualification plus T03/T04 supervised persistent-fake effects, ownership, ACK-loss and restart cases; no actual InvenTree mutation qualification |

The real-VM smoke functional tests (`tests/agents/shared-vm-capacity.functional.test.ts`, `-admission`, `-gate-cancel`, `-ask-resume`, `-raw-output-vm` and `-greeting-cancel`) skip unless `INTAKE_TEST_VM_LIFECYCLE` selects their mode, so the functional tier reports them as skipped; a skip is not VM qualification.
`tooling/deployment/tests/dispatch/smoke.sh` runs them against a real paired VM, one mode at a time, as the [deployment README](../tooling/deployment/qualification.md#turn-lifecycle-scenarios) describes.

CI runs both tiers whenever a change selects the intake checks, as parallel jobs that each start a fresh disposable PostgreSQL container (`tooling/intake-test-pg/start-ci.sh`): the PG files in five shards, the parallel functional files (`test:functional:parallel`) in three and the serial files with the `vm-mounted` ones (`test:functional:serial`) in one.
`INTAKE_TEST_SHARD=<index>/<total>` selects one duration shard of `test:pg` and `test:functional:parallel`; unset, they run every file.
The assignment uses the seconds in `tests/shard-durations.json`. A file with no recorded time takes the median of the files that have one.
When it does not run, it reports as skipped; a skipped CI job is not PG or functional qualification. Explicit service allocations use `pnpm --filter @invimport/intake-server test:pg` / `test:functional` with `INTAKE_TEST_ADMIN_URL` naming a loopback `/postgres` database, `INTAKE_TEST_ALLOW_CREATE_DATABASE=owned-sandbox` and, for any server but the shared development one, `INTAKE_TEST_PG_CONTAINER` naming the container whose `pg_dump` and `pg_restore` the backup tests run.
They must fail loudly if required configuration/services are absent. Unit and policy results provide no PostgreSQL or functional qualification.
If a future opt-in check can skip, report its skip and unresolved capability explicitly; do not silently select another DB or reinterpret an unavailable service as success.
No suite auto-loads dotenv. See the [service ledger](README.md#shared-development-service-ledger) before allocation/restart experiments.

Each shard writes a JUnit report and its case list, which CI asks for under both runners' names: `TEST_VITEST_JUNIT` and `TEST_INVENTORY` for a Vitest run, `INTAKE_TEST_JUNIT` and `INTAKE_TEST_INVENTORY` for a built-in one.
`test:functional:mounted` writes its two files beside the serial job's own, with `.mounted` added to each name, and the job joins them into its report with `tooling/test-placement/merge-reports.cjs` before it uploads.
It also uploads the commit's list of test files (`node tooling/test-placement/node-collection.cjs --list`). After the integration shards finish, the Integration job publishes their combined report on the workflow summary and fails unless every one of those shards succeeded.
It also fails unless the files in the shards' case lists are the tier's files in that list, each in one shard, so a shard run twice or left out fails the check.
A tier baseline may measure a commit from before that list existed: its shards say so, and its rollup then says the files are not checked.
The Functional job does the same for the three parallel functional shards and the serial one. Each of those jobs is skipped only when the change does not select the intake checks or the pull request is a draft.
Otherwise it runs whatever happened to its shards, a cancelled run included, and fails unless every shard passed and uploaded its report.
In the Actions list, every intake job is nested under Intake Tests, beside Test.

### The test server

`pnpm db:intake test` and `test:functional` run against `bench-intake-test-pg`, a PostgreSQL 17 container of its own (`tooling/intake-test-pg/compose.yaml`, loopback port 55434), not the shared development server.
They start it if it is not running and never recreate a running one, because another checkout's tier may be using it. Like `pnpm db:intake e2e`, they never read root `.env`.
Each runs its whole tier and refuses arguments. To run named files, use `pnpm db:intake test:files <files>`.

- It has 3 CPUs, 3 GiB of memory and 200 connections. Set `INTAKE_TEST_PG_CPUS` before it starts to change the CPU count; to apply a change, remove the container with `docker rm -f bench-intake-test-pg` while no tier is running.
- Its data lives on a 2 GiB tmpfs with `fsync`, `synchronous_commit` and `full_page_writes` off. Everything on it is disposable: stopping the container loses it, and the next tier rebuilds the template.
- Its admin secret is chosen when the container is created and read back from the container's configuration, so every checkout uses the same one whatever its `INTAKE_DEV_STATE`. When two checkouts start it at once, the one that loses the race uses the other's container.
- CI starts the same image and server settings with `tooling/intake-test-pg/start-ci.sh` on `127.0.0.1:5432`. It has 2 CPUs rather than 3, because a GitHub-hosted runner has 4 and the test processes share them, and a 256 MiB `/dev/shm` rather than Docker's 64 MiB default.
  Memory, the PID limit, the tmpfs and durability match this container. The workflow URL's password is the disposable `ci-owned-disposable-only`, and the script publishes the container name as `INTAKE_TEST_PG_CONTAINER`.

#### Running beside the server

`pnpm db:intake test:files --beside-pg <files>` runs integration files in a container on the test server's network (`scripts/beside-test-pg.cjs`). From the Mac, Docker Desktop's port forwarding adds about half a millisecond to each statement.

- Use it for several database-heavy files. Starting it costs a few seconds, so one small file is no faster. It gains nothing where Docker runs natively, and CI doesn't use it.
- It refuses functional files, which start processes and read the host.
- It copies tracked files as they are now, and new code files. Stage any other new file a test needs, such as a fixture. Docker must be local. A file a test writes stays in the copy.
- One run at a time, whatever the checkout. A second is refused; run it without the option.
- The `bench-intake-test-beside` volume holds the copies and their Linux packages. A copy unused for a week is dropped. Remove the volume at any time with `docker volume rm bench-intake-test-beside`.
- It passes on `CI`, `TEST_PROFILE` and the settings the tests read to seed, limit, trace or replay cases, so a file runs the cases it would on the host.
- Its databases carry a marker in their names (`INTAKE_TEST_PROCESS_SPACE`). Cleanup drops a sealed batch database when its process is gone, and the container and the host cannot see each other's processes.

The PostgreSQL tier runs four test files at a time and the functional tier two. Each file uses its own random databases, roles, ports and temporary directories.
Functional-tier files each start several children with real deadlines, so they run two at a time; on an overloaded machine (load well above the core count) four at a time made two checkpoint waits time out.
Files in the `serial` tier (`*.functional.serial.test.ts`) run afterwards, one at a time, and only if the rest pass: `dev-stack` rewrites a checked-in source file to force reloads, `dev-environment` runs a supervisor that watches the same tree, `media-resources` asserts tight container timing, and `host-decoder-supervisor` times how soon a host test decoder ends after its test process is killed.
Put a new test there if it changes the checkout or shared host state, or measures wall-clock time. With PostgreSQL on its own server, the tiers are limited by host CPU: six PG files at a time measured no faster than four on a shared, busy machine, so four stays the default, and `INTAKE_TEST_CONCURRENCY=6` may help on an idle one.
Set `INTAKE_TEST_CONCURRENCY=1` to run every file one at a time, for example when the machine is busy or when investigating an ordering problem; it reduces CPU load, not connections, which peak at about the same count either way (see the [service ledger](README.md#shared-development-service-ledger)).
`scripts/run-media-pg.cjs` still runs its suites one file at a time; its `all-functional` suite runs the serial files last.

Test databases are cloned, not migrated. The first file that needs a migrated database builds `intake_template_<digest>`, named after the migration files, `src/operations/migrate.service.ts`, `src/operations/migrations.repository.ts` and `src/operations/migration-files.ts`.
It is built in a staging database under an advisory lock. The build checks that the applied migration ledger matches the files it hashed, then flags and renames the staging database in one transaction, as a template that refuses connections.
Every later `isolatedDatabase()` clones it, which costs about as much as creating an empty database; replaying every migration was most of the cost of allocating a database.
Each clone then gets a new media store identity, because migration `0005` generates that identity once per database. A schema change gets a new template on the next run, and a clone whose template another checkout has dropped rebuilds it once.
Templates are shared by name across checkouts, so every run must use the same admin role (`postgres`, which both wrappers use): a clone keeps the builder's ownership of the objects it copies.

`isolatedDatabase({ migrate: false })` is not cloned: it gives historical-upgrade fixtures an empty database.
`pnpm dev` does not use `isolatedDatabase`. `src/dev/retained-database.ts` makes its `intake_dev_*` databases and migrates each in full, because they outlive the run.

`formedBatch` seals its lead in `intake_formed_<pid>_<id>` and clones that database for a later call in the same process with the same options.
The effects fixtures (`fifthEffectsFixture`, `fourthEffectsFixture`) do the same with the batch `seedCapture` makes, before any run.
Their clones get their own fake, gate, blob root and roles, and the deployment row takes the address of the clone's fake. So the IDs in two of them are equal, and a test that changed one still finds the other as it was seeded.

A `formedBatch` clone gets its own roles, and a copy of the lead's `synthetic-lead.json`, because a later turn of that lead continues from the checkpoint rather than from the database.
A call that passes a fixture, a blob store, real image bytes, or a hook during the lead forms a database of its own, because those change the lead or keep bytes outside it.
Copies share the source's media store identity. `formedBatch` writes no blobs, and each effects clone writes to a blob root of its own. The worker drops its own sealed databases when the test runner stops it, and that drop does not take the sweep lock, so two workers stopping together each drop their own.
Vitest stops a fork with SIGTERM after that stop hook, so `beforeExit` does not run there. The run's global teardown drops a sealed database whose process is already gone, and a later process drops one whose pid is gone.

`tests/support/global-setup.ts` drops `intake_test_*` databases that interrupted runs left behind. It runs before `test:pg` and `test:functional:parallel`, as the global setup of the `integration` and `functional` projects, but not before the serial files, the `vm-mounted` files or `scripts/run-media-pg.cjs`.
A project leaves it out when `INTAKE_TEST_NO_SWEEP` is set, which is how `test:functional:serial` runs without it and how the launcher keeps a later step from sweeping again.
It drops a test database only when it has no connection and its `PG_VERSION` file is more than 72 hours old, which is when it was created, not when it was last used.
Ages are read from the default tablespace, so a database stored in another tablespace is only dropped if it is invalid.
Databases carry no owner lease, so the age limit stands in for one. It assumes no tier or manual browser fixture session lasts 72 hours; a browser fixture can hold a database without an open connection between web-child restarts.
Under the template build lock, the sweep also drops templates for other migration digests that are more than 7 days old, and any unconnected template staging database, which can only be left over from an interrupted build.
An otherwise eligible database that an interrupted drop left invalid (`datconnlimit = -2`) is dropped whatever its age, because PostgreSQL allows nothing else on it.
The current digest's template is never swept; if it is invalid, the next build drops and rebuilds it. If a template build holds that lock when a tier starts, global setup leaves templates for a later run rather than waiting.

The sweep does not touch four kinds of leftover. `intake_restore_*` databases are left because a real restore uses the same name.
`intake_dev*` databases belong to the dev stack. `intake_formed_*` databases are the sealed batches above; the worker that created one drops it when the runner stops that worker, and the sweep leaves it so a running file can keep cloning it.
Generated roles are left because dev setup creates roles with the same names, and a sweep could drop one between its creation and its first grant.

### Which decoder a test uses

Integration tests start no child processes, so pick the lightest stand-in that matches the claim:

- **SQL seeding**: `seedReadyVersion` for a ready version without a preview (such as an attachment), or direct `media_decode_result` and `media_preview` rows when the test reads a page (such as the inbox thumbnail).
- **In-process stand-in dispatcher** (`installInProcessDispatcher()` from `tests/support/stand-in-dispatcher.ts`): when a test exercises `media-decode/1` or `media-renditions/1` logic (such as backfill, rendition routes or rollback) without testing container isolation. Rows decoded in process record `IN_PROCESS_DECODER_IMAGE` (`sha256:1a10…`) in `decoder_build`.
- **Image-operations fake** (`fakeImageOperations()` from `tests/support/fake-image-operations.ts`): when a test exercises `SessionImageOperations` tool rules, budgets, citations or group coordination without pixel rendering.

A functional test that needs decoded media only as setup, such as a Part attachment or a Processing input, uses the host test decoder.
Call `installHostDecoder()` from `tests/support/host-decoder.ts` in a `before` hook, pass its `image` to `decodeQueuedMedia` or `decodeNext`, and call `restore()` in `after`.
It starts a dispatcher for that test file, which runs the real decoder program and output parsers as a plain host child, and points `INTAKE_MEDIA_DISPATCH_SOCKET` at it.
Such a test needs no decoder image, no decoder container and no host-wide dispatcher, so other test runs cannot hold it up.
Rows it decodes record `HOST_TEST_DECODER_IMAGE` (`sha256:7e57…`) in `decoder_build`.

The host child gets the container's Node flags, output bound and 25-second deadline, and a supervisor ends it if the test process dies. It has none of the container's memory, CPU, network or filesystem limits, so it is not an isolation boundary.

The host decoder tests need a PID 1 that reaps orphaned processes, as a normal host or CI runner has; in a container, start it with `--init`.

A test about the decoder itself, its container isolation or resource limits, admission or dispatching uses the Docker decoder with `INTAKE_MEDIA_DECODER_IMAGE`, as `src/media/media.functional.test.ts`, `src/media/media-admission.functional.test.ts`, `src/media/media-busy-decoder.functional.test.ts` and `src/media/decoder-runner.functional.test.ts` do.
`tests/qualification/host-decoder-parity.ts` checks that both give the same readiness, page count, dimensions and rendition sizes for the test fixtures.
