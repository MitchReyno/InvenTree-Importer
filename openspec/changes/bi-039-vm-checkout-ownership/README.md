# bi-039-vm-checkout-ownership

Stop one checkout's `pnpm dev` (on a managed VM) or `pnpm vm:setup` from replacing the agent VM's runner image while another checkout's relays are using it. This is BI-039. It came out of [`bi-038-faster-vm-agent-turns`](../archive/2026-12-10-bi-038-faster-vm-agent-turns/) (BI-038) plan review round 33 and was deferred there on 2026-12-09.

Not planned yet, and nothing here is implemented.

## The limit

By default every checkout on a machine targets the same VM and runner tag; `INTAKE_VM_NAME` and `INTAKE_VM_RUNNER_IMAGE` can override them per checkout, and checkouts that share both can replace each other's image. Since BI-038, launchers and the runner must come from the same version: a bundle launcher on an image without bundles fails the guest before it greets. On a managed VM, `pnpm dev` refreshes the image before starting its own relays (on an unmanaged one it only warns, and `pnpm vm:setup` does the refresh), but nothing stops another checkout, such as a pre-BI-038 worktree, from refreshing the same VM while the first checkout's relays run. If the refreshed image lacks the bundles the first checkout's launchers start, that checkout's next guest then fails. The existing supervisor lock (`tooling/dev/supervisor-lock.cjs`) covers sessions in one checkout, not across checkouts. Until this lands, the deployment README's rule applies: stop the other checkout's relays before refreshing.

## Draft direction (not reviewed)

- Record in the VM which checkout's relays currently own it, with enough identity to tell a live owner from a stale record.
- Make `pnpm vm:setup` and the managed refresh in `pnpm dev` refuse to change the runner while another checkout owns the VM, naming that checkout and how to stop it.
- Add a two-checkout regression: the second refresh is refused while the first checkout's relay owns the VM, and allowed once it stops.
- Keep mixed-version support and any runtime fallback out of scope.
