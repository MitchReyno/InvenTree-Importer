import assert from 'node:assert/strict'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import type { Level } from '#/events/log.ts'
import {
  configureLog,
  log,
  recordStream,
  swapLogStream,
  type LogRecord,
  type LogSettings,
} from '#/events/log.ts'
import type { LogRedactor } from '#/redaction/log-redaction.ts'
import { processRedactor } from '#/redaction/secrets.ts'

const isWarning = (record: LogRecord) => record.level === 'warn' || record.level === 'error'

/** Fails the test when it ends if anything wrote a `warn` or `error` record, naming its event. */
export function failOnWarnings(t: TestHooks) {
  const captured = captureLogs(t)
  testCleanup(t).after(() => {
    const warning = captured.records.find(isWarning)
    if (warning) {
      assert.fail(String(warning.event ?? warning.message))
    }
  })
}

/** The error record a process would log for this failure, as one line. */
export function loggedErrorLine(error: unknown): string {
  const capture = startLogCapture()
  try {
    log.error({ event: 'process_stopped', error })
  } finally {
    capture.stop()
  }
  return capture.lines[0]!
}

/** What a test's logging wrote: each line as written, and each parsed back. */
export interface CapturedLogs {
  readonly lines: string[]
  readonly records: LogRecord[]
}

export interface CaptureOptions {
  /** The minimum level while capturing; `debug` unless the test says. */
  level?: Level
  role?: string
  /** The process's redactor unless the test gives its own. */
  redactor?: LogRedactor
  /** Keeps only the records it accepts, for a test whose other code also writes. */
  keep?: (record: LogRecord) => boolean
}

/** The settings of each capture still running, oldest first, over those from before the first. */
const capturing: LogSettings[] = []
let settingsBefore: LogSettings | undefined

/**
 * Starts capturing every record written through the process's logger, and returns what is
 * captured with the function that stops it. For a fixture with no test context; a test calls
 * `captureLogs`. While several captures run, the most recent receives the records, and stopping
 * one in any order hands back to the most recent still running.
 */
export function startLogCapture(options: CaptureOptions = {}): CapturedLogs & { stop(): void } {
  const lines: string[] = []
  const records: LogRecord[] = []
  const stream = recordStream(options.redactor ?? processRedactor(), (line) => {
    const record = JSON.parse(line) as LogRecord
    if (options.keep && !options.keep(record)) {
      return
    }
    lines.push(line)
    records.push(record)
  })
  const restoreStream = swapLogStream(stream)
  const mine: LogSettings = { role: options.role ?? 'test', level: options.level ?? 'debug' }
  const earlier = configureLog(mine)
  if (capturing.length === 0) {
    settingsBefore = earlier
  }
  capturing.push(mine)
  return {
    lines,
    records,
    stop() {
      const at = capturing.indexOf(mine)
      if (at === -1) {
        return
      }
      capturing.splice(at, 1)
      configureLog(capturing.at(-1) ?? settingsBefore!)
      restoreStream()
    },
  }
}

/**
 * Captures every record written through the process's logger until the test ends: the server's
 * own, Fastify's and any child logger's. Nothing captured reaches stderr. A capturing test needs a
 * clock installed, since each record is stamped from it.
 */
export function captureLogs(t: TestHooks, options: CaptureOptions = {}): CapturedLogs {
  const capture = startLogCapture(options)
  testCleanup(t).after(capture.stop)
  return { lines: capture.lines, records: capture.records }
}
