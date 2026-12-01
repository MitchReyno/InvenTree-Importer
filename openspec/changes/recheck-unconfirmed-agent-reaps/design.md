# Design assessment

## Context and grounding

The session worker, the shared-VM coordinator and `held-capacity.ts` already own this. Complexity is moderate: two call sites change, and the release transaction does not.

A cancelled VM turn asks the guest whether the worker container was removed. Only `worker_removed` for the exact command counts. The guest gives that answer after `tool-turn.sh` has removed the container and written `<lineage>/<attempt>-<turn>.reaped`. The host probe today returns on the first connection error, so a receipt written just after that error is ignored until the next process start.

## Goals and constraints

See the proposal. Constraints that stay:

- Never release on a guess. No receipt, no release.
- Do not probe or release a slot whose turn this process is still driving.
- A startup that still cannot confirm a held slot keeps refusing with `agent_reap_confirmation_required`.
- No guest protocol or runner image change.

## Decisions and alternatives

### D1. Retry the removal probe until the budget ends

`probeTerminal` keeps its 45 second budget for `requireReap`. A dropped connection, a guest error, or an outcome other than `worker_removed` closes that connection and the probe takes the next idle relay until the budget ends. A probe that is not asking for a reap still returns the first answer or the first error, as it does today.

Rejected: raising the guest's 12 second poll. That needs a new runner image, and the host can already ask again on a new connection. The 12 second poll remains the wait for one relay to finish writing the receipt.

### D2. Recheck settled slots on the running worker

After each pass, if 15 seconds have elapsed since the previous check finished (`SETTLED_REAP_RECHECK_MS`), the worker runs `recheckSettledCapacity`. That is `recoverHeldCapacity` with the attempt ids still in `turnTracker` left out, then the existing release log for slots that were released. It does not call `requireFreeCapacity`, so an unconfirmed slot does not stop the worker.

The check does not run on the supervisor connection at the same time as another check. Shutdown aborts it and waits for it before releasing that connection. The attempt ids are copied when the check starts, so a turn that ends during the check is left for the next one.

Rejected: awaiting the probe inside the 500 ms pass. A missing receipt can take the whole probe bound, and dispatch has to keep moving. The check runs beside the pass.

Rejected: probing every held slot, including the one the worker is driving. That slot has no receipt yet, and the probe would spend its budget on a live turn.

## State, authority and failure behavior

```text
turn probe     ask until 45 s; worker_removed settles the turn; otherwise agent_reap_pending, slot kept
later check    skip attempts still driving; same verdict as startup
confirmed      interrupt the session and clear the slot, in the existing transaction
unconfirmed    slot stays; worker keeps serving; no log on every quiet check
startup        unchanged: confirm or refuse to start
```

The release transaction is the one startup uses. `interruptSession` records `agent_worker_interrupted` only when that turn has no failure yet, because the failure insert does nothing on conflict. An attempt Processing has already cancelled is stored as cancelled by `setSessionState`, which does not revive it.

A check that throws is logged as `agent_reap_recheck_retrying` and tried again after the interval. Shutdown is not logged as a failure.

## Verification strategy

| Check | Boundary it establishes |
| --- | --- |
| Process: cancel a VM turn, drop the first removal probe, answer `worker_removed` on the next | The same turn releases the slot. The failure is `agent_cancelled`, not a pending reap. Fails before the retry. |
| Process: cancel a VM turn and answer nothing until `agent_reap_pending` is recorded, then answer `worker_removed` | The same process releases the slot without restarting. The pending reap stays the turn's only diagnostic. Fails before the live recheck. |
| Existing stale-slot process tests | Startup refusal and the late-proof-during-shutdown rule are unchanged. |

The fake guest speaks the probe protocol. It does not run `tool-turn.sh`, so the receipt file itself is not what these tests read. The 2026-12-01 session showed that file already matches what the guest probe accepts.

## Migration, rollout and recovery

No migration and no guest image change. A worker already running keeps the old behavior until it is restarted onto this build. After that, a late receipt releases the slot on the next check. Rollback is the previous build. Slots held at rollback stay held until the next start, as they do today.

## Risks and open decisions

A guest that never writes a receipt still holds the slot, by design. The live check will ask until the process restarts, then startup still refuses if the receipt is missing.

None left open.
