import { IntakeError } from '#/errors/intake-error.ts'
import type { ExclusiveProcess } from '#/workers/process-lock.service.ts'

/** `hashtextextended` seeds: the runner's lock, and the fence ordering its writes against a new one. */
const RUNNER_LOCK_SEED = 7330
const RUNNER_FENCE_SEED = 7331

/** Another runner has the deployment, or may: this one must claim nothing more and end. */
export class RunnerLockLostError extends IntakeError {
  readonly code = 'apply_runner_lock_lost'

  constructor(cause?: unknown) {
    super('apply_runner_lock_lost', { cause })
    this.name = 'RunnerLockLostError'
  }
}

/** The one apply runner that may run for a deployment. */
export function applyRunner(deploymentId: string): ExclusiveProcess {
  return {
    lock: { name: `apply-runner:${deploymentId}`, seed: RUNNER_LOCK_SEED },
    fence: { name: `apply-runner-fence:${deploymentId}`, seed: RUNNER_FENCE_SEED },
    refusals: {
      alreadyRunning: 'apply_runner_already_running',
      writesInFlight: 'apply_runner_writes_in_flight',
      identityUnavailable: 'apply_runner_identity_unavailable',
    },
    lost: (cause) => new RunnerLockLostError(cause),
  }
}
