# Running the local application

**Purpose** — Start and recover a local Bench Intake application.

**Include** — Choose services and targets, set overrides, check startup behaviour and protect retained data when troubleshooting.

**Exclude** — Use [development VM setup](development-vm.md) for pairing, guest settings and manual relay operation.

Use `pnpm dev` from the repository root to start the complete local Bench Intake app at **<http://127.0.0.1:4330>**. By default the command owns the UI, API, apply worker, decoder, a scripted agent session worker and a persistent mock inventory service. [Switches in `.env`](#choosing-what-the-app-runs) select a [local development InvenTree](#local-development-inventree) or an external server instead, read-only access, and real agents. Ctrl-C or closing the terminal stops those processes and preserves PostgreSQL and app data. The previous preview is not automatically migrated into this separate namespace.

Install the pinned Node 24/pnpm versions and run `pnpm install --frozen-lockfile` first. Docker with Compose 2.24 or later must be available for the shared `inventree-db` PostgreSQL and bounded image decoder.
First startup builds the decoder image; later builds reuse Docker's cache. See the [service ledger](../intake-server/README.md#shared-development-service-ledger) before sharing the local PostgreSQL allocation.

If Docker is not running, `pnpm dev` stops before it sets anything up and tells you to start Docker.

```bash
pnpm dev       # full local app, scripted agents and mock inventory by default
pnpm dev --tailscale # also serve it over HTTPS on your tailnet
pnpm dev:ui    # standalone Vite UI; no API proxy or provisioning
pnpm dev:intake # standalone API with explicit server configuration
pnpm codex:login # Codex subscription login for this app's private Codex home
```

The full app forwards `/api` HTTP and WebSocket requests from Vite to its private API listener. Browser origin and CSRF checks remain authoritative.
Standalone commands do not provision an app or start workers. `dev:intake` serves built frontend assets when present; use `pnpm build` for that standalone mode.

## Service logs

Each service and forwarded command log is one line: the local time, a level (`debug`, `info`, `warn` or `error`), the service name, the message, then any `key=value` fields.
A JSON event such as `{"event":"web_ready","mode":"restricted_local"}` is shown as `web ready` with `mode=restricted_local`, and a ready signal such as `DEV_UI_READY` is shown as `ready`.
The processes still write the original text, which startup watches for.

On a terminal the time and fields are dim, and the level and service are coloured. Set `NO_COLOR` to turn colour off, or `FORCE_COLOR` to turn it on. Docker Compose and image-build progress stay in Docker's own format. Lima's messages use this line, under the name `limactl`.

Before a line is printed, auth tokens and keys are replaced by markers such as `[redacted: api key]`: every credential the launcher reads from the env file or passes to a service, and token shapes such as `Bearer …`.
A JSON record keeps its keys and its `event`, `level`, `role` and `time`, and stays valid JSON. Ready lines pass unchanged.
A single line over 1 MiB is replaced by `[dev] line over 1 MiB discarded (N bytes)`.

### Saved runs

Each run also saves every service's lines, redacted the same way but not reformatted, to `<state>/dev-logs/run-<UTC start>-<suffix>/<service>.log`, such as `agents.log` or `api.log`.
`<state>` is `INTAKE_DEV_STATE`, or `~/.local/state/bench-intake` by default. The files are readable only by you, and a service restarted by a reload appends to its file.
A file stops at 20 MiB with one `{"event":"dev_log_truncated"}` line. Setup, migration and image-build output goes only to the terminal.

Each run directory holds an `owner` record with the launcher's PID and start time, and its end time after a clean stop.
At start and at a clean stop, the launcher removes all but the ten newest finished runs: those that stopped, or whose launcher is gone.
A running launcher's run is never removed. A run directory without a valid `owner` record, and anything that is not a run directory, is left alone; a run without a record is named in a warning, for you to remove by hand.

If the log folder resolves inside the checkout, including through a symlink, or cannot be written, the launcher prints one warning and starts without saving.

## Tailnet access

`pnpm dev --tailscale`, or `INTAKE_DEV_TAILSCALE=1` in the environment file, also serves the app at `https://<this machine's MagicDNS name>/` so a phone or another computer on your tailnet can use it. The ready message prints the address. The local `http://127.0.0.1:4330` address keeps working.

