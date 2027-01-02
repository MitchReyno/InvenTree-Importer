# Operating a retained intake instance

**Purpose** — Prepare an isolated manual preview or recover retained state.

**Include** — Runner separation, local preview lifecycle, restricted operations, coherent backup and quarantine requirements.

**Exclude** — Read [server setup](README.md) first for service allocation and [architecture](ARCHITECTURE.md) for application ownership.

## Explicit owned-fake manual journey

`INTAKE_DEPLOYMENT_ID` plus the fixed `INTAKE_READ_ORIGIN` bind preparation to trusted retained deployment authority. Browser requests cannot choose a target, actor, credential or deployment.
`registerManual` installs the strict manual API only alongside the explicitly configured DB. Review accepts at most ten unique physical lots; approval binds the exact retained digest, review fingerprint and target revision.
A second explicit queue command starts delivery. Polling reads retained journal outcomes; closing the page does not cancel a run.

Only a separately launched runner receives mutation capability:

```sh
INTAKE_RUNNER_CONFIG="$OWNED_RUNNER_CONFIG" pnpm --filter @invimport/intake-server apply:manual
```

The private owner-only JSON config names `runnerDatabaseUrl`, `applyDatabaseUrl`, `gateRoot`, `deploymentId` and an owned-loopback `profile`.
Provision distinct approval/delivery/apply roles using the reviewed grant functions, plus explicit external activation/witness state.
Never give the web/API role the apply config, source enrollment or migration credential. Startup does not provision this authority.
Restricted local setup and coherent archive/restore instructions follow below. Use this fixture only for local qualification.

For a newly allocated, unused 4330 preview only:

```sh
pnpm build
pnpm db:intake preview:manual
```

The explicit fixture creates one random owned DB, synthetic restricted roles, persistent fake, actual web and separate apply runner.
It reserves 4330 before allocation and fails if occupied. Reuse the current owner’s preview instead of invoking it again.
Safe live ownership metadata is written to ignored `.amp/in/artifacts/T04-preview.json`; no secret is emitted.

`SIGUSR2` to that metadata’s `parent_pid` restarts only its web child, retaining fake/DB/runs. `SIGTERM` reaps its owned children/fake and drops only its allocated DB/roles; it is cleanup, not a persistence restart.
Do not send either signal to shared PG or unrelated fixtures.

