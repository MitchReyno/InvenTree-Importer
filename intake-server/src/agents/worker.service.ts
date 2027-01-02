import type { Pool } from 'pg'
import { lockExclusiveProcess, type ProcessLock } from '#/workers/process-lock.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { requireFreeCapacity, type HeldCapacityChecks } from './held-capacity.service.ts'
import { agentSupervisor } from './supervisor-fence.service.ts'

/** The connection holding the actor's supervisor lock, and the fence its writes pass. */
export type SupervisorLock = ProcessLock

export interface SupervisorLockOptions {
  /** Overrides `SUPERVISOR_FENCE_WAIT_MS`, for tests. */
  fenceWaitMs?: number
}

/**
 * Takes the actor's supervisor lock, so a second supervisor cannot claim this actor, then waits
 * for a previous holder's fenced writes still in flight. The returned connection holds the lock;
 * destroying that connection releases only this lock.
 */
export function lockAgentSupervisor(
  pool: Pool,
  config: ProcessingConfig,
  options: SupervisorLockOptions = {},
): Promise<SupervisorLock> {
  return lockExclusiveProcess(pool, agentSupervisor(config.actorId), options.fenceWaitMs)
}

/**
 * The lock, then the held-capacity check: a session child may outlive its worker, so a held
 * slot is released only once its turn is confirmed gone, and otherwise refuses.
 */
export async function acquireAgentSupervisor(
  pool: Pool,
  config: ProcessingConfig,
  checks: HeldCapacityChecks,
): Promise<SupervisorLock> {
  const lock = await lockAgentSupervisor(pool, config)
  try {
    await requireFreeCapacity(lock.owner, config, checks)
    return lock
  } catch (error) {
    lock.owner.release(true)
    throw error
  }
}
