# Qualify concurrent VM relay turns

Done. The implementation merged in #298, and the live check of concurrent sessions for one provider has passed on the local Apple Silicon VM.

On 2026-12-29, during BI-072's live batch, three Claude Research turns from three sessions overlapped for 74 seconds on `bench-agent-m1-local`. The runner image was built that day. All three finished. The times come from each turn's recorded duration and the time its raw output was stored.

The run never found a lane busy or absent, so it doesn't show how those are handled on the VM.

See the [archived implementation](../2026-12-01-concurrent-vm-relay-turns/) for the original scope and evidence. This brief covers only the live check.
