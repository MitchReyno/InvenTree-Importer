import type { LogRedactor } from '#/redaction/log-redaction.ts'
import type { ErrorRecord } from './error-record.ts'

/** Log levels, lowest first. */
export const LEVELS = ['debug', 'info', 'warn', 'error'] as const
export type Level = (typeof LEVELS)[number]

/** The identifiers a log context may bind to every record written inside it. */
export const BINDINGS = ['request_id', 'batch_id', 'lot_id', 'session_id', 'job_id'] as const
export type Binding = (typeof BINDINGS)[number]

/** Longest string a record keeps, in UTF-16 code units, before it is clipped with a marker. */
export const MAX_STRING_CHARS = 4096
/** Longest stack a record keeps. */
export const MAX_STACK_CHARS = 16384
/** Longest error identity (`type`, `name`, `code`) a record keeps, and any string of a cut-down record. */
export const MAX_IDENTITY_CHARS = 256
/** Largest serialized record, newline included, in UTF-8 bytes; relays hold lines this long. */
export const MAX_RECORD_BYTES = 65536
/** A leading error's message and stack once a record has been reduced to fit. */
const REDUCED_MESSAGE_CHARS = 1024
const REDUCED_STACK_CHARS = 4096
/** What a cut-down record keeps besides its envelope, identifiers and leading error. */
const KEPT_WHEN_CUT = ['event', 'message', ...BINDINGS, 'route'] as const

export type LogRecord = Record<string, unknown>

/** What only the process gives a record: when it was written, and by which role. */
export interface Envelope {
  time: string
  role: string
}

/** Every string in a value passed through `transform`, keys left alone. */
// TODO(#948): a credential used as a property name is written as it is.
function mapStrings(
  value: unknown,
  transform: (text: string, key: string) => string,
  key = '',
): unknown {
  if (typeof value === 'string') {
    return transform(value, key)
  }
  if (Array.isArray(value)) {
    return value.map((item) => mapStrings(item, transform, key))
  }
  if (value !== null && typeof value === 'object') {
    const mapped = Object.entries(value).map(([childKey, child]) => [
      childKey,
      mapStrings(child, transform, childKey),
    ])
    return Object.fromEntries(mapped)
  }
  return value
}

function clipped(text: string, limit: number) {
  if (text.length <= limit) {
    return text
  }
  return `${text.slice(0, limit)}…[${text.length - limit} more]`
}

function capString(text: string, key: string) {
  if (key === 'stack') {
    return clipped(text, MAX_STACK_CHARS)
  }
  if (key === 'type' || key === 'name' || key === 'code') {
    return clipped(text, MAX_IDENTITY_CHARS)
  }
  return clipped(text, MAX_STRING_CHARS)
}

function utf8Bytes(text: string) {
  return Buffer.byteLength(text, 'utf8')
}

function isErrorRecord(value: unknown): value is ErrorRecord {
  return (
    value !== null && typeof value === 'object' && typeof Reflect.get(value, 'type') === 'string'
  )
}

/** An error record and everything under it reduced to its identity. */
function identityOf(record: ErrorRecord): ErrorRecord {
  const reduced: ErrorRecord = { type: record.type }
  if (record.name !== undefined) {
    reduced.name = record.name
  }
  if (record.code !== undefined) {
    reduced.code = record.code
  }
  if (record.cause) {
    reduced.cause = identityOf(record.cause)
  }
  if (record.errors) {
    reduced.errors = record.errors.map(identityOf)
  }
  if (record.more_errors !== undefined) {
    reduced.more_errors = record.more_errors
  }
  return reduced
}

function withoutStacks(record: ErrorRecord): ErrorRecord {
  const { stack: _stack, ...rest } = record
  return {
    ...rest,
    ...(record.cause ? { cause: withoutStacks(record.cause) } : {}),
    ...(record.errors ? { errors: record.errors.map(withoutStacks) } : {}),
  }
}

function serialized(record: LogRecord) {
  return `${JSON.stringify(record)}\n`
}

