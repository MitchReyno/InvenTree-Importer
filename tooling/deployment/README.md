# Shared VM packaging fixture

**Purpose** — Build and size a personal installation on Apple silicon or Raspberry Pi 5.

**Include** — Base images, Compose startup, platform constraints, guest memory and the order of deployment checks.

**Exclude** — For a local development checkout use [development VM setup](../../docs/development-vm.md).

Use private images and secrets. Sessions sharing a guest share a trust domain. Use only accounts and data authorised for that guest.

- Before installing or upgrading, check [matched bundles and rollback](release.md). Review [media decoding](release.md#packaged-media-decoding) before processing uploads.
- For provider turns, configure [dispatch and the turn keeper](dispatch.md), then [credentials](credentials.md). Review [guest sizing](#sizing-the-agent-vm) before raising concurrency.
- Give the API role room for its ten connections. It has no limit as provisioned. If you set one, [raise it](credentials.md) to at least 10 before starting the build.
- Before enabling writes, follow [manual Apply](release.md#optional-manual-apply-service) and check [target designation](release.md#designating-a-writable-inventree). Packaging alone grants no authority to write.

## Apple silicon

From the repository root, build the images in the Mac Docker context.

```sh
export INTAKE_APP_IMAGE=bench-intake-app:shared-vm-fixture
export INTAKE_GUEST_IMAGE=bench-intake-personal-guest:shared-vm-fixture
docker buildx build --load --platform linux/arm64 -f tooling/deployment/images/app.Dockerfile -t "$INTAKE_APP_IMAGE" .
docker buildx build --load --platform linux/arm64 -t "$INTAKE_GUEST_IMAGE" tooling/deployment/guest
```

The personal image contains the operator-installed provider CLIs. Keep it private. Their npm tarball integrity hashes are in the guest lockfile.
Codex's LICENSE and NOTICE come from the upstream rust-v0.166.0 tag. The Chromium seccomp profile comes from Playwright v1.56.1, with chroot allowed for the browser's inner user namespace.
The container runs as UID 1000 with all container capabilities dropped, no-new-privileges and a read-only root. For the offline fixture, Compose disables networking.
OS packages are resolved at build time. Transfer the built image to reuse the exact bytes.

Create two independent 32-byte hex passwords with private file permissions. Use distinct new volumes for a new fixture.
PostgreSQL and the API share a network namespace with loopback access only. The database owner is available to the one-shot provisioner.
The API gets its own database login and blob volume.

```sh
umask 077
state=$(mktemp -d)
export INTAKE_ADMIN_PASSWORD_FILE="$state/admin" INTAKE_API_PASSWORD_FILE="$state/api"
openssl rand -hex 32 > "$INTAKE_ADMIN_PASSWORD_FILE"
openssl rand -hex 32 > "$INTAKE_API_PASSWORD_FILE"
docker compose -p bench-host-fixture -f tooling/deployment/host.compose.yaml up -d
docker compose -p bench-host-fixture -f tooling/deployment/host.compose.yaml logs api
```

Retain the same password files for subsequent starts of that project. Wait for web_ready, then use the container's loopback to exercise the static app and bootstrap endpoint.
The host manifest currently covers database initialization, schema migrations and API startup. The guest manifest currently provides an offline tool container for qualification.
For app dispatch and account linking, configure the [coordinator and provider relays](dispatch.md). Operator-managed authenticated same-origin ingress is required for access outside loopback.

On an Apple Silicon Mac with Lima 2.3 and Docker installed, create a dedicated VM. Run these commands from the repository root in the same shell as the build commands.
The pinned Alpine image runs a second Docker engine in the VM. Only the Compose file, browser policy, smoke script and built image cross the boundary.

```sh
vm=bench-agent-m1
limactl start --tty=false --vm-type=vz --name="$vm" tooling/deployment/lima/agent.yaml
docker save "$INTAKE_GUEST_IMAGE" | limactl shell --workdir=/ "$vm" sudo docker load
tar -C tooling/deployment -cf - guest.compose.yaml guest/browser-seccomp.json tests/guest-tools-smoke.sh |
  limactl shell --workdir=/ "$vm" sh -ec 'mkdir -p ~/qualification; tar -xf - -C ~/qualification'
limactl shell --workdir=/ "$vm" sh -ec '
  cd ~/qualification
  sudo env INTAKE_GUEST_IMAGE="$1" docker compose -p bench-guest -f guest.compose.yaml up -d
  sudo docker exec -i bench-guest-tools-1 sh -s < tests/guest-tools-smoke.sh
' sh "$INTAKE_GUEST_IMAGE"
```

If first-boot SSH drops during provisioning, inspect the instance with `limactl list` and the Lima host-agent log. On the qualification M1 a restart of that VM restored SSH.
Verify Docker and Compose are present inside the VM before loading the image. To pause the fixture while preserving the guest disk, run `limactl stop "$vm"`.

## Raspberry Pi 5

Use 64-bit Raspberry Pi OS with a writable KVM device, QEMU, AArch64 UEFI firmware and Lima 2.3. Place the VM, image archives and Docker data on SSD.
Check the actual device backing each path before launch. The qualification Pi boots from NVMe, so its home directory and Docker data root already reside there.

```sh
test -r /dev/kvm && test -w /dev/kvm
findmnt -T "$HOME"
findmnt -T "$(docker info --format '{{.DockerRootDir}}')"
qemu-system-aarch64 --version
limactl --version
free -h
vm=bench-pi
limactl start --tty=false --vm-type=qemu --cpus=3 --memory=4 --name="$vm" tooling/deployment/lima/agent.yaml
```

The Pi's VM gets 3 CPUs and 4 GiB rather than the template's 4 and 4, so InvenTree, PostgreSQL, the intake server and the media decoder keep a core and about 4 GB of the Pi's 8 GB; see [sizing the agent VM](#sizing-the-agent-vm).

For a per-user QEMU installation, include the Debian ipxe-qemu ROMs in QEMU's data directory. Pass that directory via QEMU's `-L` option and point Lima's `firmware.images` entry at the extracted AArch64 UEFI code file.
Use the same Compose and smoke commands as on the Mac, substituting the Pi VM name. Transfer private images with `docker save` and `docker load`.
Load the app into host Docker and the personal tools into guest Docker. Starting the host fixture requires separate synthetic secrets, a fresh Compose project name and its own volumes.

On an installation that shares RAM with live services, stop the fixture after qualification. From the host manifest directory with the same Compose project and password file variables, use `docker compose -p "$project" -f host.compose.yaml stop` and `limactl stop "$vm"`.
Both commands retain fixture data.

## Manual smoke scripts

Before relying on a build, use the [manual smoke scripts](qualification.md#manual-smoke-scripts) with disposable resources. Check the [turn lifecycle scenarios](qualification.md#turn-lifecycle-scenarios) for pairing and capacity requirements.
The local `pnpm test:deployment:smoke` check parses the scripts without running the scenarios.

## Guest memory

`guest-memory.sh` runs `tooling/deployment/guest/memory.sh` as root in the guest. It is safe to run again, and `pnpm vm:setup` and `pnpm dev` run it whenever the guest's installed copy (`/usr/local/sbin/bench-guest-memory`, moved into place only after a successful run) differs from the checkout's.
It sets up:

- **Compressed swap:** a zram device of half the VM's memory, lz4, at priority 100, recreated at every boot by OpenRC's `local` service.
  A worker over its memory ceiling, or a VM short of memory, swaps idle pages instead of having a process killed. Each container's swap allowance equals its memory ceiling, because the containers set `--memory` without `--memory-swap`.
  Swap doesn't change the turn capacity, which is computed from `MemTotal`.
- **Swappiness 100** (`/etc/sysctl.d/90-swap.conf`): zram swap-in costs CPU, not disk reads, so idle pages are swapped in preference to dropping file cache.
- **A memory-pressure log:** the `mem-pressure` service appends one line every 10 s to `/var/log/mem-pressure.log`, which rolls over to `.1` at 20 MiB.
  Each line has the VM's pressure stall averages, swap-in and swap-out counters, `MemAvailable`, `SwapFree` and zram's original and compressed sizes, then each container's `full` pressure, swap in use and `oom_kill` count.
  Read it with `limactl shell "$vm" tail -f /var/log/mem-pressure.log`.
- **`psi=1` on the kernel command line** in `/boot/limine/limine.conf`. Alpine's `virt` kernel builds pressure stall information but leaves it off, so the log reads `psi:off` until the VM next restarts.

Sustained swap-in, or a `full` average above about 5 %, means the working set doesn't fit and the VM needs more memory rather than more swap.

## Sizing the agent VM

The coordinator runs at most as many VM turns at once as the VM holds at their ceilings, whatever **Sessions at once** says.
Each turn's guest reports the VM's total memory (`MemTotal`) in its greeting. The coordinator keeps 768 MiB for what always runs (Docker, each provider's egress and management containers, Claude's catalogue container and the kernel) and divides the rest by a tool turn's 960 MiB (`intake-server/src/agents/shared-vm/turns/turn-capacity.ts`).
Sessions past that stay queued; they don't fail. Until a guest has reported, and with a runner image older than this build, the VM is taken to hold one turn.
The coordinator logs `vm_turn_capacity` with the memory and turns whenever they change.

One turn at a time starts on the VM: its containers and provider CLI start, and the next turn's start waits until the provider has accepted the session (at most 120 s per start).
Turns that have started run side by side. A Claude CLI that takes over 45 s to accept the session's setup (Codex's start has no such deadline) is tried again as a new turn, twice, and then the session fails with "The provider CLI didn't start in time."

| Machine                            | VM CPUs | VM memory | Turns at once | Notes                                                                                                                               |
| ---------------------------------- | ------- | --------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Mac (development, `pnpm vm:setup`) | 4       | 4 GiB     | 3             | The Lima template's size                                                                                                            |
| Raspberry Pi 5, 8 GB               | 3       | 4 GiB     | 3             | Leaves about 4 GB and one core for InvenTree, PostgreSQL, the intake server and its workers, and the media decoder's one 1 GiB slot |
| Raspberry Pi 5, 4 GB               | —       | —         | —             | Don't run parallel VM agents: a 2 GiB VM holds one turn, and the rest of the stack needs the remaining 2 GB                         |
| Any VM of 2 GiB                    | 2       | 2 GiB     | 1             | The previous template's size                                                                                                        |

`pnpm vm:setup` gives an existing development VM the template's size: its CPUs and memory, and a disk of at least the template's 20 GiB.
One runner image takes about 5 GB in the guest's Docker, and a refresh holds the old image until the services move to the new one.
Lima can only grow a disk, so a larger one is kept. Lima changes the size only while a VM is stopped, so setup resizes a stopped VM before it starts it, and leaves a running one at its size with a line saying how to apply the template's: stop `pnpm dev`, run `limactl stop <vm>`, then run `pnpm vm:setup` again.
For another VM, stop it and run `limactl edit --tty=false --cpus=N --memory=M --disk=G <vm>`.
