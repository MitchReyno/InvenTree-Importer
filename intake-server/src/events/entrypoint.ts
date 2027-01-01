import { configureLog, configureLogFromEnvironment, log } from './log.ts'
import { clock } from '#/time/clock.ts'

/**
 * The record a process stops with, an error, with what stopped it. An agent
 * supervisor's also names its stop code, which its tests and operators read.
 */
type StopRecord =
  | 'process_stopped'
  | 'development_decoder_stopped'
  | 'guest_turn_refused'
  | {
      event: 'session_agent_stopped' | 'native_agent_stopped'
      code: (error: unknown) => string
    }

/** How long a stopped process may take to end by itself before it is made to exit. */
export const STOP_EXIT_GRACE_MS = 2000

/**
 * Configures the process's logger, then runs an entrypoint's `main`. A failure, an invalid
 * `INTAKE_LOG_LEVEL` included, is recorded as `stopRecord` with its error, then `onStop` writes
 * the process's own stop line, and the exit code is set. A process that a listener or pool still holds open is made
 * to exit after `STOP_EXIT_GRACE_MS`, so its supervisor sees it stop.
 */
export function runEntrypoint(
  role: string,
  main: () => Promise<unknown>,
  onStop: (error: unknown) => void = () => undefined,
  stopRecord: StopRecord = 'process_stopped',
) {
  const stop = (error: unknown) => {
    if (typeof stopRecord === 'string') {
      log.error({ event: stopRecord, error })
    } else {
      log.error({ event: stopRecord.event, code: stopRecord.code(error), error })
    }
    onStop(error)
    process.exitCode = 1
    clock.after(STOP_EXIT_GRACE_MS, () => process.exit(1), { unref: true })
  }

  try {
    configureLogFromEnvironment(role, process.env)
  } catch (error) {
    // No minimum level exists yet, so the stop record is written under the strictest one.
    configureLog({ role, level: 'error' })
    stop(error)
    return
  }
  main().catch(stop)
}
