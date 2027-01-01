# bi-062-monotonic-deadlines-and-clock-timers

Put intake-server deadlines on the monotonic clock and their timers on the injected clock. See [proposal.md](proposal.md), [design.md](design.md) and [tasks.md](tasks.md) for the full plan.

Deferred from [`bi-055-inject-the-clock`](../2026-12-15-bi-055-inject-the-clock) (BI-055) by Mitch on 2026-12-14, after two review rounds of that plan found that each deadline has its own readers and semantics. That change injects every time read and leaves each on the clock it uses; this one changes which clock a deadline uses, one budget at a time. It owns #481 (`AgentChild.close()` times its reap on the wall clock).

## What the review rounds found

Carry these into the plan. Each is a way a mechanical wall-to-monotonic conversion goes wrong.

- **A reading with two consumers.** `header/connection.ts` uses one wall reading to stamp `observed_at`, to mark a future-dated observation stale and to force a new probe. Its test requires a reachable status to go stale after a backward clock step. Split the reading; keep the invalidation on wall time.
- **A wall expiry that is also a gate.** `provider-status-channel.ts`'s `notifyBefore` uses the wall expiry to bound the wait for a connection and to decide whether to send at all. It serves the credential request and reply and the status reply. Separate the monotonic wait from the final wall-expiry gate, and keep admission and the credential replay fence on wall time.
- **A time that outlives the process stays on wall time:** the channels' `expires_at`, the Codex login's `expires` kept in its completion record and compared after a restart, the wake sweep's minute bucket in a DBOS workflow id, and the credential process's start marker.
- **Integer-only interfaces.** `performance.now()` is fractional. The Match transport's timeout (including Review's `reader.list` calls), the guest's `within_ms` on status and catalogue requests and the raw-output `cutoff_ms` require whole milliseconds.
- **Samples that must stay monotonic.** The VM timing log's `at_ms` is a monotonic sample by definition (`events/catalogue.ts`).
- **A budget's timers are not all in one file.** The Match list read passes its remaining time to the inventory transport and the bounded body reader, which set real timers; `records/existing.ts` and Review's `match-gate.service.ts` / `prepare-selection.service.ts` do the same. Convert a budget with every timer that enforces it, and tell a timeout derived from a caller's budget from a fixed transport cap.
- **Timer reference behaviour.** Eleven timer `.unref()` sites plus `timers/promises` `{ ref: false }` (e.g. `shared-vm/coordinator.ts` release hold) unreference their timers, while `provider-status-channel.ts` keeps its timer referenced on purpose. `Clock.after` must accept `{ unref?: boolean }` so each call preserves its exact reference behaviour.
- **One value, readers in several files.** The raw-output cutoff is produced in `session-runner.service.ts` and read in `session-adapters.ts`, `coordinator.ts`, `tool-client.ts`, `raw-output-trailer.ts`, `guest-turn.ts` and `worker-turn.ts`. Convert producer and all readers atomically with an explicit cutoff type so origins cannot mix.
- **Turn deadlines inside DBOS steps** (`session-worker-main.ts`) stay inside their `DBOS.runStep` callbacks so a replay reuses the recorded step result, while a newly executed step computes a fresh local deadline.
