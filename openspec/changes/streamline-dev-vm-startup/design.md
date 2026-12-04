# Design assessment

## Context and grounding

`startManagedVm` in `tooling/dev/vm-setup.cjs` boots the VM, finds the guest directory and calls `refreshRunner` before the relays start. `refreshRunner` compares the guest runner image's digest label with the checkout's digest (`tooling/dev/runner-digest.cjs`), builds the app, guest and runner images if the local runner is stale (`buildImages`), loads it with `docker save | limactl shell … docker load` (`loadRunner`), and reprovisions the guest services. `pnpm vm:setup` (`runVmSetup`) runs the same pieces as named steps. Every runner image carries `org.bench-intake.image-role=runner`.

Turn containers are named `bench-tool-<run>`, `-peer` and `-egress`, or `bench-turn-<run>`. `tool-turn.sh` removes them in its exit trap, and the relay removes them by name when a launcher outlives its connection. Nothing inspects them later: the reap check reads receipts in the session directory, not containers.

## Goals and constraints

- Never remove an image a container uses, or one this tooling didn't build.
- Never remove a turn container a running turn may still need: its exit trap writes the reap receipt only if its own removal of the worker succeeds.
- Keep `pnpm vm:setup` safe to run beside a running `pnpm dev`.
- Keep the deployment's default `app.Dockerfile` build unchanged.
- A failed cleanup must not stop startup, but must be reported.

## Decisions and alternatives

### Reclaim with a label-scoped prune, at the two points where images become unused

`reclaimRunnerImages` runs `docker image prune --force --filter label=org.bench-intake.image-role=runner`. Docker removes only untagged images with no container, so the current tag and the image the services still run are kept.

The refresh calls it before checking the image, and again whenever it reprovisioned or restarted services. The first call frees what earlier runs left, so a load has room. The second removes the image the services just left, whether this run loaded the new one or an earlier, failed run did. Between its commands it checks the startup signal, and a cancelled start stops there rather than reporting a reclaim failure. `pnpm vm:setup` calls it before its load and after the guest services step.

Rejected: `docker system prune`, which removes resources the tooling doesn't own. Rejected: removing only the previous image by ID, which misses images from earlier refreshes.

### Leftover turn containers only from `pnpm dev`, before the relays

With `leftoverTurns`, the reclaim first removes turn containers that are exited, created or dead. It takes only names of the exact shape a relay gives (`bench-tool-<run UUID>` with an optional `-peer` or `-egress`, or `bench-turn-<run UUID>`), so a lookalike such as `bench-tool-debug` is kept. It keeps only containers Docker created before the guest's current boot (`btime` in `/proc/stat`), so a turn that a relay outliving the VM started after the boot is left alone. A container whose times can't be read is kept. It removes them by container ID and without `--force`, so a replacement of the same name is never taken, and a container that started since the listing is refused rather than killed. Only `refreshRunner` asks for this, and only when this run booted the VM. A VM that was already running may have a relay this run doesn't own, standalone or from `pnpm vm:setup` beside a live `pnpm dev`. Removing that relay's just-exited worker would make its exit trap's own removal fail, so it writes no receipt and the slot stays held. On a freshly booted VM no relay has started, so no turn can be ending. Setup never removes turn containers.

### Report a full disk from the load's own output

The guest writes only the layers it lacks. In a live refresh on 2026-12-04, free space dipped by about 1.2 GB while loading a 4.8 GB image, so no size known before the load bounds what it needs. `loadRunner` watches the load's output for `no space left on device` and fails as `vm_disk_full`, saying how to free space or grow the disk. The refresh lets that code through instead of wrapping it in `vm_runner_image_refresh_failed`, and setup names it like its other named failures.

Rejected: a preflight requiring the image's full size free. It would refuse loads that fit.

### Template disk and growth

The template's disk goes from 12 GiB to 20 GiB. One runner takes about 5 GB of the guest's disk, and a refresh briefly holds two versions alongside Docker, the OS and the provider stores. `ensureVmSize` reads the disk with the CPUs and memory and adds `--disk` when the VM's disk is smaller. Lima cannot shrink a disk, so a larger one is kept.

### A UI-free `runtime` stage and a stage-aware digest

`app.Dockerfile` gains a `runtime` stage holding everything but the UI. The final `app` stage is `runtime` plus the built UI, so a build with no target is unchanged. `buildImages` builds `--target runtime` for the development app image, which only the runner is built from.

`copySources(dockerfile, target)` now follows the target's base stages and `COPY --from` stages, by name or by number, and collects only their sources. The runner's digest uses `runtime` for the app image and `personal` for the runner image. Frontend sources and the test-only `controlled-*` stages' fixtures are no longer inputs. An unknown target is refused, so a renamed stage can't silently empty the digest.

Rejected: a separate Dockerfile for the runner's app layer. It would duplicate the dependency stages.

### Build while the VM boots

`startManagedVm` starts `startLocalBuild` before booting. That checks the local digest and builds if it is stale. The refresh waits for its result before it checks the local image again. The build is cancelled if the refresh didn't need it, and awaited in every case before `startManagedVm` returns or throws, so no build outlives a failed start. Its result is `{ error }` rather than a rejection, so a refresh that never awaits it leaves no unhandled rejection. The runner tag is checked before it starts, so a reserved tag is refused before any build. The refresh gets the startup signal too: its own fallback build stops on Ctrl-C, and the signal is checked before the load and before any reprovisioning. `pnpm vm:setup` passes no build signal and keeps finishing a step before it stops.

The guest prefixes its load messages inside the VM, so only the guest's `no space left on device` maps to `vm_disk_full`. The same error from the host's `docker save` stays `vm_runner_image_refresh_failed`.

The digest parser matches stage names without regard to case, as BuildKit does. It refuses `RUN --mount`, which can read a stage or the build context it doesn't follow, and heredocs, whose body lines would read as instructions. A base or `COPY --from` that names a global `ARG` takes its default, so a stage named that way is followed. An `ARG` with no default is an image the build supplies, as `runner.Dockerfile`'s `APP_IMAGE` is.

Accepted trade-off: the build starts before the guest can be asked whether it needs one. When the local image is stale but the guest's is current (a host image pruned by hand), it does work that is then not needed and is cancelled.

## State, authority and failure behavior

A failed reclaim is reported on standard error and startup goes on; a load that then runs out of space fails as `vm_disk_full`. Removal is limited to labelled runner images and to stopped containers with turn names. Images from before the role label are never removed automatically.

## Verification strategy

- **Fake host and guest** (`tooling/tests/dev-vm-setup.test.cjs`): it now models the guest's loaded images, turn containers, label-scoped pruning and disk size. Tests cover:
  - a refresh prunes the replaced image;
  - leftover turns and the images only they held are removed first;
  - setup leaves turns alone;
  - a failed reclaim continues;
  - `vm_disk_full` from both refresh and setup;
  - disk growth and keeping a larger disk;
  - the build running beside the boot and settling before return.
- **Digest tests**: they check the stage graph, that the runner's inputs exclude the UI and fixtures, and that a UI edit keeps the digest.
- **Live**: a refresh with this code against the developer's VM.
