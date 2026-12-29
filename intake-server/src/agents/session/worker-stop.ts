import { IntakeError } from '#/errors/intake-error.ts'

const STARTUP_REFUSED = 'session_agent_startup_refused'

/** The fixed refusals a session worker stops with, by their message. */
const STOP_CODES = new Set([
  'agent_supervisor_already_running',
  'agent_reap_confirmation_required',
  'session_agent_configuration_required',
  'unsupported_synthetic_route',
  'unsupported_processing_profile',
  'private_agent_state_required',
  'agent_database_required',
  'local_agent_database_required',
  'database_version_quarantined',
  'agent_supervisor_lock_lost',
  'agent_supervisor_writes_in_flight',
  'invalid_log_level',
])

/** A worker that had started stopped for a failure with no code of its own, which is its cause. */
export class SessionWorkerFailed extends IntakeError {
  readonly code = 'session_agent_failed'

  constructor(cause: unknown) {
    super('session_agent_failed', { cause })
  }
}

function namedStopCode(error: unknown) {
  if (error && typeof error === 'object' && 'code' in error && error.code === '42501') {
    return 'agent_database_permission_denied'
  }
  return error instanceof Error && STOP_CODES.has(error.message) ? error.message : undefined
}

/** The stop code operators and tests read: a fixed one, or that the worker failed or never started. */
export function sessionStopCode(error: unknown) {
  return error instanceof SessionWorkerFailed
    ? error.code
    : (namedStopCode(error) ?? STARTUP_REFUSED)
}

/** Runs a worker's `main`, which says when it has started, so a later failure isn't a refused start. */
export async function runStartedWorker(main: (started: () => void) => Promise<void>) {
  let hasStarted = false
  try {
    await main(() => {
      hasStarted = true
    })
  } catch (error) {
    throw hasStarted && namedStopCode(error) === undefined ? new SessionWorkerFailed(error) : error
  }
}
