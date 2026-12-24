import { IntakeError } from '#/errors/intake-error.ts'
import { writeWhole } from '#/events/log.ts'
import type { LogRedactor } from '#/redaction/log-redaction.ts'
import { processRedactor } from '#/redaction/secrets.ts'

/** Bounds for a report that crosses the local decoder owner's process boundary. */
const NAME_MAX = 80
const MESSAGE_MAX = 500
const CODE_MAX = 80
const STACK_MAX = 4_000
/** What a report says in place of a message that is not a string. */
const UNREADABLE_MESSAGE = 'unreadable message'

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

/** Redacted before it is clipped, so a cut can never leave part of a credential behind. */
function redactedClip(value: string, max: number, redactor: LogRedactor) {
  return clip(redactor.redact(value), max)
}

function errcodeField(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined
}

/**
 * Name, message, code and stack only; name, message and stack are redacted before they are
 * clipped. Other properties on the thrown value are left out.
 */
export function stopReport(error: unknown, redactor: LogRedactor = processRedactor()): StopReport {
  if (!(error instanceof Error)) {
    return { name: 'unknown', message: 'unknown' }
  }
  const report: StopReport = {
    name: redactedClip(
      typeof error.name === 'string' && error.name ? error.name : 'Error',
      NAME_MAX,
      redactor,
    ),
    message:
      typeof error.message === 'string'
        ? redactedClip(error.message, MESSAGE_MAX, redactor)
        : UNREADABLE_MESSAGE,
  }
  // TODO(#781): a string code is clipped but not redacted.
  const code = stringField('code' in error ? error.code : undefined, CODE_MAX)
  if (code) {
    report.code = code
  }
  const errcode = errcodeField('errcode' in error ? error.errcode : undefined)
  if (errcode !== undefined) {
    report.errcode = errcode
  }
  if (typeof error.stack === 'string' && error.stack) {
    report.stack = redactedClip(error.stack, STACK_MAX, redactor)
  }
  return report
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
 * The plain-text line after the stop record. It uses the report's redacted, bounded fields, never
 * the stack, and escapes control characters so the summary is always one line.
 */
export function stopSummary(report: StopReport) {
  if (isUnknownStop(report)) {
    return 'Development decoder stopped for an unknown reason. Inspect retained commands.'
  }
  const label = summaryText(stopLabel(report), 'unreadable error name')
  const message = summaryText(report.message, UNREADABLE_MESSAGE)
  return `Development decoder stopped: ${label}: ${message}. Inspect retained commands.`
}

export interface OwnerFailureMessage extends StopReport {
  failed: true
}

/** What the local decoder owner sends. Its own standard error is discarded by the launcher. */
export function ownerFailureMessage(error: unknown): OwnerFailureMessage {
  return { failed: true, ...stopReport(error) }
}

/** The local decoder owner stopped before it was ready; its report is the cause. */
export class LocalDecoderOwnerFailed extends IntakeError {
  readonly code = 'local_decoder_owner_failed'
}

/**
 * The error the electing process rejects with, its cause rebuilt from the owner's report, or
 * undefined when the message is not a failure report. A report is accepted only with its own
 * string fields, so an unexpected message cannot copy itself into the log.
 */
export function ownerFailure(message: unknown): LocalDecoderOwnerFailed | undefined {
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
  const cause = Object.assign(new Error(report.message), { name: report.name })
  if (report.code !== undefined) {
    Object.assign(cause, { code: report.code })
  }
  if (report.errcode !== undefined) {
    Object.assign(cause, { errcode: report.errcode })
  }
  cause.stack = report.stack
  return new LocalDecoderOwnerFailed('local_decoder_owner_failed', { cause })
}

/** Writes the development decoder's redacted one-line stop summary for `error`. */
export function writeDevelopmentDecoderStop(
  error: unknown,
  write: (line: string) => void = (line) => writeWhole(2, line),
) {
  write(`${stopSummary(stopReport(error))}\n`)
}
