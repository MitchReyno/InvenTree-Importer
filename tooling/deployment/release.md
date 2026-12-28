# Deployment releases and write authority

**Purpose** — Deploy matched guest and host builds and decide which services may run.

**Include** — Bundle compatibility, rollback checks, media isolation, optional manual Apply and explicit designation of a writable server.

**Exclude** — Start with [base packaging](README.md). Follow [qualification](qualification.md) to test releases on disposable infrastructure.

## Guest bundles and matched versions

The runner image runs the guest from JavaScript bundles, not TypeScript source. Its `guest-build` stage runs `intake-server/scripts/build-guest.cjs`, which bundles `guest-main`, `tool-worker`, `credential-main` and `catalog-main` into `/app/intake-server/dist/guest/<entry>.mjs`, each with its source map.
Every Node guest process starts as `node --no-experimental-strip-types --enable-source-maps dist/guest/<entry>.mjs`: the turn keeper's tool worker and peer supervisor, the provider services and the runner's default command.
The egress proxy stays `python3 /opt/guest-tools/guest-egress.py`. The build fails if a third-party package doesn't resolve from `dist/guest` or an output still imports a TypeScript path, and a guest that loads TypeScript anyway fails before it greets.
The `controlled-lifecycle` target bundles its fixture worker in a `lifecycle-build` stage and copies it over `tool-worker.mjs`.

**Launcher and image from the same checkout.** The launchers (`relay.mjs`, the turn keeper, `personal-claude.sh`, `personal-codex.sh`) and the runner image must come from one checkout; mixed versions are not supported, and the launchers don't check the image.
A bundle launcher on an image without `dist/guest` gets a guest that exits before greeting, which the turn reports as any failed start.
An older launcher on a newer personal image still runs, because the image keeps `src` and `tsx`, but on a controlled target it would run the production source worker instead of the fixture.

- **Managed VM.** `pnpm dev` refreshes the runner when its digest changes, before it starts the relays, so the two match while one checkout drives the VM.
- **Unmanaged VM.** `pnpm dev` only warns that the image is stale, and the warning compares the host's image, not the one loaded in the VM, so no warning doesn't prove the VM is current. Switch versions in the order below, with `pnpm vm:setup` as the refresh step.
- **Standalone launchers.** Before restarting a manual relay or provider script, load the runner image built from the same checkout.

**One checkout drives a VM at a time.** Two checkouts share the VM's runner tag, and nothing yet stops a second checkout's `pnpm dev` or `pnpm vm:setup` from retagging the image under the first one's running relays; enforcing this is planned as `bi-039-vm-checkout-ownership` (BI-039).
Before another checkout, such as an older worktree, refreshes the VM, stop the first checkout's relays.

Every version switch on a VM, in place or across checkouts (a pull, a revert, a rollback or another checkout), follows one order:

1. Drain: start no new turns, and leave the relays running until the running turns settle.
2. Stop the relays.
3. Refresh or restore the runner image, and reprovision the provider services (`pnpm vm:setup`, or `personal-claude.sh` and `personal-codex.sh`).
4. Start the launchers from the matching checkout.
5. Confirm one turn.

Managed `pnpm dev` already does steps 2–4 when it restarts; the order matters when `pnpm vm:setup` runs beside live relays.

**Launch records.** Each launcher writes a `guest_launch` JSON line to its standard error, never its standard output, which carries a turn's TLS stream:

- `relay.mjs` writes one per guest it asks the keeper for, `role: dispatch`, with `run_id` and its lane's `lane_port`, and no container command.
- `bench-turn launch` writes one per container the keeper creates for the run, under the relay's `run_id`, as the keeper sends it just before its Docker call: `egress`, `worker` and `supervisor`.
  Key probes and missing-key greetings omit `egress`. Each has `name`, `image` and `args`, the `docker` arguments from `create` or `run` on.
  The keeper also writes each record to its own log. The relay forwards them into its own log. Join them to the dispatch record by `run_id`.
- `personal-claude.sh` and `personal-codex.sh` write one per provider service, under one `run_id` per run: `egress`, `credential` and, for Claude, `catalog`.

`launch-record.sh` builds the lines with shell built-ins only, since the VM has no Python, Node or `jq`.

