import type { PoolClient } from 'pg'
import { IntakeError } from '#/errors/intake-error.ts'
import {
  FENCE_WAIT_MS,
  requireProcessFence,
  type ExclusiveProcess,
  type FencedWrite,
  type ProcessFence,
} from '#/workers/process-lock.service.ts'

/** `hashtextextended` seeds: the supervisor lock, and the fence ordering writes against a new one. */
const SUPERVISOR_LOCK_SEED = 7318
export const SUPERVISOR_FENCE_SEED = 7320

/**
 * How long a new supervisor waits for a lost worker's fenced writes. Kept well inside
 * `SETTLEMENT_FENCE_RETRY_MS`, so a lost worker's refused settlement can still retry after a
 * replacement that refuses to start has let the lock go.
 */
export const SUPERVISOR_FENCE_WAIT_MS = FENCE_WAIT_MS

/** A fenced write refused before it wrote anything, so it is safe to retry. */
export class SupervisorLockLostError extends IntakeError {
  readonly code = 'agent_supervisor_lock_lost'

  constructor(cause?: unknown) {
    super('agent_supervisor_lock_lost', { cause })
    this.name = 'SupervisorLockLostError'
  }
}

export function supervisorFenceName(actorId: string) {
  return `agent-supervisor-fence:${actorId}`
}

/** The one session worker that may run for an actor. */
export function agentSupervisor(actorId: string): ExclusiveProcess {
  return {
    lock: { name: `agent-supervisor:${actorId}`, seed: SUPERVISOR_LOCK_SEED },
    fence: { name: supervisorFenceName(actorId), seed: SUPERVISOR_FENCE_SEED },
    refusals: {
      alreadyRunning: 'agent_supervisor_already_running',
      writesInFlight: 'agent_supervisor_writes_in_flight',
      identityUnavailable: 'agent_supervisor_identity_unavailable',
    },
    lost: (cause) => new SupervisorLockLostError(cause),
  }
}

/** The connection holding a worker's supervisor lock. */
export type SupervisorFence = ProcessFence

/**
 * Run first in a transaction that claims, records or settles held capacity. `ownership` writes
 * start or extend it (a slot claim, a turn child record); `settlement` ends a turn and releases its
 * slot. The media and research workers, and tests that run turns without a supervisor, pass none.
 */
export function requireSupervisorFence(
  client: PoolClient,
  fence: SupervisorFence | undefined,
  write: FencedWrite,
) {
  return requireProcessFence(client, fence, write)
}