The app needs HTTPS off-machine because browsers expose `crypto.randomUUID()` only in a secure context, so plain `http://` on the tailnet address would not work.
The launcher runs a foreground `tailscale serve --https=443` in front of a loopback gateway. The gateway admits only requests whose Host and Origin are the MagicDNS origin and that Tailscale identifies as this node's owner (`Tailscale-User-Login`).
It then presents them to Vite as the loopback origin, so the API's exact Host/Origin and CSRF checks are unchanged. Requests from other tailnet users, tagged devices or other origins get `403`.
Stopping the command, or a failed startup, stops the serve process and Tailscale removes its configuration. `tailscale serve status --json` lists these foreground entries; plain `tailscale serve status` does not.
If the launcher itself is killed hard, the Tailscale serve process can keep running and keep serving: stop it with `pkill -f 'Tailscale serve'` (macOS app) or `pkill -f 'tailscale serve'`, then check the JSON status is empty.

Requirements:

- Tailscale is running and logged in, and the `tailscale` CLI is on `PATH`. Otherwise startup stops with `tailscale_unavailable` or `tailscale_not_running` before any setup.
- Serve and HTTPS certificates are enabled for the tailnet. The first time, startup stops with `tailscale_serve_not_enabled` after printing the admin link that enables them; open it once, then start again.
  The first request after enabling can take a few seconds while Tailscale issues the certificate.
- Nothing else is configured on the serve port. `INTAKE_DEV_TAILSCALE_PORT` selects another HTTPS port (for example `8443`); the address then includes it.

Source reloads keep the gateway and serve process running, like the UI.

## Environment files

`pnpm dev`, `pnpm dev:intake` and `pnpm codex:login` load the **current checkout's root `.env`** once at startup. Existing shell environment values take precedence, including explicitly empty values.
Use `INTAKE_ENV_FILE=.env.local pnpm dev` to select a caller-relative or absolute file; set `INTAKE_ENV_FILE=''` to disable file loading.
A missing default `.env` is fine; an explicitly selected missing, symlinked, oversized or invalid UTF-8 file is refused.
Inside the checkout, selected files must be root-level `.env` or `.env.*` names, which Vite already denies. Other filenames belong outside the checkout so source/static serving cannot expose their contents.
No other checkout’s environment file is discovered.

