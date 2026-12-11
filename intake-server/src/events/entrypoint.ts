import { processLog, processLogFromEnvironment, type EventLog } from './log.ts'

/** The records a process can stop with: each is written whatever the level, with its error. */
type StopEvent = 'process_stopped' | 'development_decoder_stopped'

/**
 * Runs an entrypoint's `main` with its root logger. A failure, an invalid `INTAKE_LOG_LEVEL`
 * included, is recorded as `stopEvent` with its error, then `onStop` writes the process's own
 * stop line, and the exit code is set.
 */
export function runEntrypoint(
  role: string,
  main: (log: EventLog) => Promise<unknown>,
  onStop: (error: unknown) => void = () => undefined,
  stopEvent: StopEvent = 'process_stopped',
) {
  const stop = (log: EventLog, error: unknown) => {
    log.write(stopEvent, { error })
    onStop(error)
    process.exitCode = 1
  }

  let log: EventLog
  try {
    log = processLogFromEnvironment(role, process.env)
  } catch (error) {
    // No minimum level exists yet; the stop record is written at any level.
    stop(processLog({ role, level: 'error' }), error)
    return
  }
  main(log).catch((error: unknown) => stop(log, error))
}