**Timing.** The coordinator logs `vm_turn_acquiring` and `vm_turn_admitted` for each turn's wait for a connection, paired by `sample_id`, and `vm_guest_go` and `vm_guest_greeted` for each guest it asks a relay to start, paired by `launch_id`.
Each is a record of the session worker's log, with the common envelope (`time`, `level`, `role`) and a monotonic `at_ms`.
`vm_turn_admitted` names who started the guest (`started_by`) and whether it was already idle (`was_idle`); since each guest serves only the turn or check it was started for, an admitted turn's guest is always its own sample's (`this_attempt`) and never idle.
A sample with no `vm_turn_admitted` is a miss. See the [agents architecture](../../intake-server/src/agents/ARCHITECTURE.md#shared-vm-session-driver).

## Verify a release or roll back the image pair

Build the personal target with the same app and tools image references used for qualification. Give the app and the resulting runner version-specific tags.
Load the app into host Docker and the runner into the dedicated Lima guest. On the source installation, record the full image configuration digests and platforms from both engines.

```sh
tooling/deployment/image-manifest.sh "$vm" "$app_image" "$runner_image" > release.images
```

Transfer the two images and the manifest through your trusted deployment channel. On the destination, run the same command with the local VM name into a temporary file and compare the result before starting the services.

```sh
observed=$(mktemp)
tooling/deployment/image-manifest.sh "$vm" "$app_image" "$runner_image" > "$observed" &&
  diff -u release.images "$observed"
```

The verifier uses Python 3 and exports the selected platform when the engine reports a manifest digest as its image ID.
These are Docker image configuration digests suitable for verifying a save/load transfer. Pulling from a registry requires the registry manifest digest.
Guest OS packages are resolved during the build, so rebuilding the Dockerfiles can produce different images.

Keep the previous image pair and its manifest, with the launcher checkout that matches them, until the replacement has completed a turn.
The runner's launch commands change with it, so an image-only rollback would leave bundle launchers on a runner without bundles.
For a rollback, drain active sessions, stop the coordinator and then the relays, verify the previous pair, and check out the matching launchers.
Rolling back across credential versions (`bi-040-save-agent-settings-together`) first needs `bridge/credential-rollback.sh VM GUEST_DIRECTORY IMAGE`, run from this release's checkout with this release's image.
It closes and drains the turn keeper and removes both credential management containers. It converts only once Docker confirms both gone; a Docker listing that still fails after its retries, or a container still listed, stops it with admission closed.
It then rebuilds `claude-store` and `codex-state/account`, threads included, from the guest defaults, which the older image reads.
Reprovision the provider services from that checkout (`personal-claude.sh` and `personal-codex.sh`, which replace their containers), then restart with those two references and the same pairing, session and credential directories.
The API and the agent worker refuse, when they start, a database whose migrations differ from their own, so an older one can't start on a database a newer build migrated; rolling back across a migration, such as `0040`, needs the database backup taken before it.
The check runs only at start: it does not stop a process that is already running.

To roll out a build with a migration, drain and stop every process of the old build (API, coordinator and any other worker) before applying it.
Stop the coordinator while its relays are still running, so its turns can settle, and stop the relays once it has exited.
Then apply the migration and start the matching build.

Stop the agent workers of the old build before starting new ones even when no migration ships, and never run two builds' workers for one actor.
A starting worker waits for a lost worker's claims and settlements still in flight only when those writes check the supervisor lock, which builds before this one don't (`intake-server/src/agents/supervisor-fence.service.ts`).

## Packaged media decoding

Build the decoder from the repository's media Dockerfile and the dispatcher from the same app image as the media worker. The dispatcher uses a pinned Docker CLI. Build these as private Linux ARM64 images, load them into the trusted host engine, and obtain the decoder image ID on that engine.

```sh
docker buildx build --load --platform linux/arm64 -f intake-server/media-image/Dockerfile -t "$decoder_tag" .
docker buildx build --load --platform linux/arm64 --build-arg APP_IMAGE="$INTAKE_APP_IMAGE" \
  -f tooling/deployment/images/dispatcher.Dockerfile -t "$INTAKE_DISPATCHER_IMAGE" .
export INTAKE_MEDIA_DECODER_IMAGE=$(docker image inspect --format '{{.Id}}' "$decoder_tag")
```

Layer `host-media.compose.yaml` over `host.compose.yaml`. Set `INTAKE_ENGINE_SOCKET` to the trusted engine socket path and `INTAKE_ENGINE_SOCKET_GID` to its numeric group **as seen inside Linux containers**.
Set `INTAKE_MEDIA_RUNTIME_ENV` to the private file containing the media worker's restricted database URL and provisioned actor, target and target-context IDs.
Use the same retained blob volume as the API.

Start `decoder-dispatch` before the media clients. The dispatcher owns the engine socket, the immutable decoder image and the host slot limit.
Keep one dispatcher installation per engine. Use either this deployment or a direct development launcher for the engine.
Each decoder retains its one-CPU, 1 GiB memory and 32-PID limits. The default dispatcher has one slot; two slots permit up to two CPUs and 2 GiB for decoder containers in addition to worker, dispatcher and database memory.
Use two slots for the qualified MacBookPro18,3 profile with 32 GiB host memory and a six-vCPU, 8.7 GiB Docker Desktop engine.
Raspberry Pi 5 and unqualified hosts use one slot. Direct development and one-shot workers share the local owner in the private directory `/tmp/bench-intake-media-launcher`.
It also defaults to one slot. On a qualified development host, stop the drain and workers, write `2` to the owner-only regular file `slots` in that directory, then restart them.
Restore `1` to revert.

Run `docker compose run --rm media` with the selected manifests for a single eligible photo. For continuous processing, set `INTAKE_MEDIA_DRAIN=1` on the existing figure service and start `figure-render`.
Its primary worker handles photos, backfill and figures, including retention sweeps. A qualified host can set `INTAKE_MEDIA_DECODER_SLOTS=2` for the dispatcher and drain service.
The secondary worker handles photos only. With drain disabled the figure service keeps its notification-driven behavior.

Upgrade the dispatcher first at one slot. Old clients can still submit individual decode packets. New clients reserve and activate a slot before claiming a row and release it after publication.
Stop admitting new work and drain workers before changing capacity or downgrading. Replace clients with their previous version before reverting the dispatcher.
A lost client connection releases unused capacity. If it has already launched a child, the dispatcher holds capacity until the engine confirms that child exited.
An ambiguous durable claim requires its existing reconciliation procedure.

When all configured slots are occupied, the worker reports that the decoder is busy and leaves the command queued for the next run.
If an admitted decode receives an explicit busy refusal before execution, the worker records a deferral. A later worker can take that command.
To upgrade to a build with migration `0041`, stop `figure-render` and run no media worker from the old build, since the media services don't check the schema: an old sweep would delete question pictures the new one keeps for a restored photo, and an old worker never takes a deferred command.
Apply the migration, refresh the media role's grants the way they were provisioned (the worker reads and writes the new `media_decode_deferral` table), then start `figure-render` and run `media` from the new image.

Start `figure-render` beside `decoder-dispatch`. It is the supervised consumer that renders the pictures agents attach to questions, under the media worker's runtime file and with read-only access to the dispatcher's endpoint, and it sweeps their retention.
Apply migration `0038` before starting it, then refresh the grants of the media, API and coordinator roles, and of a separate `media:gc` login if the installation has one, the way they were provisioned, since the migration adds the figure tables they read and write; without them, questions with pictures stay "Preparing picture…".

An installation with both the media and runner overlays also layers `host-runner-media.compose.yaml`, which gives the session coordinator read-only access to the dispatcher's endpoint and the same pinned decoder image.
The stage profile's image tools (`inspect_region`, `match_logo`, `preview_images`) run only through the dispatcher: a coordinator without the endpoint refuses them, and never launches a decoder itself.

Run `tests/decoder-dispatch.sh` from this directory inside a disposable Linux engine with the app, dispatcher and decoder image names as arguments.
Pass the previous app and dispatcher images as the fourth and fifth arguments to exercise rolling upgrade and downgrade.
The smoke test renders a synthetic image through the socket and checks refusal of a different image. It requires no stored evidence or inventory connection.

Run `tests/host-replacement.sh` with the dedicated VM name, candidate app image and previous schema-compatible app image to exercise replacement on one installation.
It creates an independent Compose project and removes only its synthetic database and blob volumes. The test checks that the two kernels have distinct boot IDs, Lima exposes no host filesystem mount, the API rejects a foreign origin, and its restricted login and retained blob survive replacement.

## Optional manual Apply service

Include `host-apply.compose.yaml` only for an installation with the existing owned-disposable target and separately provisioned Apply roles.
Set `INTAKE_APPLY_CONFIG` to an owner-only runner configuration readable as UID 1000 inside the container. Use `/var/lib/intake/apply` for its gate root and `/var/lib/intake/blobs/store` for its optional attachment source.
The service keeps gate evidence in its own volume and mounts blobs read-only. Its fake target must be reachable on the deployment namespace's loopback address.
The API and coordinator do not receive its credential. The Apply entrypoint validates the existing target, role and configuration restrictions at startup.

To activate the stage effects deployment, stop the earlier API, coordinator and Apply runner first. Keep the same Compose project and `apply-gates` volume across the switch.

Place the existing runner configuration in the private directory mounted through `INTAKE_EFFECTS_CONFIG_DIR`. Point `INTAKE_EFFECTS_ENV` at a private environment file containing the explicit operations database URL for the disposable target. With the host and Apply manifests selected, run:

```sh
docker compose run --rm activate-effects --runner-config=/run/effects/config.json --actor="$INTAKE_ACTOR_ID"
```

For a retained `localhost` or `[::1]` inventory origin, also pass `--confirm-inventory` with the exact earlier origin. On success, point `INTAKE_APPLY_CONFIG` at the published stage configuration and `INTAKE_VERIFY_CONFIG` at its verify-only sibling.
Restart the API, coordinator and Apply service, and run `docker compose --profile effects-verify up -d apply-verify` alongside them.
On refusal, resolve the reported blocker before starting switched services.

To upgrade an installed Apply service to a build with migration `0065`, stop `apply` and confirm its runner and any writer child have exited.
Let `provision` apply the migration, then run the trusted upgrade step once with `INTAKE_EARLIER_WRITER_EXITED=1` and the `apply-upgrade` profile, for example `docker compose --profile apply-upgrade run --rm apply-upgrade`.
It refreshes the runner and apply roles' grants and names the runner's own gate as its target's claim location. It prints `retained_apply_bound`, or `retained_apply_not_retained` for a deployment provisioned after the migration.
Without the confirmation it refuses (`earlier_writer_exit_unconfirmed`), as it does while the gate still holds a writer claim (`earlier_writer_still_claimed`).
Until it has run, Apply refuses to write (`claim_location_unbound`). Then start `apply` from the new image and keep its runner configuration, since nothing stops the earlier build from writing from another gate.
The claim location is bound by path, so `apply`, `apply-upgrade` and whatever later runs the effects switch must mount the same `apply-gates` volume at `/var/lib/intake/apply`; never mount another volume or a copy of it there.

## Designating a writable InvenTree

Designation gives one target authority to write to a real InvenTree server. Approvals write through it with `bench-effects-plan/5` (capability `inventree-effects/2`), from a runner whose configuration holds the `designated-inventree` profile, as `pnpm dev` sets up for the [local development InvenTree](../../docs/development.md#writing-to-the-local-development-inventree).
The Apply service above still runs owned fakes only, so an external server has no packaged runner yet. From a checkout, `pnpm dev` can write to one as a [live app](../../docs/live-app.md), which has its own designation command.

1. Create two InvenTree users: a writer with add and change on parts, stock, stock locations and purchase orders and view and add on part categories, and a separate reader. Only InvenTree 1.7.8 and later 1.7 patches (API version 570) are supported. A writer that isn't staff can't create parameter templates, so a batch that drafts one is blocked.

2. Put each user's API token alone in its own file, owned by the operator and readable by nobody else (`chmod 600`).

3. Run the command with the operations database URL in `INTAKE_OP_DATABASE_URL`:

   ```sh
   pnpm apply:designate --target=<target id> --origin=https://inventory.example \
     --confirm-origin=https://inventory.example --label='Bench stock' \
     --gate-root=<private gate directory> \
     --writer-token-file=<writer token file> --reader-token-file=<reader token file>
   ```

   An external origin must be HTTPS with no path, user or default port, and a lower-case DNS name or IPv4 host (`--confirm-origin` must repeat it exactly).
   The local development stack, `http://127.0.0.1:4320`, needs no confirmation. An origin another target already uses is refused (`designation_origin_in_use`).

4. Choose the gate directory. Its parent must exist. The gate itself must not exist yet, or be an empty directory holding at most an empty `witnesses/`, mode `0700`.
   A gate that holds anything else, such as another deployment's `activation.json`, is refused (`designation_gate_refused`), and so is a path another target's writer already uses (`designation_gate_in_use`).

   The runner checks that the gate and `activation.json` are owned by its own user, so run designation as the user the runner runs as.
   The command records the gate's real path as the target's claim location, and the runner must name exactly that path as `gateRoot`.
   The Compose files have no designation service yet. Under Compose, run the command from the app image as UID 1000 with a volume of its own, for example `designated-gates` mounted at `/var/lib/intake/designated`, and name a new directory in it such as `/var/lib/intake/designated/<target id>`.
   The runner for the target must later mount the same volume at the same path. Never use `/var/lib/intake/apply`: that is the owned Apply service's gate, which designation refuses.
   The runner refuses a gate made on the host under another user or path.

The command makes only identity reads, and checks the target, origin and gate, before it writes anything. It prints `designation_complete` or one `designation_refused` line with a code (and, for `designation_permission_missing`, the missing rulesets).
It never prints a token or a token file path, and refuses a server that sends a token back (`designation_token_echoed`).
A target is designated once. One designated on an earlier plan version is refused (`designation_exists`) and isn't moved. If the command stops after recording the deployment but before publishing `activation.json`, run it again with the same origin, label, writer and gate to finish (`activation_completed`); nothing writes until then.
The activation appears whole or not at all.

The runner sends nothing while the server runs an unsupported version (`server_version_unsupported`), its version can't be read (`server_version_unreadable`), its write token belongs to any user other than the designated writer (`writer_identity_changed`) or the server can't confirm whose it is (`writer_identity_unreadable`: no answer, or the token refused); the run stays queued and starts once the check passes. The runner reads its token at start, so restart it after replacing the token.
