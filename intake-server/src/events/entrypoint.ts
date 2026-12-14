import { processLog, processLogFromEnvironment, type EventLog } from './log.ts'

/**
 * The record a process stops with, written whatever the level, with its error. An agent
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

/**
 * Runs an entrypoint's `main` with its root logger. A failure, an invalid `INTAKE_LOG_LEVEL`
 * included, is recorded as `stopRecord` with its error, then `onStop` writes the process's own
 * stop line, and the exit code is set.
 */
export function runEntrypoint(
  role: string,
  main: (log: EventLog) => Promise<unknown>,
  onStop: (error: unknown) => void = () => undefined,
  stopRecord: StopRecord = 'process_stopped',
) {
  const stop = (log: EventLog, error: unknown) => {
    if (typeof stopRecord === 'string') {
      log.write(stopRecord, { error })
    } else {
      log.write(stopRecord.event, { code: stopRecord.code(error), error })
    }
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
