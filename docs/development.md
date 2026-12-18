# Running the local application

Use `pnpm dev` from the repository root to start the complete local Bench Intake app at **<http://127.0.0.1:4330>**. By default the command owns the UI, API, apply worker, decoder, a scripted agent session worker and a persistent mock inventory service. [Switches in `.env`](#choosing-what-the-app-runs) select a [local development InvenTree](#local-development-inventree) or an external server instead, read-only access, and real agents. Ctrl-C or closing the terminal stops those processes and preserves PostgreSQL and app data. The previous preview is not automatically migrated into this separate namespace.

Install the pinned Node 24/pnpm versions and run `pnpm install --frozen-lockfile` first. Docker with Compose 2.24 or later must be available for the shared `inventree-db` PostgreSQL and bounded image decoder. First startup builds the decoder image; later builds reuse Docker's cache. See the [service ledger](../intake-server/README.md#shared-development-service-ledger) before sharing the local PostgreSQL allocation.

If Docker is not running, `pnpm dev` stops before it sets anything up and tells you to start Docker.

```bash
pnpm dev       # full local app, scripted agents and mock inventory by default
pnpm dev --tailscale # also serve it over HTTPS on your tailnet
pnpm dev:ui    # standalone Vite UI; no API proxy or provisioning
pnpm dev:intake # standalone API with explicit server configuration
pnpm codex:login # Codex subscription login for this app's private Codex home
```

The full app forwards `/api` HTTP and WebSocket requests from Vite to its private API listener. Browser origin and CSRF checks remain authoritative. Standalone commands do not provision an app or start workers. `dev:intake` serves built frontend assets when present; use `pnpm build` for that standalone mode.

## Service logs

Each service and forwarded command log is one line: the local time, a level (`debug`, `info`, `warn` or `error`), the service name, the message, then any `key=value` fields. A JSON event such as `{"event":"web_ready","mode":"restricted_local"}` is shown as `web ready` with `mode=restricted_local`, and a ready signal such as `DEV_UI_READY` is shown as `ready`. The processes still write the original text, which startup watches for.

On a terminal the time and fields are dim, and the level and service are coloured. Set `NO_COLOR` to turn colour off, or `FORCE_COLOR` to turn it on. Docker Compose and image-build progress stay in Docker's own format. Lima's messages use this line, under the name `limactl`.

Before a line is printed, auth tokens and keys are replaced by markers such as `[redacted: api key]`: every credential the launcher reads from the env file or passes to a service, and token shapes such as `Bearer …`. A JSON record keeps its keys and its `event`, `level`, `role` and `time`, and stays valid JSON. Ready lines pass unchanged. A single line over 1 MiB is replaced by `[dev] line over 1 MiB discarded (N bytes)`.

### Saved runs

Each run also saves every service's lines, redacted the same way but not reformatted, to `<state>/dev-logs/run-<UTC start>-<suffix>/<service>.log`, such as `agents.log` or `api.log`. `<state>` is `INTAKE_DEV_STATE`, or `~/.local/state/bench-intake` by default. The files are readable only by you, and a service restarted by a reload appends to its file. A file stops at 20 MiB with one `{"event":"dev_log_truncated"}` line. Setup, migration and image-build output goes only to the terminal.

Each run directory holds an `owner` record with the launcher's PID and start time, and its end time after a clean stop. At start and at a clean stop, the launcher removes all but the ten newest finished runs: those that stopped, or whose launcher is gone. A running launcher's run is never removed. A run directory without a valid `owner` record, and anything that is not a run directory, is left alone; a run without a record is named in a warning, for you to remove by hand.

If the log folder resolves inside the checkout, including through a symlink, or cannot be written, the launcher prints one warning and starts without saving.

## Tailnet access

`pnpm dev --tailscale`, or `INTAKE_DEV_TAILSCALE=1` in the environment file, also serves the app at `https://<this machine's MagicDNS name>/` so a phone or another computer on your tailnet can use it. The ready message prints the address. The local `http://127.0.0.1:4330` address keeps working.

The app needs HTTPS off-machine because browsers expose `crypto.randomUUID()` only in a secure context, so plain `http://` on the tailnet address would not work. The launcher runs a foreground `tailscale serve --https=443` in front of a loopback gateway. The gateway admits only requests whose Host and Origin are the MagicDNS origin and that Tailscale identifies as this node's owner (`Tailscale-User-Login`). It then presents them to Vite as the loopback origin, so the API's exact Host/Origin and CSRF checks are unchanged. Requests from other tailnet users, tagged devices or other origins get `403`. Stopping the command, or a failed startup, stops the serve process and Tailscale removes its configuration. `tailscale serve status --json` lists these foreground entries; plain `tailscale serve status` does not. If the launcher itself is killed hard, the Tailscale serve process can keep running and keep serving: stop it with `pkill -f 'Tailscale serve'` (macOS app) or `pkill -f 'tailscale serve'`, then check the JSON status is empty.