function fits(line: string) {
  return utf8Bytes(line) <= MAX_RECORD_BYTES
}

/** The record with its leading error shortened in three steps, at the first step that fits. */
function shortenedLine(record: LogRecord, leading: ErrorRecord): string | undefined {
  const causesWithoutStacks: ErrorRecord = {
    ...leading,
    ...(leading.cause ? { cause: withoutStacks(leading.cause) } : {}),
    ...(leading.errors ? { errors: leading.errors.map(withoutStacks) } : {}),
  }
  const causesReduced: ErrorRecord = {
    ...causesWithoutStacks,
    ...(leading.cause ? { cause: identityOf(leading.cause) } : {}),
    ...(leading.errors ? { errors: leading.errors.map(identityOf) } : {}),
  }
  const leadingReduced: ErrorRecord = {
    ...identityOf(leading),
    ...(leading.message !== undefined
      ? { message: clipped(leading.message, REDUCED_MESSAGE_CHARS) }
      : {}),
    ...(leading.stack !== undefined ? { stack: clipped(leading.stack, REDUCED_STACK_CHARS) } : {}),
  }
  for (const error of [causesWithoutStacks, causesReduced, leadingReduced]) {
    const line = serialized({ ...record, error })
    if (fits(line)) {
      return line
    }
  }
  return undefined
}

/**
 * The fixed small record: at most thirteen strings of `MAX_IDENTITY_CHARS` each and one number,
 * so it fits whatever the record held.
 */
function cutDownLine(record: LogRecord, wholeBytes: number): string {
  const kept: LogRecord = {}
  for (const key of ['time', 'level', 'role', ...KEPT_WHEN_CUT]) {
    const value = record[key]
    if (typeof value === 'string') {
      kept[key] = clipped(value, MAX_IDENTITY_CHARS)
    }
  }
  // An unmatched request's record says so with a null route.
  if (record.route === null) {
    kept.route = null
  }
  if (isErrorRecord(record.error)) {
    const { type, code } = record.error
    kept.error = {
      type: clipped(type, MAX_IDENTITY_CHARS),
      ...(typeof code === 'string' ? { code: clipped(code, MAX_IDENTITY_CHARS) } : {}),
    }
  }
  const keptBytes = utf8Bytes(serialized(kept))
  return serialized({ ...kept, truncated_bytes: wholeBytes - keptBytes })
}

/** The record with its error shortened, when it has one of our shape and that makes it fit. */
function shortenedOrUndefined(record: LogRecord): string | undefined {
  if (!isErrorRecord(record.error)) {
    return undefined
  }
  try {
    return shortenedLine(record, record.error)
  } catch {
    // A caller's own object under `error` only resembles an error record.
    return undefined
  }
}

/** The record as it is written: whole, shortened in its error, or cut down to the fixed set. */
function fittedLine(record: LogRecord): string {
  const whole = serialized(record)
  if (fits(whole)) {
    return whole
  }
  return shortenedOrUndefined(record) ?? cutDownLine(record, utf8Bytes(whole))
}

function parsedLine(raw: string): LogRecord {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as LogRecord
    }
  } catch {
    // Reported below.
  }
  return { level: 'error', message: 'unreadable log line' }
}

/**
 * A line as the logger serialized it, made into the line that is written: the process's envelope
 * first, every other string redacted and clipped, and the whole held to `MAX_RECORD_BYTES`. The
 * level is the logger's own label, so it is not redacted either.
 */
export function finishedLine(raw: string, envelope: Envelope, redactor: LogRedactor): string {
  const { level, time: _time, role: _role, ...given } = parsedLine(raw)
  // TODO(#945): a credential that spells part of an event code rewrites that code.
  const safe = mapStrings(given, (text, key) => capString(redactor.redact(text), key)) as LogRecord
  const { event, ...fields } = safe
  return fittedLine({
    time: envelope.time,
    level: typeof level === 'string' ? level : 'error',
    role: envelope.role,
    ...(event !== undefined ? { event } : {}),
    ...fields,
  })
}