Check the [shared service limits](README.md#shared-development-service-ledger) before allocating preview and test pools.

## Live updates and restricted operational setup

The web process serves a versioned WebSocket at `/api/v1/live`. One actor/target/context-scoped channel carries retained cursor hints; it never dispatches a command.
Same-origin/Host checks run before upgrade, then the browser sends the existing development authorization in a bounded first frame.
Tokens never appear in URLs. Heartbeats, five-minute connection refresh, an eight-connection cap, 16KiB input and 64KiB send-queue bounds keep failed/slow peers bounded.
Stream heads are exact decimal text. Catch-up beyond 128 events or missing history requires a snapshot reset. Up to 100 scoped streams are tracked, ordered most recently updated first; truncated subscriptions retain a 15-second safety poll.

The browser pauses routine two-second reads while live updates are healthy, invalidates retained queries on changes and reconciles after reconnect/focus.
Disconnection restores polling with capped reconnect delay. Drafts, pinned identities and command keys remain in their existing owners; reconnect never submits an approval, answer, cancellation or edit.
A protocol mismatch requires a reload after saving/discarding unsaved work.

Every Intake API request names its browser build's write contract in `x-intake-client-level`. The web API refuses a write whose level it doesn't support, missing, older or newer, with `409 update_required` and an `x-intake-update-required` header, before any route runs; the browser then blocks writes and keeps drafts until a reload.
Operator chat is the one write route that still runs, to return an exact committed receipt; anything else it refuses the same way.
Reads need no level, including the Records existing-record lookup, which is a read sent as a POST.

Each database has a history identity, one row in `history_identity` that only a restore replaces. The web process reads it once at startup and names it on every response in `X-Intake-History`, in bootstrap as `history_id` and in every live `ready`.
The browser sends it back on every write in the same header, and a write naming no history or another one is refused as update-required, like an unsupported level; legacy operator chat with no `x-intake-history` header still replays an exact receipt, while an explicit mismatched history is refused before the route runs.
The web role may read the table but not write it.

To roll out a live protocol or event-kind change, stop the old web process and the separately supervised session worker, then start the matching builds of both.
An older worker still appends `session_changed` for status lines, which hints correctly but carries no outbox reference; check the worker build before relying on reduced polling.
Keep all edits on the command API.

A frozen local setup uses the pinned Node/pnpm versions, `pnpm install --frozen-lockfile`, `pnpm contracts:check`, `pnpm typecheck` and `pnpm build`.
Provision explicit restricted roles through the owning grant functions; the API foundation role now needs read-only `schema_migration` access.
Do not run migrations or grant provisioning from web startup. Use separately injected configuration for the web, manual runner and decoder, with only the manual runner receiving owned-fake mutation capability.
Never load the repository environment file, copy inventory/provider credentials or silently select a native research runner.
Native research remains unqualified and disabled for operational release claims.

Agent readiness is available separately at `GET /api/v1/agents/readiness`. The response reports whether any provider can run and whether the default is blocked.
An unavailable status alone does not block a provider. See [agent page saves and readiness](src/agents/ARCHITECTURE.md#page-saves-and-readiness).

Migration `0077` drops unversioned VM catalogue data so the worker can read each list with its own credential. Host lists, settings and save receipts stay in place. Back up the intake database before upgrading. A rollback that restores that backup loses settings saved since the backup.

Migration `0078` replaces `request_model_catalog_refresh` with a function of the list key alone. After running it, provision the restricted roles' grants again: the API role needs `EXECUTE` on the new signature before it can request a model list read.

`GET /api/v1/health` is liveness. `GET /api/v1/readiness` checks current target context and exact migration hashes without inventory requests and returns redacted local-mode diagnostics or 503.
Web startup quarantines an unknown/missing/changed migration set before registering application routes. Deploy compatible code only after draining old processes.
A stale handler or plan remains refused by the existing version/digest authority; no automatic plan upgrade exists. SIGTERM drains the web, terminates its projection sockets and closes its own pools.
A web process still alive 10 s after its drain began, held by a database that stalls rather than fails, writes `web_drain_timed_out` and exits 1.
The separately launched runner takes nothing new and waits for the apply it has running. A second runner for the same deployment refuses to start. Do not replace a surviving physical child or steal its retained claim.
Startup, drain and refusal records carry fixed event codes. A startup refusal for an unknown `INTAKE_LOG_LEVEL` carries only its code; any other startup refusal also carries the refusing error's record, within the usual record caps (message, PostgreSQL fields, stack and causes), with auth tokens, keys and connection-string passwords redacted, so a quoted database URL keeps its host and database name.

This is still single-host restricted development setup. No remote deployment, production identity, native inference, service-account bypass or release-ready qualification is provided.

## Coherent archive and quarantined restore

The explicit maintenance entry point is `pnpm --filter @invimport/intake-server operations backup` or `operations restore`.
Native PostgreSQL17-compatible `pg_dump` and `pg_restore` must be on PATH. Use only a separately allocated owned database for qualification.
Tests use the existing owned PostgreSQL17 container's binaries under the service lease; they do not install another stack.

Provide `INTAKE_OP_DATABASE_URL`, `INTAKE_OP_GATE_ROOT`, `INTAKE_OP_ARCHIVE` and, for media/restore, `INTAKE_OP_BLOB_ROOT` through trusted private environment injection.
No defaults, environment-file discovery or credential export is supported. The URL must name a local database, the packaged `intake` or an `intake_*` one, with injected credentials.
Never put connection settings on command arguments or commit them. The archive contains a custom database dump, exact retained blobs and a versioned manifest bound to the non-secret external deployment identity; credentials, runtime config files, activation, witnesses and physical claims are excluded.

Before maintenance, stop the owned runner/decoder/GC and web processes, reap every physical child and externally disable apply.
The tool checks the private disabled activation and absence of a physical writer claim. It never disables/enables activation itself, removes a claim, reconciles a witness or restarts a shared service.
Preserve external witnesses independently across every archive/restore.

Backup acquires share locks over every table, uses an exported PostgreSQL snapshot and verifies every retained blob before exclusively finalizing the manifest.
Referenced immutable versions and approval/command pins remain retained; no retention deletion or unpinning command is added.
The manifest uses an explicit 2MiB strict JSON budget; HTTP and worker parsing retain the default 256KiB limit. Limits are 10,000 blobs, 8GiB total retained blob bytes, an 8GiB dump, a 120-second native-tool deadline and bounded stderr.
A failed attempt leaves its incomplete destination for inspection; it never overwrites an existing archive or automatically cleans evidence.

Restore requires a newly provisioned empty local database named `intake_restore_*` and a new private canonical blob-root path.
It verifies manifest/version/dump/blob hashes before restore, restores the database and its blobs, rechecks database/store identity and returns `restored-quarantined`.
Paths with symlink parents, active/stranded writer claims, incompatible versions, corrupt bytes and existing destinations are refused.
Original archive and external evidence remain unchanged. Reprovision restricted role grants and credentials separately; the archive does not contain them.
Restore never activates apply. It writes a new history identity in the same transaction that publishes the blobs, so a tab opened before the restore can't save into the restored database.
Start the web process only after the restore finishes, since it reads the identity once at startup. An older archive missing a later remote-create intent remains blocked by the preserved external witness, even if an operator later tries to enable the old deployment.
Lost attribution may remain permanently blocked; do not delete witnesses or replace sources/epochs to bypass it.

Preserve database/blobs/external evidence. Once unknown/new schema is present, older code quarantines rather than rewriting it, so a build can't be rolled back past a migration in place.
An archive keeps the sign-in tables without their rows, so everyone signs in again after a restore. It never holds `session-key` or the sign-in client secret.
From migration `0067` (the history identity) on, take an archive just before deploying, run the migration, then provision the restricted roles' grants again (the web role needs read access to `history_identity`).
To roll back past it, restore that archive into a fresh database and run the earlier build against it.
An archive made before migration `0135` has the earlier `bench-intake-archive/1` format and is refused.

## What DBOS left in an existing database

The app no longer uses DBOS. A database it once ran on keeps a `dbos` schema, and a login that owns it. Nothing reads either, and backups include the schema until it goes.

Once every process runs this build, a superuser can remove both. The last two statements name that login. It is the user in the old `INTAKE_AGENT_SCHEDULER_DATABASE_URL`, `schedulerDatabaseUrl` or `schedulerUrl`, whichever the setup had. It has no other use unless someone gave it one.

```sql
DROP SCHEMA dbos CASCADE;
DROP OWNED BY <scheduler login>;
DROP ROLE <scheduler login>;
```

A `schedulerDatabaseUrl` left in a runner's configuration, or a `schedulerUrl` in a development app's `app.json`, is ignored. A mock app compares its two copies of the runner's configuration, so leave both alone.