Requirements:

- Tailscale is running and logged in, and the `tailscale` CLI is on `PATH`. Otherwise startup stops with `tailscale_unavailable` or `tailscale_not_running` before any setup.
- Serve and HTTPS certificates are enabled for the tailnet. The first time, startup stops with `tailscale_serve_not_enabled` after printing the admin link that enables them; open it once, then start again. The first request after enabling can take a few seconds while Tailscale issues the certificate.
- Nothing else is configured on the serve port. `INTAKE_DEV_TAILSCALE_PORT` selects another HTTPS port (for example `8443`); the address then includes it.

Source reloads keep the gateway and serve process running, like the UI.

## Environment files

`pnpm dev`, `pnpm dev:intake` and `pnpm codex:login` load the **current checkout's root `.env`** once at startup. Existing shell environment values take precedence, including explicitly empty values. Use `INTAKE_ENV_FILE=.env.local pnpm dev` to select a caller-relative or absolute file; set `INTAKE_ENV_FILE=''` to disable file loading. A missing default `.env` is fine; an explicitly selected missing, symlinked, oversized or invalid UTF-8 file is refused. Inside the checkout, selected files must be root-level `.env` or `.env.*` names, which Vite already denies. Other filenames belong outside the checkout so source/static serving cannot expose their contents. No other checkout’s environment file is discovered.

Start by copying `.env.example` to `.env`. It sets nothing: every behavioural setting is commented out with its default, and only credentials are left to fill in, so an existing `.env` keeps working and needs no merge. An empty value counts as unset. `.env` and `.env.*` variants are gitignored; only `.env.example` is excepted. Values are parsed as dotenv data using Node24's built-in parser, never sourced as shell code. No variable expansion is performed. File changes require restarting the command and do not trigger live reload.

