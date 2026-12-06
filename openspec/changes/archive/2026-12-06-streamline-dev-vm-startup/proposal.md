# Change proposal

## Problem and intended outcome

`pnpm dev` with VM agents failed on 2026-12-04 while loading a refreshed runner image into the agent VM. The guest reported `no space left on device`, and startup stopped with `vm_runner_image_refresh_failed`. It had taken a few minutes to get there.

Startup should keep the VM's disk from filling up over refreshes, and report a full disk as such. It should also spend less time rebuilding and reloading the runner image when nothing the runner uses has changed.

## Change identity and linked items

Change name: `streamline-dev-vm-startup`.

Linked BI items: None. This fixes and speeds up existing development tooling.

## Current behavior and evidence

On the developer's `bench-agent-m1-local` VM (20 GiB disk), the root filesystem was 98% full, with 17.4 of 18.6 GB used.

- **Superseded images.** `docker images -a` listed 23 runner images: the tagged current one and 22 untagged ones from earlier refreshes, about 4.8 GB each with shared base layers. `docker system df` reported 8.9 GB of them reclaimable.
- **Leftover turn containers.** Nine exited `bench-tool-*` containers, two days to two weeks old, kept three more of those images in use. A turn removes its containers in its exit trap, but a VM stopped mid-turn never runs that trap.
- **Build cache.** 5.3 GB of BuildKit cache from the retired `bench-public-reader` image, unused for three weeks.

`loadRunner` pipes `docker save` into the guest's `docker load`, which moves the tag to the new image and leaves the old one untagged. Nothing in `pnpm dev` or `pnpm vm:setup` ever removes an image.

On the speed side, the source digest covers every `COPY` source in `app.Dockerfile` and `runner.Dockerfile`, including the UI and the test-only fixture stages. A frontend edit therefore marks the runner stale, rebuilds the app image (its UI stage runs `tsc -b` and `vite build`, about 21 s), and reloads the runner into the VM, although the runner serves no UI. The host image build also waits for the VM boot (about 22 s) though it doesn't need the VM.

## Scope and non-goals

Included:

- After a load, remove runner images that no container uses any more. On a VM this run booted, also remove the turn containers its last stop left before the relays start, so the images they held can go.
- Report a guest that runs out of disk during a load as `vm_disk_full`, saying how to make room.
- Raise the Lima template's disk from 12 GiB to 20 GiB, and let `pnpm vm:setup` grow a smaller existing disk.
- Build the runner on a new UI-free `runtime` stage of `app.Dockerfile`, and limit the digest to the stages the runner build runs.
- Build stale local images while the VM boots.

Not included: changing how the image is moved into the guest (for example a registry, or sending only missing layers), the media decoder image build, or Lima's own boot time. One-off cleanup of the developer's VM is done by hand, not by this change.

## Reuse and dependency assessment

No new package. Docker and Lima already provide what is needed.

| Option | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| `docker image prune --force --filter label=org.bench-intake.image-role=runner` after a load | Docker removes only untagged images that no container uses. The label limits it to images this tooling built. | Images loaded before the role label existed are never removed by it. | `docker image prune` reference; the label is set by `buildImages`. Checked on the VM 2026-12-04: the prune freed 8.7 GB and left an unlabelled 2-week-old image. | None for labelled images. |
| `docker system prune` | One command. | Also removes networks, stopped containers and cache that the tooling doesn't own, including any a developer keeps in the VM. | Docker reference. | Not acceptable. |
| Remove the previous image by ID after each load | Exact. | Misses images left by earlier refreshes and by failed loads, and fails while a container still uses the image. | `loadRunner` and the 22 images on the VM. | Not sufficient on its own. |
| Preflight free space against the image size | Fails before sending anything. | The guest writes only layers it lacks: a live refresh of a 4.8 GB image used about 1.2 GB. A full-size check would refuse loads that fit. | Free-space samples every 2 s during a load on 2026-12-04. | Rejected. |
| Recognise `no space left on device` in the load's output | Exact; no false refusals. | The failing load has already sent part of the image. | The failure output from 2026-12-04. | Chosen. |
| `limactl edit --disk` | Lima grows a stopped VM's disk. | Cannot shrink. | `limactl edit --help`, Lima 2.3.0. | Chosen for growth only. |
| A Dockerfile `runtime` stage and stage-aware digest | BuildKit skips stages the target doesn't need. The default target stays the full app image. | The digest parser must follow `FROM` and `COPY --from` between stages. | BuildKit target behavior; `app.Dockerfile`. | Covered by digest tests. |

## Capabilities

### New capabilities

None.

### Modified capabilities

- `development-launcher`: the refresh removes superseded runner images and leftover turn containers, and reports a full guest disk as `vm_disk_full`. The runner digest covers only the stages the runner build runs.
- `shared-vm-execution`: the agent VM template has a 20 GiB disk, which setup grows an existing smaller disk to.

## Impact and dependencies

Development tooling only: `tooling/dev/`, `tooling/deployment/images/app.Dockerfile`, the Lima template and the development docs. The deployment build of `app.Dockerfile` with no target still produces the full app image with the UI.

## Open decisions and assumptions

None.
