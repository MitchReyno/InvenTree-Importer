# bi-037-automatic-qualification-cleanup

Confirm automatically that a failed or timed-out VM qualification row left no containers behind, so qualification can run unattended (for example in CI or overnight). This is BI-037. It was designed during [`bi-038-faster-vm-agent-turns`](../archive/2026-12-10-bi-038-faster-vm-agent-turns/) plan review and deferred on 2026-12-09: while qualification is run by hand on a personal VM, the operator checks the VM after any failed row instead.

Not planned yet. Plan it when unattended qualification is wanted. Nothing here has been implemented.

## Draft design (not reviewed again)

- **Row label.** When `INTAKE_QUALIFICATION_ROW` is set, each launcher (`relay.mjs` for the plain route, `tool-turn.sh`, `personal-claude.sh`, `personal-codex.sh`) adds `--label org.invimport.qualification-row=<value>` to every container it starts. `live-tools.sh` adds the same label to its visual-fixture containers.
- **Cleanup check.** A row is clean once its launchers have exited and a successful guest `docker ps -a --filter label=org.invimport.qualification-row=<value>` returns nothing. It doesn't rely on `guest_launch` lines, so a line lost when a relay is killed can't hide a container. The next row starts only after that; otherwise qualification on that VM stops.
- **Regression.** Drop the launchers' stderr and check that cleanup still finds the containers by label.

## Open findings the plan must resolve

From `bi-038-faster-vm-agent-turns` plan review rounds 17–21 (GPT-6.2 Sol); see that change's [`notes.md`](../archive/2026-12-10-bi-038-faster-vm-agent-turns/notes.md).

1. **Long-lived provider services.** `pnpm vm:setup` reprovisions the provider services with `--restart=unless-stopped`, and `hostToolEnv` strips the row variable. Labelled, they can never pass an empty-label check; unlabelled, cleanup can't see them. Distinguish persistent services from disposable row containers: check the services' identities, mounts and image after reprovisioning, require the empty-label query only for disposable containers, and say how to recover from a reprovision that fails partway through.
2. **The label across the guest hop.** The relay's tool branch crosses `limactl shell` and `sudo sh -c` with explicit positional arguments, so an environment variable doesn't reach `tool-turn.sh`. Pass the row ID as an optional quoted launcher argument, test the hop with a fake Lima boundary that clears the environment, and assert the same label on all three containers.
3. **Same class as rounds 17, 19 and 20.** Each cleanup fix added plumbing that opened a new gap. Before adding more, decide whether the production launchers should carry test-only labelling at all, or whether a qualification harness should own its containers some other way.
