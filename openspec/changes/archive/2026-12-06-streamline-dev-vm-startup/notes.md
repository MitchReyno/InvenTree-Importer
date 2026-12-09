# Implementation notes

## Departures from the plan

- The plan first included a free-space check before each load, requiring the runner image's full size free. A live refresh on 2026-12-04 showed the guest wrote only the layers it lacked: free space dipped about 1.2 GB for a 4.8 GB image. The check would have refused loads that fit, so it was replaced by recognising `no space left on device` in the load's output.

## Surprises

- One untagged runner image on the developer's VM, from 2026-11-13, has no labels: it predates the role label. The label-scoped prune correctly keeps it. It was removed by hand along with the rest of that VM's one-off cleanup.
- The 22 s boot is mostly the VZ firmware (about 10 s before the guest kernel starts). Lima's 20 s wait on SSH over vsock overlaps it and ends about 3 s after sshd is ready, so switching SSH off vsock would save at most those 3 s. Left as it is.

## Open items

Both items below are addressed by the `exact-runner-image-builds` change.

- **Concurrent builds share engine-wide tags.** Review round 2 found this. Two checkouts building at once on one Docker engine both write `bench-intake-app:dev` and `bench-intake-personal-guest:dev`. The runner build reads them by name, so it can package the other checkout's app under its own digest. This was already possible before this change, between `pnpm vm:setup` in one checkout and `pnpm dev` in another. The build that runs beside the VM boot only makes the window larger. Closing it needs per-build base tags, with the exact runner from that build loaded. That is left for a later change.
- **Git-ignored files the build still copies.** Review round 3 found this. The digest lists inputs through Git, so a file that Git ignores but the Dockerfile's context still copies, such as one in a local exclude file, doesn't change it. The digest worked this way before this change. Listing inputs by the Docker context's own rules is left for a later change.

## Archive

2026-12-06T19:15+1100 — Synced to the main specs and archived. Merged as #317. Replaced "The runner image is kept current" and "A failed image refresh stops startup" in development-launcher, and "Agent VM size" in shared-vm-execution.