Start by copying `.env.example` to `.env`. It sets nothing: every behavioural setting is commented out with its default, and only credentials are left to fill in, so an existing `.env` needs no merge.
It keeps working unless it sets a [retired name](#choosing-what-the-app-runs), which stops the launcher until the line is removed.
An empty value counts as unset. `.env` and `.env.*` variants are gitignored; only `.env.example` is excepted. Values are parsed as dotenv data using Node24's built-in parser, never sourced as shell code.
No variable expansion is performed. File changes require restarting the command and do not trigger live reload.

The env-file allowlist covers full-stack options `INTAKE_DEV_PORT`, `INTAKE_DEV_TAILSCALE`, `INTAKE_DEV_TAILSCALE_PORT`, `INTAKE_APP_STATE`, `INTAKE_DEV_STATE`, `INTAKE_DEV_ADMIN_URL`, `INTAKE_MEDIA_DECODER_IMAGE`, the [settings below](#choosing-what-the-app-runs), `INTAKE_CREDENTIAL_REF`, `INTAKE_TEST_CATALOGUE_CREATION`, the session-worker pairing directory and port (`INTAKE_VM_PAIR` and `INTAKE_VM_PORT`), the [agent VM launch settings](#running-the-agent-vm-with-the-app), the native executable overrides and provider API-key names documented below.

Standalone `dev:intake` takes the server's own variable names instead (`INTAKE_TARGET_PROFILE`, `INTAKE_PROCESSING_PROFILE`, `INTAKE_READ_ORIGIN`, `INTAKE_DEV_API_KEY`), which `pnpm dev` refuses.
Keep them in a separate file, such as `.env.intake-api`, and select it with `INTAKE_ENV_FILE`. `dev:intake` additionally accepts its explicit `INTAKE_ORIGIN`, `INTAKE_DATABASE_URL`, actor/target/context IDs, blob root, deployment ID, Processing channel secret and research URL lists.
The full-stack launcher continues to own its local app database/identity settings. File-provided PATH, HOME, Node process flags, Vite variables and unknown keys are ignored; Vite dotenv discovery remains disabled.
The standalone API child additionally receives only its required runtime settings and basic host environment, excluding setup-admin URLs, provider keys, native executable overrides and unrelated shell secrets.

## Choosing what the app runs

Each setting below is independent, and its name says what it controls. Switches take `true` or `false` (`1` and `0` also work); an empty value counts as unset.

| Setting                                          | Default                                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INTAKE_USE_MOCK_INVENTREE`                      | unset                                  | `true` uses the built-in mock inventory even when the two settings below are set. Unset uses the mock only when neither is set; `false` requires one of them.                                                                                                                                                                                                                                                                                        |
| `INTAKE_USE_LOCAL_INVENTREE`                     | `false`                                | `true` reads the [local development InvenTree](#local-development-inventree).                                                                                                                                                                                                                                                                                                                                                                        |
| `INTAKE_INVENTREE_URL`, `INTAKE_INVENTREE_TOKEN` | unset                                  | Read an external InvenTree server with this API token.                                                                                                                                                                                                                                                                                                                                                                                               |
| `INTAKE_INVENTREE_READ_ONLY`                     | `false` for the mock, `true` otherwise | `true` never writes, and no apply worker starts, so Apply cannot run. `false` with the local switch makes the [local development InvenTree writable](#writing-to-the-local-development-inventree). `false` with an external server is refused (`inventree_writes_need_designation`): see [Designating a writable InvenTree](../tooling/deployment/release.md#designating-a-writable-inventree).                                                      |
| `INTAKE_USE_MOCK_AI_AGENTS`                      | `true`                                 | `false` uses real Claude or Codex agents.                                                                                                                                                                                                                                                                                                                                                                                                            |
| `INTAKE_RUN_AGENTS_IN_VM`                        | `false`                                | `true` runs agents through the shared VM, with the pairing in `INTAKE_VM_PAIR` (default `vm-pair` in the development state directory) on `INTAKE_VM_PORT` (default 14313), and serves the VM's credential management.                                                                                                                                                                                                                                |
| `INTAKE_VM_EVIDENCE_IMAGE`                       | `preview`                              | Set `original` to remove the coordinator's 12 MiB frame limit on an evidence reply; only the 20 MiB upload limit then bounds one. Every fetched image is still the bounded preview, so no reply reaches that frame. Restart the coordinator after changing.                                                                                                                                                                                          |
| `INTAKE_VM_EVIDENCE_DELIVERY`                    | `file`                                 | `file` returns a temporary image path and citation metadata without inline image bytes to VM agents. They must open the path with their image/file tool, and are told not to load it into scripts, which can exhaust the worker's memory. The 8 MiB run budget does not withhold those images. Restart the launcher after changing. Set `inline` to include the image in the tool response and keep the budget. Sessions on the host are unaffected. |
| `INTAKE_ACCESS_MODE`                             | `development-key`                      | How browsers get access. `inventree-login` asks the owner to [sign in with InvenTree](sign-in.md). It needs a real InvenTree, plus `INTAKE_SIGN_IN_CLIENT_ID` and `INTAKE_OWNER_USER_ID`. `INTAKE_SIGN_IN_ISSUER` defaults to `/o` on the InvenTree the app reads. The launcher passes its own addresses, so `INTAKE_PUBLIC_ORIGINS` is only for `dev:intake`.                                                                                       |
| `INTAKE_TEST_CATALOGUE_CREATION`                 | unset                                  | `owned_test` lets Review offer and create catalogue drafts on a deployment that can't add them to InvenTree (`/4`), for tests and demos. Only the mock inventory takes it; with any other inventory, or any other value, the app refuses to start.                                                                                                                                                                                                   |

The processing switches select one of the existing profiles, which the startup output names:

| Mock agents | In the VM | Profile                                                                          |
| ----------- | --------- | -------------------------------------------------------------------------------- |
| `true`      | `false`   | `synthetic-session/1`, a local scripted Examine lead with `/7` inputs            |
| `true`      | `true`    | Refused (`scripted_vm_agents_unsupported`): scripted agents run only on the host |
| `false`     | `false`   | `native-agent/3`                                                                 |
| `false`     | `true`    | `shared-vm-agent/4`                                                              |

Every profile runs agent sessions and seals `/7` inputs. The app and worker refuse to start on any other profile with `unsupported_processing_profile`.
`INTAKE_VM_AGENT_TOOLS` is refused as unused: remove it from your `.env`.

With the mock inventory, first setup provisions the namespace on `owned-fake-effects/4` (`bench-effects-plan/4`), and the mock answers as InvenTree 1.5.0: the API reads with the mock's reader token and the apply worker writes with its writer token.
A mock namespace from before plan 4 is not migrated: setup fails with `invalid_dev_profile`. Start with a fresh `INTAKE_APP_STATE`. `pnpm inventree:dev reset --yes --database-server` clears them, but **also wipes the local InvenTree and every other intake dev database**. It leaves an `INTAKE_DEV_ADMIN_URL` server alone.

A direct API or worker defaults to the scripted profile on the host. `INTAKE_SYNTHETIC_ROUTE` has no other value than `local`; `bridge` is refused with `unsupported_synthetic_route`, and by `pnpm dev` with `synthetic_route_mismatch`.

The app refuses to start, before any setup, when settings conflict. Examples are the local switch together with a URL; read-only `false` with a real server, because writes to a real InvenTree are not supported; and a switch set to anything other than true or false.
Errors never include a value; invalid, retired and conflicting settings are also named.

The earlier `INTAKE_TARGET_PROFILE`, `INTAKE_PROCESSING_PROFILE`, `INTAKE_READ_ORIGIN` and `INTAKE_DEV_API_KEY` settings are refused, and the message names each replacement.
`INTAKE_PERSONAL_MANAGEMENT`, `INTAKE_USE_AGENT_SESSIONS` and `INTAKE_VM_AGENT_DRAIN` are refused too, as unused: remove them.
The internal profile values are unchanged, so renaming the settings keeps your retained app data. For an external server, keep the `INTAKE_CREDENTIAL_REF` you used before, or the derived reference selects a new, empty namespace.

### External InvenTree server

```dotenv
INTAKE_INVENTREE_URL=https://inventory.example.invalid
INTAKE_INVENTREE_TOKEN=your-read-only-api-token
```

Use the server origin, without an `/api/` suffix, and without credentials in the URL, query string or fragment. Each server gets its own retained namespace, keyed by its origin and a credential reference.
The reference defaults to `inventree_` plus the host name; set `INTAKE_CREDENTIAL_REF` to keep a namespace created under an earlier reference.
Changing the token keeps the namespace. An explicit `INTAKE_APP_STATE` cannot be rebound to a different target or switched between the mock and a real server.

An external server supports connection status, existing-record lookups, local Capture/media and Processing. It creates no executor deployment and starts no mock inventory or apply worker, so inventory preparation/approval cannot authorize a remote write.
The token is provided only to the API process; it is not saved in retained state, sent to Vite or workers, or returned in public responses.
Real-server compatibility, authentication and permission qualification are distinct from synthetic test evidence.

## Running the agent VM with the app

To run real provider sessions, follow [VM setup](development-vm.md) first. Check the [managed startup settings](development-vm.md#running-the-agent-vm-with-the-app) before switching between managed and manual relays.

## Local development InvenTree

`pnpm inventree:dev up` starts a full InvenTree 1.7.8 (API 570) at **<http://127.0.0.1:4320>**, ready and seeded. It is the Docker Compose project `bench-inventree-dev` in `tooling/inventree-dev/`, pinned by digest to the recorded release.
A one-shot `inventree-init` migrates the database and collects static files. It then runs `scripts/bootstrap.py`, which creates the `admin` superuser and the `intake-reader` (view-only) and `intake-writer` users, each with an API token.
The `inventree-server`, `inventree-worker` and `inventree-proxy` containers start only after init succeeds. Every port binds to loopback only.

`inventree-proxy` is the stack's front door at port 4320, as in InvenTree's own deployment: Caddy (`proxy/Caddyfile`) serves `/media/` once InvenTree's `/auth/` accepts the request's token or session, and passes the rest to gunicorn, which publishes no port.
Any valid token, the reader's included, can download an attachment or Part image; no token gets 401.

**A stack made before InvenTree 1.7** isn't upgraded. `up`, `seed`, `credentials`, `env` and `check-sign-in` stop with `inventree_dev_reset_required` and change nothing. Wipe it with `pnpm inventree:dev reset --yes`.

A later `up` skips that init when this same image was already initialized, both saved tokens are still unexpired and unrevoked, static files are still on the data volume, `scripts/bootstrap.py` is unchanged, and the database still has the migration count init recorded.
Init deletes `.bench-intake-ready` on the data volume before migrating, and writes it again only after bootstrap finishes.
The file holds the image digest, a hash of the bootstrap script, the migration count and the sign-in return addresses, and no secrets.

A new image version within 1.7 still stops the server and worker first, then runs init so that image's migrations apply. A new database, a missing or expired token, a missing ready file, a wiped static tree, a migration count that no longer matches, private state without a sign-in client, or changed sign-in return addresses also runs init.

```bash
pnpm inventree:dev up           # start, make ready and seed (idempotent)
pnpm inventree:dev seed         # re-run seeding
pnpm inventree:dev credentials  # passwords, API tokens and the sign-in client
pnpm inventree:dev env          # INVENTREE_URL / INVENTREE_TOKEN for the importer
pnpm inventree:dev check-sign-in # check the OAuth2/OIDC provider
pnpm inventree:dev status
pnpm inventree:dev down         # stop InvenTree; inventree-db keeps running
pnpm inventree:dev reset --yes  # wipe InvenTree; intake dev databases are kept
```

To read from it in the app, set `INTAKE_USE_LOCAL_INVENTREE=true` and run `pnpm dev`. The launcher runs `inventree:dev up` first, then reads with the reader token from private state.
Do not also set `INTAKE_INVENTREE_URL`, `INTAKE_INVENTREE_TOKEN`, `INTAKE_CREDENTIAL_REF` or `INTAKE_DEV_ADMIN_URL`; with the local switch they are refused.
For importer testing, `vars="$(pnpm --silent inventree:dev env)" && eval "$vars"` points `invimport` at the instance with the writer token. If it fails, stop: `invimport` would use the root `.env`'s server.
That user can't create parameter templates, which need a staff user. For `invimport parameters`, export `INVENTREE_URL`, `INVENTREE_USER=admin`, `INVENTREE_PASSWORD` from `pnpm inventree:dev credentials`, and an empty `INVENTREE_TOKEN=`. If only unset, the root `.env`'s token wins.

### Signing in with the local development InvenTree

The stack turns on InvenTree's experimental OAuth2/OIDC provider and registers a client for the app. It also creates two accounts: `intake-owner`, with the writer's permissions, and `intake-limited`, which can only view. `pnpm inventree:dev credentials` prints their passwords and the client values.

After changing the InvenTree version, run `pnpm inventree:dev check-sign-in` against it before relying on sign-in. It drives the whole flow and reports anything the app relies on that has changed. It changes only those two accounts and the client, and puts them back. If it is interrupted, run it again to restore them.

To sign in to the app with `intake-owner`, follow [Set up Bench Intake](sign-in.md#set-up-bench-intake) with those client values. The registered addresses cover the default port only.

### Writing to the local development InvenTree

**Not available yet.** The app writes to this stack only with `bench-effects-plan/5`, and designation still offers `/4`, which is for InvenTree 1.5. Until BI-043's task 8, a writable start is refused (`designation_version_unsupported`). Reading and signing in work.

Set `INTAKE_USE_LOCAL_INVENTREE=true` and `INTAKE_INVENTREE_READ_ONLY=false` to let approvals add records to the instance.
At startup, setup designates the local stack for the local app namespace, as `pnpm apply:designate` would: it checks the server version and that `intake-writer` is a separate user with the permissions approvals need, then records the deployment and publishes its gate under the namespace's `retained/gate`.
It does this once; later starts reuse the designation. The launcher then starts an apply runner with the writer token, and the startup output says `local InvenTree (writable: approvals add records to it)`.
The server menu, Settings › InvenTree and Changes name "Local development InvenTree" as where approvals write, and Settings names the writer user.

The writer token goes only into the runner's private configuration, `retained/runner.json` (mode 0600), which setup rewrites on each writable start and removes on a read-only one.
It never reaches the API's environment, `app.json`, the logs or the browser. A designated namespace started read-only again keeps its designation but starts no runner, and readiness reports `apply_target: none`.

Approvals write real records to the instance, which other sessions may share; nothing in the app deletes them.

Seeding first runs `invimport parameters --write` and `categories --write` with `--env-file /dev/null`, so the instance matches `backend/config/` and the root `.env` is never read. Both run as `admin`, since the first creates parameter templates; the fixtures below use the writer token.
A dry-run check then fails seeding if anything is still pending. Finally it loads `tooling/inventree-dev/seed/fixtures.json` over REST: locations, companies, parts, manufacturer and supplier parts, and stock.
Each seeded record carries `metadata.bench_intake_seed`, so re-runs create nothing and records seeded under another key are left alone.
An untagged record that matches a fixture's natural key (name, IPN, MPN, SKU, or part and location) is adopted and tagged, which recovers from a run interrupted between create and tag.

Secrets are generated per machine and kept in the private state directory (`INTAKE_DEV_STATE`, default `~/.local/state/bench-intake`).
`inventree-dev.json` holds the instance's secrets and tokens. `inventree.env` and `inventree-init.env` are the Compose env files; only the one-shot init container receives the admin password and tokens.
Nothing secret is committed or passed on a command line.

One checkout drives the InvenTree services, because they mount that checkout's scripts. `up` refuses with `inventree_dev_owned_by_other_checkout` while another checkout's containers exist; run `pnpm inventree:dev down` there first.
A reset gives the instance a new ID, so the next `local-inventree` app starts in a fresh namespace. `reset --yes` refuses, naming the namespace, while a `local-inventree` app is running, because its read token would no longer exist; stop `pnpm dev` first.
`reset --yes --database-server` also wipes the shared database server and every intake dev database. It refuses, naming the namespace, while a live supervisor lock is held under `~/.local/state/bench-intake`, and when `INTAKE_APP_STATE` is set.
Neither reset can see app namespaces at other explicit `INTAKE_APP_STATE` paths, so stop those apps yourself first.

### Shared database server

Every profile keeps its intake databases on the stack's `inventree-db` service: PostgreSQL 17, container `bench-inventree-dev-db`, `127.0.0.1:55433`.
`pnpm dev` and `pnpm db:intake start` start that service alone when InvenTree is not needed. Its secrets are in `inventree-db.json` and `inventree-db.env`.
InvenTree's own `inventree` database is closed to every other role. The server allows 120 connections, enough for InvenTree, one fake namespace and one read-only or local namespace at the same time; two fake namespaces at once would exceed it.

The earlier `bench-intake-dev-pg` container (port 55432), its `bench-intake-dev-pg-data` volume, `postgres.json` and the old `app` namespace are no longer used, and the tooling never touches them. Once you no longer need their data, remove them by hand:

```bash
docker rm -f bench-intake-dev-pg && docker volume rm bench-intake-dev-pg-data
rm ~/.local/state/bench-intake/postgres.json   # and, if unwanted, ~/.local/state/bench-intake/app
```

An explicit `INTAKE_APP_STATE` created on the old server is refused with `development_state_server_changed`; choose a new directory.

## Reload and persistence

Frontend source edits need a page reload: the development page has no hot reload, so it opens no socket but the intake API's live one.
Server and shared-contract source edits drain and restart the owned API/workers without replacing the UI server, database or fake inventory state.
Migration SQL changes run the existing migration verifier before restart; previously applied migrations remain immutable.
Compiler/startup failures during a reload leave the watcher active: fixing code retries startup. An unrelated child failure stops the command for inspection.

Only changed source bytes trigger application reload. Runtime state, uploads, logs, docs, tests, build output and an unchanged-byte source save do not restart the API/workers.
Watch roots are `frontend/src`, `contracts/src`, `intake-server/src` and `intake-server/migrations`. Changing dependency manifests, launcher tooling (including the pure `intake-server/src/dev/target.ts` policy) or reused test-fixture implementations requires restarting the command.
Vite handles its configuration and HTML files using its normal development behavior.

Until real batches exist, a stored-shape change may require the affected rows to be removed before the app will run. That is usually the batches and related data.
Configuration and anything the change can still read stay ([Database contents](../AGENTS.md#database-contents)). Deleting retained data to get past a startup failure is a different case; the recovery notes in this section still apply.

### Clearing batches

`pnpm dev:wipe-batches` prints the batches it would remove from the development database `pnpm dev` is using, and the configuration it would keep.
`pnpm dev:wipe-batches --write --yes` removes the batches and the rows linked to them: photos, sessions, review, apply history and the stored media files.
Settings, saved agents, batch defaults, the inventory designation, processing profiles and the migration history stay.

When a migration finds rows it can't keep and its message names this command, stop `pnpm dev`, clear the batches, then start it again.

Stop `pnpm dev` first. A running app is refused. The write takes the supervisor lock and holds it until the batches and the media files are gone, so the app cannot start during the removal. If the tables are no longer the ones the plan printed, the write stops and leaves the database as it is.

A run without `--write --yes` leaves the database as it is. Stock already written to the InvenTree server stays there. The local record of those writes is removed with the batches. `pnpm inventree:dev reset` is the separate command that wipes the InvenTree instance.

Private state defaults to `$HOME/.local/state/bench-intake/app-<server id>`, a namespace scoped to the database server; set `INTAKE_APP_STATE` to another private directory **outside the repository** to select a separate retained app.
Setup creates an `intake_dev_…` database and dedicated runtime roles. Its synthetic credentials and fixed fake-server port remain in private configuration; the shared PostgreSQL administrator credential is used only during setup/migrations.
The development launchers load only the documented server settings from their selected environment file. Existing Python importer variables are not translated into target configuration.

`INTAKE_DEV_PORT` changes the public loopback port (4330 by default). An occupied port causes failure rather than silently choosing a different address.
Retained fixture port 4310 and reserved port 4350 are refused by the full-stack launcher. Keep `INTAKE_APP_STATE` stable across starts to retain batches and uploads.
`INTAKE_DEV_STATE` selects the existing PostgreSQL helper state directory. CI can explicitly inject an owned loopback `/postgres` connection through `INTAKE_DEV_ADMIN_URL`; that value is not passed to runtime children or saved in app configuration.

An exclusive `supervisor.lock` prevents two supervisors from owning one namespace. Ctrl-C, SIGTERM and closing the terminal stop the supervisor and the app processes it owns, then release the lock. PostgreSQL and the retained app data stay.

Closing the terminal delivers SIGHUP. The supervisor also stops if its parent process exits, which covers a terminal that drops the session without a signal the supervisor can catch. App processes run in their own sessions, so the supervisor stops them itself.

A hard kill can still leave the lock behind. The next `pnpm dev` takes it over when the recorded supervisor is gone: it stops orphaned app processes whose identity still matches `running.json`, then removes the lock.
A lock whose supervisor is still running is left in place, and startup refuses with `development_supervisor_lock_exists_inspect_owned_state`.

### Agent slots a stopped run left held

A turn still running when the app stops normally settles once its removal is confirmed, which frees its agent slot. If that confirmation doesn't come in time, or the run was killed, the slot stays held.
The next start checks each held slot and releases those whose turn is confirmed gone, logging `held_capacity_released`, so the app starts normally.
A slot it can't confirm stays held and startup stops with `agent_reap_confirmation_required`, after one `agent_reap_unconfirmed` line per attempt with its reason:

| Reason                    | Meaning                                                                                                                    |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `vm_reap_unconfirmed`     | The VM guest gave no removal proof for the turn's command within 45 s. Check the VM and its relays are up, then try again. |
| `vm_bridge_unavailable`   | The worker has no VM bridge, so it cannot ask.                                                                             |
| `host_child_unverifiable` | A native host turn: its process group isn't recorded.                                                                      |
| `turn_child_unrecorded`   | The slot was claimed by a build that recorded no turn.                                                                     |
| `held_by_other_scope`     | The turn belongs to another target or context; its own app releases it.                                                    |

To run the same check without starting the app, stop `pnpm dev` and run:

```bash
pnpm agents:reap
```

It prepares the database and VM side as `pnpm dev` does, starts only the agent worker in its check mode, prints each released and kept slot, and stops what it started.
It exits with status 0 when nothing stays held and 1 with `agent_reap_confirmation_required` otherwise. It never stops a process to free a slot.
For a slot it can't confirm, inspect the attempt's session and, for a VM turn, the guest's journal and `.reaped` receipt for that attempt before releasing it by hand.

A partial first setup without `app.json` fails closed; inspect its retained `initializing` marker and database before recovery. Do not delete retained data to bypass a failure.

## Processing and native agents

By default, scripted agents produce visibly **synthetic** source-bound proposals with any inventory. A scripted Examine lead reads the batch notes and forms lots, Match searches for each, and Research and Images run per lot as they do for real agents.
They perform no inference, image inspection or inventory research. The mock inventory supports local lookup, the location, supplier and category pickers, and supervised apply on its existing Part 29; it is not a connection to a real inventory server.

To use real agents for new work:

```bash
INTAKE_USE_MOCK_AI_AGENTS=false pnpm dev   # Examine proposes lots from photos
```

Every profile, scripted or real, starts the session supervisor. Setup provisions a dedicated, namespace-bound writer for intake capture changes and stores its credentials privately in `agent-writer.json`.
Reuse verifies the server endpoint, role binding and login before reapplying grants; an unbound legacy or misplaced credential file is refused rather than upgrading another role.
This grants no inventory-target write access. With real agents, ready photos queue one Examine session for the batch once a provider, authentication route and model are saved; scripted sessions need no provider.

Then select the global provider, authentication route and model in Settings before starting an agent. Claude subscription authentication uses the signed-in CLI account under the host `HOME`.
Codex subscription mode uses the worker's isolated `$INTAKE_APP_STATE/agents/codex` as `CODEX_HOME`; the default host Codex login is not automatically reused.

Sign in with the checkout's own login command. It reads the same environment file and switches as `pnpm dev` (shell values still win), and refuses the same retired names and conflicting switches, even ones that do not affect the login, resolves that app's private state, creates `agents/codex` so only your user can read it, and runs `codex login` with `CODEX_HOME` pointed there:

```bash
pnpm codex:login
```

You can run it while `pnpm dev` is already up. Automatic read-only and local namespaces use `read-only-<hash>` and `local-inventree-<hash>` directories, so the mock inventory's `app-<server id>` directory is not a substitute.
A default namespace needs the shared database identity (`pnpm dev` or `pnpm db:intake start` creates it). A local InvenTree namespace also needs `pnpm inventree:dev up`, which records the instance id.
An explicit `INTAKE_APP_STATE` is used as given and does not need those files; choose it before the first launch and keep it for later launches.
`INTAKE_CODEX_EXECUTABLE` selects the binary when `codex` is not on `PATH`.

Use the CLI login flow; do not copy an authentication store. The dedicated directory must contain no `config.toml`, hooks, plugins or skills.
API keys may be supplied through the existing `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` environment variables; the launcher forwards them only to the explicitly selected native worker and does not save them in app configuration.
Existing native-worker restrictions and unqualified live-provider limitations still apply. Development qualification uses only the scripted profile, `synthetic-session/1`.

The authorized live qualification flow is reproducible with [the qualification driver](../intake-server/scripts/native-session-qualification/README.md).
It sends real provider requests on your subscription, so run it only with explicit authorization, against an isolated app on its own port and state directory.

## Verification

`pnpm test:dev` checks source-byte filtering and owned-child shutdown. The functional tier includes the actual `pnpm dev` launcher boundary: public HTTP/WS, decoding, synthetic DBOS Processing, source restart/error recovery, no-op/runtime-state exclusions, retained restart and shutdown.
For local checks, select [individual database or functional test files](../intake-server/TESTING.md) and respect the shared service allocation. Stop the full-stack app first. CI runs the full tiers.

## Connection status and Capture uploads

The fake inventory serves the same bounded Part-list GET used by the header connection probe, and an API root naming a version, so a healthy fake reports reachable with that version. Reachability does not prove write permission or real-server compatibility.

On startup and source reload, dev setup migrates its owned database and reapplies the complete current API Capture/media permissions, plus the Processing/decoder grants.
Retained namespaces upgraded through new Capture/evidence tables therefore receive the required read and upload/group/note privileges without reseeding data.
JPEG/PNG originals are retained before preview decoding; a failed save keeps the original selected file and request key for an exact retry.
After updating this launcher, restart `pnpm dev` to reconcile an older dev namespace. This does not alter a real InvenTree server.

For a personal shared-VM deployment, the **Settings › Agents** credential dialogs send their checks through the intake API and the relays; the dev UI proxies only `/api`.
The provider token is entered in the Claude card's **Subscription token…** dialog, takes effect when the page is saved, and does not belong in the development env file.
See [personal Claude setup](../tooling/deployment/credentials.md#personal-claude-subscription).
