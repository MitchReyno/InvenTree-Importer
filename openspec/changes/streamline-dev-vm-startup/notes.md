# Implementation notes

## Departures from the plan

- The plan first included a free-space check before each load, requiring the runner image's full size free. A live refresh on 2026-12-04 showed the guest wrote only the layers it lacked: free space dipped about 1.2 GB for a 4.8 GB image. The check would have refused loads that fit, so it was replaced by recognising `no space left on device` in the load's output.

## Surprises

- One untagged runner image on the developer's VM, from 2026-11-13, has no labels: it predates the role label. The label-scoped prune correctly keeps it. It was removed by hand along with the rest of that VM's one-off cleanup.
- The 22 s boot is mostly the VZ firmware (about 10 s before the guest kernel starts). Lima's 20 s wait on SSH over vsock overlaps it and ends about 3 s after sshd is ready, so switching SSH off vsock would save at most those 3 s. Left as it is.

## Open items

None.