The env-file allowlist covers full-stack options `INTAKE_DEV_PORT`, `INTAKE_DEV_TAILSCALE`, `INTAKE_DEV_TAILSCALE_PORT`, `INTAKE_APP_STATE`, `INTAKE_DEV_STATE`, `INTAKE_DEV_ADMIN_URL`, `INTAKE_MEDIA_DECODER_IMAGE`, the [settings below](#choosing-what-the-app-runs), `INTAKE_CREDENTIAL_REF`, `INTAKE_TEST_CATALOGUE_CREATION`, the session-worker pairing directory and port (`INTAKE_VM_PAIR` and `INTAKE_VM_PORT`), the [agent VM launch settings](#running-the-agent-vm-with-the-app), the native executable overrides and provider API-key names documented below.

Standalone `dev:intake` takes the server's own variable names instead (`INTAKE_TARGET_PROFILE`, `INTAKE_PROCESSING_PROFILE`, `INTAKE_READ_ORIGIN`, `INTAKE_DEV_API_KEY`), which `pnpm dev` refuses. Keep them in a separate file, such as `.env.intake-api`, and select it with `INTAKE_ENV_FILE`. `dev:intake` additionally accepts its explicit `INTAKE_ORIGIN`, `INTAKE_DATABASE_URL`, actor/target/context IDs, blob root, deployment ID, Processing channel secret and research URL lists. The full-stack launcher continues to own its local app database/identity settings. File-provided PATH, HOME, Node process flags, Vite variables and unknown keys are ignored; Vite dotenv discovery remains disabled. The standalone API child additionally receives only its required runtime settings and basic host environment, excluding setup-admin URLs, provider keys, native executable overrides and unrelated shell secrets.

## Choosing what the app runs

Each setting below is independent, and its name says what it controls. Switches take `true` or `false` (`1` and `0` also work); an empty value counts as unset.

| Setting                                          | Default                                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INTAKE_USE_MOCK_INVENTREE`                      | unset                                  | `true` uses the built-in mock inventory even when the two settings below are set. Unset uses the mock only when neither is set; `false` requires one of them.                                                                                                                                                                                                                                                                                                              |
| `INTAKE_USE_LOCAL_INVENTREE`                     | `false`                                | `true` reads the [local development InvenTree](#local-development-inventree).                                                                                                                                                                                                                                                                                                                                                                                              |
| `INTAKE_INVENTREE_URL`, `INTAKE_INVENTREE_TOKEN` | unset                                  | Read an external InvenTree server with this API token.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `INTAKE_INVENTREE_READ_ONLY`                     | `false` for the mock, `true` otherwise | `true` never writes, and no apply worker starts, so Apply cannot run. `false` with the local switch makes the [local development InvenTree writable](#writing-to-the-local-development-inventree). `false` with an external server is refused (`inventree_writes_need_designation`): see [Designating a writable InvenTree](../tooling/deployment/README.md#designating-a-writable-inventree).                                                                             |
| `INTAKE_USE_MOCK_AI_AGENTS`                      | `true`                                 | `false` uses real Claude or Codex agents.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `INTAKE_RUN_AGENTS_IN_VM`                        | `false`                                | `true` runs agents through the shared VM, with the pairing in `INTAKE_VM_PAIR` (default `vm-pair` in the development state directory) on `INTAKE_VM_PORT` (default 14313), and serves the VM's credential management.                                                                                                                                                                                                                                                      |
| `INTAKE_VM_EVIDENCE_IMAGE`                       | `preview`                              | Set `original` to deliver exact stored JPEG or PNG bytes, including embedded metadata, for whole photos. Inline delivery still stops at the remaining 8 MiB run budget. File delivery does not apply that budget, and the VM relay sets no frame limit on an original, which the 20 MiB upload limit bounds; in `preview` mode every evidence reply keeps the 12 MiB frame. Crops and PDF pages use previews. Restart the coordinator after changing.                      |
| `INTAKE_VM_EVIDENCE_DELIVERY`                    | `file`                                 | `file` returns a temporary image path and citation metadata without inline image bytes to tool-capable VM agents. They must open the path with their image/file tool, and are told not to load it into scripts, which can exhaust the worker's memory. The 8 MiB run budget does not withhold those images. Restart the launcher after changing. Set `inline` to include the image in the tool response and keep the budget. Direct and tool-less sessions are unaffected. |
| `INTAKE_TEST_CATALOGUE_CREATION`                 | unset                                  | `owned_test` lets Review offer and create catalogue drafts before any deployment admits catalogue creation, for tests and demos. Only the mock inventory takes it; with any other inventory, or any other value, the app refuses to start.                                                                                                                                                                                                                                 |
| `INTAKE_VM_AGENT_TOOLS`                          | `true`                                 | With real agents in the VM, `false` selects `shared-vm-agent/1`, which has no tool worker and no web access. It has no effect on scripted agents or agents on the host.                                                                                                                                                                                                                                                                                                    |

The processing switches select one of the existing profiles, which the startup output names:

| Mock agents | In the VM | Profile                                                               |
| ----------- | --------- | --------------------------------------------------------------------- |
| `true`      | `false`   | `synthetic-session/1`, a local scripted Examine lead with `/7` inputs |
| `true`      | `true`    | `synthetic-session/1` through the VM bridge with `/6` inputs          |
| `false`     | `false`   | `native-agent/2`                                                      |
| `false`     | `true`    | `shared-vm-agent/4`, or `shared-vm-agent/1` without VM tools          |

Every profile runs agent sessions.

To drain an earlier tool-capable VM deployment, start the launcher with `INTAKE_VM_AGENT_DRAIN=true`. It serves `shared-vm-agent/3` and keeps the earlier effects configuration. The worker reports `vm_agent_drain_complete` at `info`, so leave `INTAKE_LOG_LEVEL` at its default (or `debug`) for the drain: at `warn` or `error` the record is not written. When the worker reports it, stop the launcher, set the drain setting to `false` and start again. The switch launch prepares the fake inventory's stage effects runner and its verify-only predecessor before starting the API and worker. Fresh batches use the stage profile. Start a new batch for new work after the switch.

The launcher passes the same `INTAKE_SYNTHETIC_ROUTE` to both children. It resolves `local` for scripted host sessions and `bridge` for scripted VM sessions. A direct API or worker defaults to the local synthetic session profile. Set `INTAKE_SYNTHETIC_ROUTE=bridge` on both children when using a paired synthetic guest.

The app refuses to start, before any setup, when settings conflict. Examples are the local switch together with a URL; read-only `false` with a real server, because writes to a real InvenTree are not supported; and a switch set to anything other than true or false. Errors never include a value; invalid, retired and conflicting settings are also named.

The earlier `INTAKE_TARGET_PROFILE`, `INTAKE_PROCESSING_PROFILE`, `INTAKE_READ_ORIGIN` and `INTAKE_DEV_API_KEY` settings are refused, and the message names each replacement. `INTAKE_PERSONAL_MANAGEMENT` and `INTAKE_USE_AGENT_SESSIONS` are refused too, as unused: remove them. The internal profile values are unchanged, so renaming the settings keeps your retained app data. For an external server, keep the `INTAKE_CREDENTIAL_REF` you used before, or the derived reference selects a new, empty namespace.

### External InvenTree server

```dotenv
INTAKE_INVENTREE_URL=https://inventory.example.invalid
INTAKE_INVENTREE_TOKEN=your-read-only-api-token
```

Use the server origin, without an `/api/` suffix, and without credentials in the URL, query string or fragment. Each server gets its own retained namespace, keyed by its origin and a credential reference. The reference defaults to `inventree_` plus the host name; set `INTAKE_CREDENTIAL_REF` to keep a namespace created under an earlier reference. Changing the token keeps the namespace. An explicit `INTAKE_APP_STATE` cannot be rebound to a different target or switched between the mock and a real server.

An external server supports connection status, existing-record lookups, local Capture/media and Processing. It creates no executor deployment and starts no mock inventory or apply worker, so inventory preparation/approval cannot authorize a remote write. The token is provided only to the API process; it is not saved in retained state, sent to Vite or workers, or returned in public responses. Real-server compatibility, authentication and permission qualification are distinct from synthetic test evidence.

## Running the agent VM with the app

With real agents in the VM, `pnpm dev` runs the VM side as well: it boots the Lima instance and runs one relay per provider and authentication method, and stops them when the app stops. After `pnpm vm:setup` (README, "VM agent runner"), two switches are enough:

```dotenv
INTAKE_USE_MOCK_AI_AGENTS=false
INTAKE_RUN_AGENTS_IN_VM=true
```

| Setting                  | Default                                                             | What it names                                                                      |
| ------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `INTAKE_VM_MANAGED`      | on for real VM agents                                               | Switch. `false` leaves the VM side to you; `true` with scripted agents is refused. |
| `INTAKE_VM_NAME`         | `bench-agent`                                                       | The Lima instance.                                                                 |
| `INTAKE_VM_PAIR`         | `vm-pair` in the development state directory                        | The host side of the pairing `pnpm vm:setup` makes.                                |
| `INTAKE_VM_PORT`         | `14313`                                                             | The loopback port the session worker listens on.                                   |
| `INTAKE_VM_GUEST_DIR`    | `bench-intake-guest` in the guest user's home, looked up after boot | The guest side of the pairing; an explicit value is an absolute path.              |
| `INTAKE_VM_RUNNER_IMAGE` | `bench-intake-runner:personal`                                      | The personal runner image loaded into the VM's Docker.                             |
| `INTAKE_VM_KEEP_RUNNING` | `false`                                                             | Switch. `true` leaves a VM this run booted running after the app stops.            |

Explicit values always win. The startup summary names the VM and lists each value it filled in, for example `Defaults used: INTAKE_VM_NAME=bench-agent, …`. A non-default Lima home is taken from `LIMA_HOME` in the shell that runs `pnpm dev`, not from the env file.

Before anything starts, `pnpm dev` checks that the pairing directory holds `ca.pem`, `cert.pem` and `key.pem`, and otherwise stops with `vm_pairing_missing`, telling you to run `pnpm vm:setup`.

After the database is ready, `pnpm dev` boots the VM if it is stopped (about 22 s on an M1) and looks up the default guest directory if needed. While the VM boots it builds the local images if they are older than the checkout. It then removes runner images nothing uses any more. When it booted the VM itself, it first removes turn containers that the VM's last stop left behind. Then it keeps the runner current, checking each part on its own so a refresh that failed part-way is finished on the next start:

- the guest runner image's source digest, a SHA-256 of every file the stages the runner is built from copy, and of the guest image's copied files, (`tooling/dev/runner-digest.cjs`), which each image carries as the label `org.bench-intake.source-digest`. The files are the ones each build context sends by its `.dockerignore`, so a file Git ignores but the build copies counts too. The runner is built on the app image's `runtime` stage, which has no UI, so a frontend edit leaves it current;
- each guest service container's image, mounts and running state;
- the installed browser policy, when VM tools are on;
- the guest memory setup, compared with `tooling/deployment/guest/memory.sh` (see [guest memory](../tooling/deployment/README.md#guest-memory)).

When anything is out of date it runs only the steps still needed: rebuild (only when the local image is stale too) and load the runner, reinstall the browser policy, reapply the guest memory setup, reprovision the services, or start a stopped one. Each build tags its app and guest images for itself and removes those tags once the runner is built, and the load carries the exact runner image that build made or the check found. Two checkouts building on one Docker engine therefore never package each other's sources. After a load, the image the services ran before is removed once they have moved off it. The output says when it refreshed and how much space it freed. A guest that runs out of disk during a load stops startup with `vm_disk_full`, saying how to make room. Any other failed rebuild or load stops startup with `vm_runner_image_refresh_failed`, and a service that won't start with `vm_guest_service_start_failed` naming it, all before any relay starts. With `INTAKE_VM_MANAGED=false` it only compares the local runner image and warns when it is stale.

Then it starts `vm-relay-claude`, `vm-relay-codex`, `vm-relay-claude-key` and `vm-relay-codex-key` using `INTAKE_VM_PORT`, with the tool worker unless `INTAKE_VM_AGENT_TOOLS=false`. Each carries as many turns at once as **Sessions at once** and the VM's memory allow (the relay's default capacity of 8 covers any setting). An idle relay starts no guest: it offers a lane to the coordinator and starts the guest's containers when a turn needs them. The launcher doesn't pass `INTAKE_VM_RELAY_TURNS`; lower **Sessions at once** to run fewer turns. A turn that finds them all busy goes back to the queue. Each tool turn may use up to about 1 GiB, so the coordinator runs no more turns than the VM holds (three in the 4 GiB development VM), and starts them one at a time; see [sizing the agent VM](../tooling/deployment/README.md#sizing-the-agent-vm).

They keep running through source reloads. If one of them exits, for example because the VM was stopped elsewhere, the app stops with `<name> stopped; stopping the app.` Lima's own messages are printed as `limactl` log lines, so a slow or failed boot shows its progress and cause.

When the app stops, it stops the app processes first and waits for them to exit, then the four relays, and then the VM, but only if this run booted it and `INTAKE_VM_KEEP_RUNNING` is not `true`. The relays outlast the agent worker because a stopping worker confirms each running VM turn was removed through a relay's next connection, waiting up to 30 s for it. A VM that was already running is left running, because something else may be using it. If the stop fails, the app says so, names the `limactl stop` command to run and exits with status 1.

From when the app begins stopping its processes until a VM this run booted has stopped, the next Ctrl-C is held with a message, and the one after quits at once. A VM stop already under way still finishes. Quitting before it starts, or killing the run outright, leaves the VM running; the next run then finds it running and leaves it running, so stop it with `limactl stop` when you are done.

The settings are checked before anything starts. `INTAKE_VM_MANAGED=true` with scripted agents, or without `INTAKE_RUN_AGENTS_IN_VM=true`, is refused (`vm_launch_requires_real_vm_agents`), as are values the relay would reject. When the default guest directory cannot be looked up after boot, startup stops with `vm_guest_dir_unavailable` before any relay starts.

Close any relay you started by hand before switching to this. With `INTAKE_VM_MANAGED=false`, start the relays yourself as described in the [deployment guide](../tooling/deployment/README.md#app-to-guest-dispatch). `pnpm vm:setup` still prepares the VM, and signing in to the providers stays a one-off step.

## Local development InvenTree

`pnpm inventree:dev up` starts a full InvenTree 1.5.0 (API 530) at **<http://127.0.0.1:4320>**, ready and seeded. It is the Docker Compose project `bench-inventree-dev` in `tooling/inventree-dev/`, pinned to the `inventree/inventree:stable` image by digest. A one-shot `inventree-init` migrates the database and collects static files. It then runs `scripts/bootstrap.py`, which creates the `admin` superuser and the `intake-reader` (view-only) and `intake-writer` users, each with an API token. The `inventree-server`, `inventree-worker` and `inventree-proxy` containers start only after init succeeds. Every port binds to loopback only.

`inventree-proxy` is the stack's front door at port 4320, as in InvenTree's own deployment: Caddy (`proxy/Caddyfile`) serves `/media/` once InvenTree's `/auth/` accepts the request's token or session, and passes everything else to gunicorn, which publishes no port. Any valid token, the reader's included, can download an attachment or Part image; no token gets 401. A stack started before the proxy existed gets it at the next `up`, which recreates `inventree-server` and then starts the proxy to take port 4320 over.

**Warning:** adopting the proxy recreates `inventree-server`, which briefly interrupts every other session using the stack. Agree a time with them before the first `pnpm inventree:dev up` after updating.

A later `up` skips that init when this same image was already initialized, both saved tokens are still unexpired and unrevoked, static files are still on the data volume, `scripts/bootstrap.py` is unchanged, and the database still has the migration count init recorded. Init deletes `.bench-intake-ready` on the data volume before migrating, and writes it again only after bootstrap finishes. The file holds the image digest, a hash of the bootstrap script and the migration count, and no secrets.

A new image version still stops the server and worker first, then runs init so that image's migrations apply. A new database, a missing or expired token, a missing ready file, a wiped static tree, or a migration count that no longer matches also runs init. The first start after this change writes the file, so that start still runs init.

```bash
pnpm inventree:dev up           # start, make ready and seed (idempotent)
pnpm inventree:dev seed         # re-run seeding
pnpm inventree:dev credentials  # admin password and API tokens
pnpm inventree:dev env          # INVENTREE_URL / INVENTREE_TOKEN for the importer
pnpm inventree:dev status
pnpm inventree:dev down         # stop InvenTree; inventree-db keeps running
pnpm inventree:dev reset --yes  # wipe InvenTree; intake dev databases are kept
```

To read from it in the app, set `INTAKE_USE_LOCAL_INVENTREE=true` and run `pnpm dev`. The launcher runs `inventree:dev up` first, then reads with the reader token from private state. Do not also set `INTAKE_INVENTREE_URL`, `INTAKE_INVENTREE_TOKEN`, `INTAKE_CREDENTIAL_REF` or `INTAKE_DEV_ADMIN_URL`; with the local switch they are refused. The app only reads from the instance unless it is made writable (below). For importer testing, `eval "$(pnpm --silent inventree:dev env)"` points `invimport` at the instance with the writer token.

### Writing to the local development InvenTree

Set `INTAKE_USE_LOCAL_INVENTREE=true` and `INTAKE_INVENTREE_READ_ONLY=false` to let approvals add records to the instance. At startup, setup designates the local stack for the local app namespace, as `pnpm apply:designate` would: it checks the server version and that `intake-writer` is a separate user with the permissions approvals need, then records the deployment and publishes its gate under the namespace's `retained/gate`. It does this once; later starts reuse the designation. The launcher then starts an apply runner with the writer token, and the startup output says `local InvenTree (writable: approvals add records to it)`. The server menu, Settings › InvenTree and Changes name "Local development InvenTree" as where approvals write, and Settings names the writer user.

The writer token goes only into the runner's private configuration, `retained/runner.json` (mode 0600), which setup rewrites on each writable start and removes on a read-only one. It never reaches the API's environment, `app.json`, the logs or the browser. A designated namespace started read-only again keeps its designation but starts no runner, and readiness reports `apply_target: none`.

Approvals write real records to the instance, which other sessions may share; nothing in the app deletes them.

Seeding first runs `invimport parameters --write` and `categories --write` with `--env-file /dev/null`, so the instance matches `backend/config/` and the root `.env` is never read. A dry-run check then fails seeding if anything is still pending. Finally it loads `tooling/inventree-dev/seed/fixtures.json` over REST: locations, companies, parts, manufacturer and supplier parts, and stock. Each seeded record carries `metadata.bench_intake_seed`, so re-runs create nothing and records seeded under another key are left alone. An untagged record that matches a fixture's natural key (name, IPN, MPN, SKU, or part and location) is adopted and tagged, which recovers from a run interrupted between create and tag.

Secrets are generated per machine and kept in the private state directory (`INTAKE_DEV_STATE`, default `~/.local/state/bench-intake`). `inventree-dev.json` holds the instance's secrets and tokens. `inventree.env` and `inventree-init.env` are the Compose env files; only the one-shot init container receives the admin password and tokens. Nothing secret is committed or passed on a command line.

One checkout drives the InvenTree services, because they mount that checkout's scripts. `up` refuses with `inventree_dev_owned_by_other_checkout` while another checkout's containers exist; run `pnpm inventree:dev down` there first. A reset gives the instance a new ID, so the next `local-inventree` app starts in a fresh namespace. `reset --yes` refuses, naming the namespace, while a `local-inventree` app is running, because its read token would no longer exist; stop `pnpm dev` first. `reset --yes --database-server` also wipes the shared database server and every intake dev database. It refuses, naming the namespace, while a live supervisor lock is held under `~/.local/state/bench-intake`, and when `INTAKE_APP_STATE` is set. Neither reset can see app namespaces at other explicit `INTAKE_APP_STATE` paths, so stop those apps yourself first.

### Shared database server

Every profile keeps its intake databases on the stack's `inventree-db` service: PostgreSQL 17, container `bench-inventree-dev-db`, `127.0.0.1:55433`. `pnpm dev` and `pnpm db:intake start` start that service alone when InvenTree is not needed. Its secrets are in `inventree-db.json` and `inventree-db.env`. InvenTree's own `inventree` database is closed to every other role. The server allows 120 connections, enough for InvenTree, one fake namespace and one read-only or local namespace at the same time; two fake namespaces at once would exceed it.

The earlier `bench-intake-dev-pg` container (port 55432), its `bench-intake-dev-pg-data` volume, `postgres.json` and the old `app` namespace are no longer used, and the tooling never touches them. Once you no longer need their data, remove them by hand:

```bash
docker rm -f bench-intake-dev-pg && docker volume rm bench-intake-dev-pg-data
rm ~/.local/state/bench-intake/postgres.json   # and, if unwanted, ~/.local/state/bench-intake/app
```

An explicit `INTAKE_APP_STATE` created on the old server is refused with `development_state_server_changed`; choose a new directory.

## Reload and persistence

Frontend source edits need a page reload: the development page has no hot reload, so it opens no socket but the intake API's live one. Server and shared-contract source edits drain and restart the owned API/workers without replacing the UI server, database or fake inventory state. Migration SQL changes run the existing migration verifier before restart; previously applied migrations remain immutable. Compiler/startup failures during a reload leave the watcher active: fixing code retries startup. An unrelated child failure stops the command for inspection.

Only changed source bytes trigger application reload. Runtime state, uploads, logs, docs, tests, build output and an unchanged-byte source save do not restart the API/workers. Watch roots are `frontend/src`, `contracts/src`, `intake-server/src` and `intake-server/migrations`. Changing dependency manifests, launcher tooling (including the pure `intake-server/src/dev/target.ts` policy) or reused test-fixture implementations requires restarting the command. Vite handles its configuration and HTML files using its normal development behavior.

Until real batches exist, a stored-shape change may require the affected rows to be removed before the app will run. That is usually the batches and related data. Configuration and anything the change can still read stay ([Database contents](../AGENTS.md#database-contents)). Deleting retained data to get past a startup failure is a different case; the recovery notes in this section still apply.

### Clearing batches

`pnpm dev:wipe-batches` prints the batches it would remove from the development database `pnpm dev` is using, and the configuration it would keep. `pnpm dev:wipe-batches --write --yes` removes the batches and the rows linked to them: photos, sessions, review, apply history and the stored media files. Settings, saved agents, batch defaults, the inventory designation, processing profiles and the migration history stay.

Stop `pnpm dev` first. A running app is refused. The write takes the supervisor lock and holds it until the batches and the media files are gone, so the app cannot start during the removal. If the tables are no longer the ones the plan printed, the write stops and leaves the database as it is.

A run without `--write --yes` leaves the database as it is. Stock already written to the InvenTree server stays there. The local record of those writes is removed with the batches. `pnpm inventree:dev reset` is the separate command that wipes the InvenTree instance.

Private state defaults to `$HOME/.local/state/bench-intake/app-<server id>`, a namespace scoped to the database server; set `INTAKE_APP_STATE` to another private directory **outside the repository** to select a separate retained app. Setup creates an `intake_dev_…` database and dedicated runtime roles. Its synthetic credentials and fixed fake-server port remain in private configuration; the shared PostgreSQL administrator credential is used only during setup/migrations. The development launchers load only the documented server settings from their selected environment file. Existing Python importer variables are not translated into target configuration.

`INTAKE_DEV_PORT` changes the public loopback port (4330 by default). An occupied port causes failure rather than silently choosing a different address. Retained fixture port 4310 and reserved port 4350 are refused by the full-stack launcher. Keep `INTAKE_APP_STATE` stable across starts to retain batches and uploads. `INTAKE_DEV_STATE` selects the existing PostgreSQL helper state directory. CI can explicitly inject an owned loopback `/postgres` connection through `INTAKE_DEV_ADMIN_URL`; that value is not passed to runtime children or saved in app configuration.

An exclusive `supervisor.lock` prevents two supervisors from owning one namespace. Ctrl-C, SIGTERM and closing the terminal stop the supervisor and the app processes it owns, then release the lock. PostgreSQL and the retained app data stay.

Closing the terminal delivers SIGHUP. The supervisor also stops if its parent process exits, which covers a terminal that drops the session without a signal the supervisor can catch. App processes run in their own sessions, so the supervisor stops them itself.

A hard kill can still leave the lock behind. The next `pnpm dev` takes it over when the recorded supervisor is gone: it stops orphaned app processes whose identity still matches `running.json`, then removes the lock. A lock whose supervisor is still running is left in place, and startup refuses with `development_supervisor_lock_exists_inspect_owned_state`.

### Agent slots a stopped run left held

A turn still running when the app stops normally settles once its removal is confirmed, which frees its agent slot. If that confirmation doesn't come in time, or the run was killed, the slot stays held. The next start checks each held slot and releases those whose turn is confirmed gone, logging `held_capacity_released`, so the app starts normally. A slot it can't confirm stays held and startup stops with `agent_reap_confirmation_required`, after one `agent_reap_unconfirmed` line per attempt with its reason:

| Reason                    | Meaning                                                                                                                    |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `vm_reap_unconfirmed`     | The VM guest gave no removal proof for the turn's command within 45 s. Check the VM and its relays are up, then try again. |
| `vm_bridge_unavailable`   | The worker has no VM bridge, so it cannot ask.                                                                             |
| `host_child_unverifiable` | A native host turn: its process group isn't recorded.                                                                      |
| `turn_child_unrecorded`   | The slot was claimed by a build that recorded no turn.                                                                     |
| `held_by_other_scope`     | The turn belongs to another target or context; its own app releases it.                                                    |
| `lane_child_unverifiable` | The single-result lane is held; its holder records no child.                                                               |

To run the same check without starting the app, stop `pnpm dev` and run:

```bash
pnpm agents:reap
```

It prepares the database and VM side as `pnpm dev` does, starts only the agent worker in its check mode (never a drain launch: it ignores `INTAKE_VM_AGENT_DRAIN`, whatever agents are selected), prints each released and kept slot, and stops what it started. It exits with status 0 when nothing stays held and 1 with `agent_reap_confirmation_required` otherwise. It never stops a process to free a slot. For a slot it can't confirm, inspect the attempt's session and, for a VM turn, the guest's journal and `.reaped` receipt for that attempt before releasing it by hand.

A partial first setup without `app.json` fails closed; inspect its retained `initializing` marker and database before recovery. Do not delete retained data to bypass a failure.

## Processing and native agents

By default, scripted agents produce visibly **synthetic** source-bound proposals with any inventory. A scripted Examine lead reads the batch notes and forms lots, then Research, Images and Inventory run per lot as they do for real agents. They perform no inference, image inspection or inventory research. The mock inventory supports local lookup and supervised apply; it is not a connection to a real inventory server.

To use real agents for new work:

```bash
INTAKE_USE_MOCK_AI_AGENTS=false pnpm dev   # Examine proposes lots from photos
```

Sessions, scripted or real, start the session supervisor. Setup provisions a dedicated, namespace-bound writer for intake capture changes and stores its credentials privately in `agent-writer.json`. Reuse verifies the server endpoint, role binding and login before reapplying grants; an unbound legacy or misplaced credential file is refused rather than upgrading another role. This grants no inventory-target write access. With real agents, ready photos queue one Examine session for the batch once a provider, authentication route and model are saved; scripted sessions need no provider. Without sessions, real agents start the single-result supervisor and wait for a queued attempt.

Then select the global provider, authentication route and model in Settings before starting an agent. Claude subscription authentication uses the signed-in CLI account under the host `HOME`. Codex subscription mode uses the worker's isolated `$INTAKE_APP_STATE/agents/codex` as `CODEX_HOME`; the default host Codex login is not automatically reused.

Sign in with the checkout's own login command. It reads the same environment file and switches as `pnpm dev` (shell values still win), and refuses the same retired names and conflicting switches, even ones that do not affect the login, resolves that app's private state, creates `agents/codex` so only your user can read it, and runs `codex login` with `CODEX_HOME` pointed there:

```bash
pnpm codex:login
```

You can run it while `pnpm dev` is already up. Automatic read-only and local namespaces use `read-only-<hash>` and `local-inventree-<hash>` directories, so the mock inventory's `app-<server id>` directory is not a substitute. A default namespace needs the shared database identity (`pnpm dev` or `pnpm db:intake start` creates it). A local InvenTree namespace also needs `pnpm inventree:dev up`, which records the instance id. An explicit `INTAKE_APP_STATE` is used as given and does not need those files; choose it before the first launch and keep it for later launches. `INTAKE_CODEX_EXECUTABLE` selects the binary when `codex` is not on `PATH`.

Use the CLI login flow; do not copy an authentication store. The dedicated directory must contain no `config.toml`, hooks, plugins or skills. API keys may be supplied through the existing `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` environment variables; the launcher forwards them only to the explicitly selected native worker and does not save them in app configuration. Existing native-worker restrictions and unqualified live-provider limitations still apply. Development qualification uses only the scripted profiles, `synthetic-session/1` and `synthetic-research/2`.

The authorized live qualification flow is reproducible with [the qualification driver](../intake-server/scripts/native-session-qualification/README.md). It sends real provider requests on your subscription, so run it only with explicit authorization, against an isolated app on its own port and state directory.

## Verification

`pnpm test:dev` checks source-byte filtering and owned-child shutdown. The process tier includes the actual `pnpm dev` launcher boundary: public HTTP/WS, decoding, synthetic DBOS Processing, source restart/error recovery, no-op/runtime-state exclusions, retained restart and shutdown. Run the [PG/process tiers](../intake-server/TESTING.md) under the shared service allocation, with any running full-stack app stopped first.

## Connection status and Capture uploads

The fake inventory serves the same bounded Part-list GET used by the header connection probe, and an API root naming a version, so a healthy fake reports reachable with that version. Reachability does not prove write permission or real-server compatibility.

On startup and source reload, dev setup migrates its owned database and reapplies the complete current API Capture/media permissions, plus the Processing/decoder grants. Retained namespaces upgraded through new Capture/evidence tables therefore receive the required read and upload/group/note privileges without reseeding data. JPEG/PNG originals are retained before preview decoding; a failed save keeps the original selected file and request key for an exact retry. After updating this launcher, restart `pnpm dev` to reconcile an older dev namespace. This does not alter a real InvenTree server.

For a personal shared-VM deployment, the **Settings › Agents** credential dialogs send their checks through the intake API and the relays; the dev UI proxies only `/api`. The provider token is entered in the Claude card's **Subscription token…** dialog, takes effect when the page is saved, and does not belong in the development env file. See [personal Claude setup](../tooling/deployment/README.md#personal-claude-subscription).
