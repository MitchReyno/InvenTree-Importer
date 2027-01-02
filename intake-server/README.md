# Bench Intake server

**Purpose** — Start a local intake API with explicit database and target ownership.

**Include** — Bootstrap, restricted capture setup, shared services and the distinction between observation and dispatch.

**Exclude** — Use [testing](TESTING.md) for disposable fixtures, [architecture](ARCHITECTURE.md) for invariants and [operations](operations.md) for recovery.

## Run and check

Use the repository's `.node-version` and `packageManager` pins. Direct entry points use injection. Check the [launcher environment](../docs/development.md#environment-files) before starting. All examples below are run from repository root and use no inventory credentials.

Use only a disposable database for tests. Leave full integration and functional suites to CI. Check ownership and allocation before starting or migrating shared services.

```sh
pnpm install --frozen-lockfile
pnpm dev:intake
# In another terminal: bootstrap safely reports setup_required.
curl --fail http://127.0.0.1:4310/api/v1/bootstrap
pnpm typecheck:intake
pnpm contracts:check
pnpm test:intake
pnpm db:intake status

pnpm db:intake test:files src/header/routes.integration.test.ts
```

The web API alone never starts workers. Health and bootstrap do not verify database readiness or inventory permissions. Keep stable actor, target, context and credential references server-side. Never supply real secrets for bootstrap checks.
Settings saves replacement read tokens in the owner-only `INTAKE_SECRETS_DIR`. For lock errors, first rule out a running owner and follow [token storage](observations.md#header-observation-foundations).

`INTAKE_ORIGIN` must be a canonical `http://127.0.0.1` origin, defaulting to port 4310. Exact Host and Origin checks apply; no CORS is enabled.
Configured bootstrap returns a per-server-start CSRF token; capture/manual commands require that token in `X-Intake-CSRF`, exact Origin and UUID `Idempotency-Key`.
Missing-key bootstrap issues no token. This is development-key attribution, **not** a human login or final permission gate.
`INTAKE_ACCESS_MODE` defaults to `development-key`. In `inventree-login` people sign in with InvenTree; see the [setup guide](../docs/sign-in.md).
Capture/manual web commands mutate only the application database; the web process receives no inventory-write capability.

Direct `pnpm --filter @invimport/intake-server migrate` requires an explicit `INTAKE_DATABASE_URL` for a separate app database using a trusted migration role.
It verifies SQL checksums and serializes migrations under a transaction advisory lock; it never runs schema push or workers.
`pnpm db:intake migrate` supplies the owned local migration credential privately, then grants the separate runtime role only the implemented table/column privileges.
Neither command touches Python state. Direct PG/functional tests require `INTAKE_TEST_ADMIN_URL` naming a loopback disposable PostgreSQL admin database `/postgres` plus `INTAKE_TEST_ALLOW_CREATE_DATABASE=owned-sandbox`.
They fail rather than silently skip or inherit another database. Every test owns and drops a randomly named database, by default an `intake_test_*` clone of a migrated template; the grant test also creates/removes one isolated restricted role.
Before `test:pg` and the parallel `test:functional` files, global setup also drops `intake_test_*` databases that interrupted runs left behind.
[TESTING.md](test-infrastructure.md#the-test-server) lists the fixtures that are not cloned and what the sweep leaves alone. The wrappers supply these settings without printing passwords.
CI should use its own ephemeral PG service, not Docker discovery.

## Explicit manual capture setup

Capture routes register only when `INTAKE_DATABASE_URL` is explicitly injected. Missing database/key/reference is an unavailable/setup state; health/bootstrap do not provision or verify a database.
Build with `pnpm build` before running the integrated UI on 4310. `@fastify/static` serves only the built frontend directory, not repository files or environment data.
Standalone `dev:ui` has no API proxy. Root `pnpm dev` starts the [complete retained local development app](../docs/development.md), including a same-origin Vite HTTP/WebSocket proxy and synthetic workers.

For an allocated feature database only: run reviewed migrations under its trusted migration role; explicitly set the stable actor/target/context configuration and `INTAKE_CAPTURE_ROLE`, then run `node intake-server/scripts/capture-setup.cjs` with the trusted database URL.
This command creates development attribution if absent, verifies existing bindings and grants foundation/capture privileges to the named restricted runtime role.
Restart the web entry point with that restricted role's URL, not the migration credential. It performs no inventory discovery or requests.
The `.cjs` utility deliberately consumes erasable runtime TS via pinned Node's native type stripping. No feature database is automatically allocated, and you need explicit approval before running the shared migration command on shared state.

Optional `INTAKE_READ_ORIGIN` is an explicit fixed server-only target origin. Together with the injected fake/development key it enables bounded semantic reads through the protected read-only transport.
Browser requests accept model plus exact positive PK, never origin/actor/key. The capture read adapter enforces status/JSON/model-PK agreement, 64 KiB body and five-second total read-body deadlines.
Read errors remain unavailable, not absent. No real target is needed for development/tests; tests never load the original inventory `.env` or copy real credentials.
Explicit `dev`/`dev:intake` launchers now accept the current checkout’s selected env file through the [development configuration](../docs/development.md#environment-files) boundary; direct runtime entrypoints still use injection only.
A read observation and a human choice are different retained records. Bounded location, supplier, manufacturer, category, parameter template and Part catalogue search/candidate routes use the same fixed origin and read-only transport: the batch's searchable pickers read them under `/api/v1/batches/:id/catalogue/:model`, and Settings › Batch defaults reads them without a batch under `/api/v1/catalogue/:model`. `/api/v1/batches/:id/categories/:category_pk/mappings` lists the parameter templates one category is mapped to, reading at most two categories at once.

## Shared development service ledger

The local InvenTree stack owns the shared PostgreSQL server. Use isolated databases and roles. See [service ownership](../docs/development.md#local-development-inventree).

| Resource              | Allocation and observed state                                                                                                                                                                                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner / consumers     | `dev:inventree` and `db:intake` share one owned server. Intake apps use isolated databases and roles; InvenTree uses its own `inventree` database, closed to every other role. The PG and functional test tiers run on the separate [test server](TESTING.md#the-test-server), not here              |
| Container / volume    | `bench-inventree-dev-db` / `bench-inventree-dev-db`, label `bench-intake.owner=inventree-dev`; InvenTree data volume `bench-inventree-dev-data`                                                                                                                                                      |
| Image / actual server | `postgres:17`, as InvenTree's upstream Compose stack uses                                                                                                                                                                                                                                            |
| Loopback / namespace  | `127.0.0.1:55433` → 5432; `intake_dev`; isolated random `intake_test_*` and `intake_dev_*` databases; InvenTree web on `127.0.0.1:4320`                                                                                                                                                              |
| Roles                 | `intake_dev_migrator` owns app DDL; `intake_dev_app` cannot create DB/roles/schema or rewrite retained authority. Their connection limits are 8 and 10. `inventree` has connection limit 20; tests use the sandbox admin only for disposable DB/role setup                                           |
| Budgets               | See [Compose limits](../tooling/inventree-dev/compose.yaml). Keep capacity for InvenTree, the API, workers and admin sessions. Use the [separate test server](test-infrastructure.md#the-test-server) for automated database tests.                                                                  |
| State                 | Generated local-only secrets in `${HOME}/.local/state/bench-intake/inventree-db.json` and the Compose env file `inventree-db.env`, directory 0700/files 0600; override with `INTAKE_DEV_STATE`. `inventree-dev.json`, `inventree.env` and `inventree-init.env` hold the InvenTree instance's secrets |
| Restart / cleanup     | Restart policy `no`. `dev:inventree down` leaves `inventree-db` running; only an explicit `dev:inventree:reset --write --database-server` removes it                                                                                                                                                 |
| Web / test HTTP       | Standalone capture web reserves 4310; `pnpm dev` defaults to 4330; the local InvenTree uses 4320; one generated-client test briefly reserves loopback 4319; controlled read fixtures use ephemeral loopback ports and release them                                                                   |

`db:intake` discovers Docker on PATH, through `DOCKER_BIN`, or by macOS bundle-ID discovery. Before it starts anything it inventories containers, volumes and Compose projects.
It refuses a reserved container or volume name without the owner label, the port held by another container, state missing for an existing volume, or a running server that differs from the Compose definition (`owned_service_allocation_changed_request_coordinator`).
It starts the service with `compose up --no-recreate`, so a second checkout never recreates the shared server. Keep the volume and private state for later worktrees.

If Docker is not running, `pnpm dev` and `pnpm db:intake` stop before that inventory and tell you to start Docker.

The development-service command and contracts generator are non-runtime `.cjs` tools run directly by pinned Node; their declared dependencies are still required.
They deliberately reuse the runtime TypeScript grant/schema source via Node 24's native erasable-type support, without tsx or a bundler loader.
Runtime migration, web and qualified worker entry points stay TypeScript; typed application test modules exercise those interfaces through the declared test runner.

## Local InvenTree image

Check [Compose](../tooling/inventree-dev/compose.yaml) for the image and network configuration. Only a [designated runner](../docs/development.md#writing-to-the-local-development-inventree) with its own writer token can apply approved changes from Intake.

## Explicit owned-fake manual journey

Use the [isolated preview procedure](operations.md#explicit-owned-fake-manual-journey) only with an allocated namespace and free ports. The web process never gets the writer token.

## Live updates and restricted operational setup

Use the [operational setup](operations.md#live-updates-and-restricted-operational-setup) for the scoped stream and restricted roles.

## Coherent archive and quarantined restore

Before backing up or restoring, follow [the complete procedure](operations.md#coherent-archive-and-quarantined-restore). Keep restored state quarantined until reconciled.
