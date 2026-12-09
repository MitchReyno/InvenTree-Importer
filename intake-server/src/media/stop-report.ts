/** Bounds for a report that crosses the local decoder owner's process boundary. */
const NAME_MAX = 80
const MESSAGE_MAX = 500
const CODE_MAX = 80
const STACK_MAX = 4_000

/** The fields safe to print. An error object can also carry connection configuration. */
export interface StopReport {
  name: string
  message: string
  code?: string
  errcode?: number
  stack?: string
}

function clip(value: string, max: number) {
  return value.length > max ? value.slice(0, max) : value
}

function stringField(value: unknown, max: number) {
  return typeof value === 'string' ? clip(value, max) : undefined
}

function errcodeField(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

/** Name, message, code and stack only. Other properties on the thrown value are left out. */
export function stopReport(error: unknown): StopReport {
  if (!(error instanceof Error)) {
    return { name: 'unknown', message: 'unknown' }
  }
  // TODO(#488): field types are trusted, so a null or undefined message throws here.
  const report: StopReport = {
    name: clip(error.name || 'Error', NAME_MAX),
    message: clip(error.message, MESSAGE_MAX),
  }
  const code = stringField('code' in error ? error.code : undefined, CODE_MAX)
  if (code) {
    report.code = code
  }
  const errcode = errcodeField('errcode' in error ? error.errcode : undefined)
  if (errcode !== undefined) {
    report.errcode = errcode
  }
  if (error.stack) {
    report.stack = clip(error.stack, STACK_MAX)
  }
  return report
}

/**
 * One JSON line. Stack newlines stay escaped, so the dev terminal keeps one event per line. It
 * takes a built report, so the summary after it describes the same snapshot of the error.
 */
export function stopEventLine(event: string, report: StopReport) {
  return JSON.stringify({ event, ...report })
}

/** C0, DEL and C1 controls: a raw one could break the line or drive the terminal. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/g

function escapeControls(value: string) {
  return value.replace(CONTROL_CHARACTER, (character) => {
    const hex = character.charCodeAt(0).toString(16).padStart(4, '0')
    return `\\u${hex}`
  })
}

function isUnknownStop(report: StopReport) {
  return (
    report.name === 'unknown' &&
    report.message === 'unknown' &&
    report.code === undefined &&
    report.errcode === undefined &&
    report.stack === undefined
  )
}

/**
 * A summary field, escaped. `StopReport`'s types are not checked at runtime: an `Error` can carry
 * a non-string `message` or `name`, which then gets a fixed fallback, and the JSON event keeps it.
 */
function summaryText(value: unknown, fallback: string) {
  if (typeof value !== 'string') {
    return fallback
  }
  return escapeControls(value)
}

/** The code if there is one, then the sqlite errcode, then the error's name. */
function stopLabel(report: StopReport): unknown {
  if (typeof report.code === 'string') {
    return report.code
  }
  if (Number.isSafeInteger(report.errcode)) {
    return String(report.errcode)
  }
  return report.name
}

/**
 * The plain-text line after the JSON event. It uses the same bounded fields, never the stack,
 * and escapes control characters so the summary is always one line.
 */
export function stopSummary(report: StopReport) {
  if (isUnknownStop(report)) {
    return 'Development decoder stopped for an unknown reason. Inspect retained commands.'
  }
  const label = summaryText(stopLabel(report), 'unreadable error name')
  const message = summaryText(report.message, 'unreadable message')
  return `Development decoder stopped: ${label}: ${message}. Inspect retained commands.`
}

export interface OwnerFailureMessage extends StopReport {
  failed: true
}

/** What the local decoder owner sends. Its own standard error is discarded by the launcher. */
export function ownerFailureMessage(error: unknown): OwnerFailureMessage {
  return { failed: true, ...stopReport(error) }
}

/**
 * The line the electing process should write, or undefined when the message is not a failure
 * report. A report is accepted only with its own string fields, so an unexpected message cannot
 * copy itself into the log.
 */
export function ownerFailureLine(message: unknown) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return undefined
  }
  const record = message as Record<string, unknown>
  if (record.failed !== true) {
    return undefined
  }
  const name = stringField(record.name, NAME_MAX)
  const text = stringField(record.message, MESSAGE_MAX)
  if (name === undefined || text === undefined) {
    return undefined
  }
  const report: StopReport = { name, message: text }
  const code = stringField(record.code, CODE_MAX)
  if (code) {
    report.code = code
  }
  const errcode = errcodeField(record.errcode)
  if (errcode !== undefined) {
    report.errcode = errcode
  }
  const stack = stringField(record.stack, STACK_MAX)
  if (stack) {
    report.stack = stack
  }
  return JSON.stringify({ event: 'local_decoder_owner_failed', ...report })
}
