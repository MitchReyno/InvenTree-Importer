# Change proposal

## Problem and intended outcome

A cancelled agent turn can keep its slot after the agent VM has already removed the process. The removal check asks once. If that ask misses the receipt, the session stays `running` and holds the slot until the session worker process starts again. On a long-lived `pnpm dev` that restart does not happen, so the slot stays occupied and a fresh session cannot take it.

The same worker should accept a receipt that arrives a few seconds late, and should look again at a slot whose turn it is no longer driving. A slot is still released only when the guest confirms the exact command's removal.

## Change identity and linked items

Change name: `recheck-unconfirmed-agent-reaps`.

Linked BI items: None. This repairs recovery of an already specified session slot. It is not a new backlog item.

## Current behavior and evidence

Observed on 2026-12-01 for Examine session `be021ed7-10e2-4874-bcf4-3a1aad46e543`, attempt `0f0ccd7a-da7c-43f1-93ea-303b959172e8`. The turn reported that it was reading the batch, then at 03:37 recorded `agent_reap_pending`. The attempt was cancelled at 04:02. Eight hours later `session_state` was still `running`, the slot was still held, and Start fresh was refused. The VM had no live turn container. The journal and `.reaped` receipt for that turn were identical.

The host probe (`probeTerminal` in `shared-vm/coordinator.ts`) returns on the first error. The guest polls the receipt for 12 seconds and then fails that connection. The host's 45 second budget is not used for another ask. `recoverHeldCapacity` runs only when a worker starts (`session-worker-main.ts`). A worker that stays up never reads a receipt that lands after that one ask.

Restarting the session worker on 2026-12-01 logged `held_capacity_released` with reason `vm_worker_removed` for that attempt, which is the existing startup check seeing the receipt. That restart does not stop the next late receipt from sticking for the life of the process.

## Scope and non-goals

Included: retry a removal probe until its existing 45 second budget ends, and recheck settled slots on the running session worker with the existing confirm-and-release decision.

Not included: killing a process to free a slot, releasing a slot with no receipt, changing the guest image or the 12 second guest poll, recording host process groups, or changing when a startup with an unconfirmed slot still refuses to start.

## Reuse and dependency assessment

No new package. The confirmation, the release transaction and the diagnostic rule already exist in `held-capacity.ts` and `interruptSession`.

| Option                                                                                | Goal fit and strengths                                                                                                                    | Limitations, risks and total adoption cost                                                                                                  | Primary evidence and date checked                                                                                                                              | Unknowns / proof of fit                                                                              |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Extend `probeTerminal` and call `recoverHeldCapacity` from the running session worker | Reuses the guest receipt, the exact-command probe and the release that already interrupts the session. No dependency and no guest deploy. | A missing receipt still costs one probe bound per check. The worker must not probe a turn it is still driving.                              | `intake-server/src/agents/held-capacity.ts` and `shared-vm/coordinator.ts`, read 2026-12-01. The stuck session's receipt matched its journal the same day.     | The process test has to show a dropped probe and a later confirmation. It does not boot the real VM. |
| Restart the worker whenever a reap stays pending                                      | The startup check would see the receipt.                                                                                                  | Drops every other session and the scheduler to clear one slot, and still misses a receipt that is not written yet at the moment of restart. | `requireFreeCapacity` throws `agent_reap_confirmation_required` while anything stays held, so a restart cannot serve other work until every slot is confirmed. | None.                                                                                                |
| Shorten or remove the "keep the slot" rule                                            | Would free the slot immediately.                                                                                                          | Releases a slot while the process might still be running. The existing spec forbids that.                                                   | `openspec/specs/processing-agent-sessions/spec.md` requirement "Cancellation and recovery", and `heldCapacityVerdict`.                                         | None.                                                                                                |

Recommended direction: extend the existing check. A new library cannot see the guest receipt or the supervisor lock, and releasing without a receipt breaks the rule this change is keeping.

## Capabilities

### New capabilities

None.

### Modified capabilities

`processing-agent-sessions`. Cancellation still keeps an unconfirmed slot. The removal check keeps asking for its budget, and a worker that stays up repeats the check for slots it is not driving.

## Impact and dependencies

Intake server session worker and the shared-VM coordinator. No migration, no contract change and no guest image change. A slot released this way uses the existing interruption, which keeps `agent_reap_pending` when that turn already recorded it. An attempt that Processing has already cancelled settles as cancelled rather than being revived.

Depends on the held-capacity check already in the tree (`bi-024-recover-stale-agent-slots`). This change does not repeat that startup refusal.

## Open decisions and assumptions

The live check waits 15 seconds after the previous one. That is long enough not to probe continuously when a receipt is absent, and short enough that a late receipt does not wait for a process restart. Assumed, not a product setting.

The live check uses the same 45 second probe bound as startup. A receipt that is already on disk is answered on the first read.
