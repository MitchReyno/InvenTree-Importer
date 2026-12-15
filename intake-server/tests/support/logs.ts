import { systemClock } from '#/time/clock.ts'
import assert from 'node:assert/strict'
import { recordingLog, type EventLog } from '#/events/log.ts'

/** A test logger that fails the test on any `warn` or `error` record, naming its event. */
export function failOnWarnings(): EventLog {
  const log = recordingLog({ clock: systemClock })
  const checked: EventLog = {
    write(event, fields, options) {
      log.write(event, fields, options)
      const record = log.records.at(-1)
      if (record && (record.level === 'warn' || record.level === 'error')) {
        assert.fail(String(record.event))
      }
    },
    child: () => checked,
    enabled: (level) => log.enabled(level),
    redirect: (sink) => log.redirect(sink),
  }
  return checked
}

/** The error record a process would log for this failure, as one line. */
export function loggedErrorLine(error: unknown): string {
  const log = recordingLog({ clock: systemClock, role: 'test' })
  log.write('process_stopped', { error })
  return log.lines[0]!
}
