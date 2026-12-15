import { writeSync } from 'node:fs'
import { IntakeError } from '#/errors/intake-error.ts'
import type { LogRedactor } from '#/redaction/log-redaction.ts'
import type { Clock } from '#/time/clock.ts'
import { processRedactor, registerEnvironmentSecrets } from '#/redaction/secrets.ts'
import {
  BINDINGS,
  LEVELS,
  eventSpec,
  type Binding,
  type EventCode,
  type FieldsOf,
  type Level,
} from './catalogue.ts'
import { errorRecord, type ErrorRecord } from './error-record.ts'

/** Longest string a record keeps, in UTF-16 code units, before it is clipped with a marker. */
export const MAX_STRING_CHARS = 4096
/** Longest stack a record keeps. */
export const MAX_STACK_CHARS = 16384
/** Longest error identity (`type`, `name`, `code`) a record keeps. */
export const MAX_IDENTITY_CHARS = 256
/** Largest serialized record, newline included, in UTF-8 bytes; relays hold lines this long. */
export const MAX_RECORD_BYTES = 65536
/** A leading error's message and stack once a record has been reduced to fit. */
const REDUCED_MESSAGE_CHARS = 1024
const REDUCED_STACK_CHARS = 4096
/** How long one wait for a full pipe lasts before the write is tried again. */
const FULL_PIPE_WAIT_MS = 5

export type LogRecord = Record<string, unknown>

export interface WriteOptions {
  /** Overrides the event's level for this record, such as health requests at `debug`. */
  level?: Level
}

export interface EventLog {
  write<E extends EventCode>(event: E, fields?: FieldsOf<E>, options?: WriteOptions): void
  /** A logger whose records also carry these bindings. */
  child(bindings: Partial<Record<Binding, string>>): EventLog
  /**
   * This logger with each formatted line handed to `sink` instead of written, for records a
   * process writes off the event loop.
   */
  redirect(sink: (line: string) => void): EventLog
  enabled(level: Level): boolean
}

/** `INTAKE_LOG_LEVEL` names no level. */
export class InvalidLogLevel extends IntakeError {
  readonly code = 'invalid_log_level'
}

/** The minimum level `INTAKE_LOG_LEVEL` names; `info` only when it is unset, not when empty. */
export function parseLogLevel(value: string | undefined): Level {
  if (value === undefined) {
    return 'info'
  }
  if (!(LEVELS as readonly string[]).includes(value)) {
    throw new InvalidLogLevel('invalid_log_level', { context: { value } })
  }
  return value as Level
}

function rank(level: Level) {
  return LEVELS.indexOf(level)
}

/** One record's pipeline from fields to a line, shared by the real writer and the test double. */
interface Formatter {
  role: string
  level: Level
  redactor: LogRedactor
  clock: Pick<Clock, 'wallNow'>
}

function buildFields(event: EventCode, fields: Record<string, unknown>) {
  const declared = eventSpec(event).fields
  const built: LogRecord = {}
  let dropped = 0
  for (const [key, value] of Object.entries(fields)) {
    // TODO(#725): an explicit `error: undefined` (a caught `throw undefined`) is dropped here.
    if (value === undefined) {
      continue
    }
    const kind = declared[key]
    if (kind === 'error') {
      built[key] = errorRecord(value, event)
      continue
    }
    const fits =
      (kind === 'string' && (typeof value === 'string' || value === null)) ||
      (kind === 'number' &&
        ((typeof value === 'number' && Number.isFinite(value)) || value === null)) ||
      (kind === 'boolean' && typeof value === 'boolean')
    if (fits) {
      built[key] = value
    } else {
      dropped += 1
    }
  }
  return { built, dropped }
}

/** Every string in a value passed through `transform`, keys left alone. */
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
    const mapped: LogRecord = {}
    for (const [childKey, child] of Object.entries(value)) {
      mapped[childKey] = mapStrings(child, transform, childKey)
    }
    return mapped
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
  return value !== null && typeof value === 'object' && 'type' in value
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

function countErrors(record: ErrorRecord): number {
  return (
    1 +
    (record.cause ? countErrors(record.cause) : 0) +
    (record.errors ?? []).map(countErrors).reduce((a, b) => a + b, 0)
  )
}

/** The record as it is written: whole, or reduced in the design's fixed order until it fits. */
function fittedLine(envelope: LogRecord, fields: LogRecord): string {
  const line = (body: LogRecord) => `${JSON.stringify({ ...envelope, ...body })}\n`

  const fits = (text: string) => utf8Bytes(text) <= MAX_RECORD_BYTES

  const whole = line(fields)
  if (fits(whole)) {
    return whole
  }
  const errorKey = Object.keys(fields).find((key) => isErrorRecord(fields[key]))
  const leading = errorKey ? (fields[errorKey] as ErrorRecord) : undefined

  const withError = (error: ErrorRecord, others: LogRecord) =>
    errorKey ? { ...others, [errorKey]: error } : others

  if (leading) {
    // 1. The causes' stacks go.
    const causesWithoutStacks: ErrorRecord = {
      ...leading,
      ...(leading.cause ? { cause: withoutStacks(leading.cause) } : {}),
      ...(leading.errors ? { errors: leading.errors.map(withoutStacks) } : {}),
    }
    const first = line(withError(causesWithoutStacks, fields))
    if (fits(first)) {
      return first
    }
    // 2. The causes are reduced to their identities.
    const causesReduced: ErrorRecord = {
      ...causesWithoutStacks,
      ...(leading.cause ? { cause: identityOf(leading.cause) } : {}),
      ...(leading.errors ? { errors: leading.errors.map(identityOf) } : {}),
    }
    const second = line(withError(causesReduced, fields))
    if (fits(second)) {
      return second
    }
    // 3. The leading error keeps its identity, a short message and a short stack.
    const leadingReduced: ErrorRecord = {
      ...identityOf(leading),
      ...(leading.message !== undefined
        ? { message: clipped(leading.message, REDUCED_MESSAGE_CHARS) }
        : {}),
      ...(leading.stack !== undefined
        ? { stack: clipped(leading.stack, REDUCED_STACK_CHARS) }
        : {}),
    }
    const third = line(withError(leadingReduced, fields))
    if (fits(third)) {
      return third
    }
    // 4. Every other field goes.
    const dropped = Object.keys(fields).filter(
      (key) => key !== errorKey && key !== 'dropped_fields',
    ).length
    const fourth = line(
      withError(leadingReduced, { dropped_fields: Number(fields.dropped_fields ?? 0) + dropped }),
    )
    if (fits(fourth)) {
      return fourth
    }
  }
  // 5. A fixed small record that always fits.
  const omitted = {
    bytes: utf8Bytes(whole),
    errors: leading ? countErrors(leading) : 0,
  }
  const identity = leading
    ? { type: leading.type, ...(leading.code ? { code: leading.code } : {}) }
    : undefined
  // Without the bindings, which a child logger can make too large on their own.
  const { time, level, role, event } = envelope
  return `${JSON.stringify({
    time,
    level,
    role,
    event,
    ...(identity && errorKey ? { [errorKey]: identity } : {}),
    record_omitted: omitted,
  })}\n`
}

function formatRecord(
  formatter: Formatter,
  bindings: LogRecord,
  event: EventCode,
  fields: Record<string, unknown>,
  level: Level,
): string {
  const { built, dropped } = buildFields(event, fields)
  const redacted = mapStrings(built, (text) => formatter.redactor.redact(text)) as LogRecord
  const capped = mapStrings(redacted, capString) as LogRecord
  if (dropped > 0) {
    capped.dropped_fields = dropped
  }
  const boundBindings = mapStrings(bindings, (text) =>
    capString(formatter.redactor.redact(text), ''),
  ) as LogRecord
  const envelope: LogRecord = {
    time: formatter.clock.wallNow().toISOString(),
    level,
    role: formatter.role,
    event,
    ...boundBindings,
  }
  return fittedLine(envelope, capped)
}

function onlyBindings(bindings: Partial<Record<Binding, string>>) {
  const kept: LogRecord = {}
  for (const name of BINDINGS) {
    const value = bindings[name]
    if (typeof value === 'string') {
      kept[name] = value
    }
  }
  return kept
}

function logger(formatter: Formatter, bindings: LogRecord, emit: (line: string) => void): EventLog {
  const self: EventLog = {
    write(event, fields = {}, options = {}) {
      const spec = eventSpec(event)
      const level = options.level ?? spec.level
      if (!spec.always && rank(level) < rank(formatter.level)) {
        return
      }
      emit(formatRecord(formatter, bindings, event, fields as Record<string, unknown>, level))
    },
    child(childBindings) {
      return logger(formatter, { ...bindings, ...onlyBindings(childBindings) }, emit)
    },
    redirect(sink) {
      return logger(formatter, bindings, sink)
    },
    enabled(level) {
      return rank(level) >= rank(formatter.level)
    },
  }
  return self
}

const sleeper = new Int32Array(new SharedArrayBuffer(4))

/**
 * Writes every byte of `line`, retrying `EAGAIN` without a deadline. While the sink stays writable a
 * started line is finished, though a reader may receive it across several chunks; another write
 * error can leave a prefix, after which the sink is disabled. A reader that stops reading blocks
 * this process, as a blocked terminal does.
 */
export function writeWhole(fd: number, line: string) {
  const bytes = Buffer.from(line, 'utf8')
  let written = 0
  while (written < bytes.length) {
    try {
      written += writeSync(fd, bytes, written, bytes.length - written)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') {
        throw error
      }
      Atomics.wait(sleeper, 0, 0, FULL_PIPE_WAIT_MS)
    }
  }
}

export interface ProcessLogOptions {
  role: string
  level: Level
  /** Defaults to stderr. */
  fd?: number
  redactor?: LogRedactor
  clock: Pick<Clock, 'wallNow'>
}

/**
 * A process's root logger. Records are written synchronously, one JSON line each, so nothing is
 * lost when the process exits. A failed write (a closed stderr) stops writing and never reaches
 * the caller.
 */
export function processLog(options: ProcessLogOptions): EventLog {
  const fd = options.fd ?? 2
  let broken = false
  const formatter: Formatter = {
    role: options.role,
    level: options.level,
    redactor: options.redactor ?? processRedactor(),
    clock: options.clock,
  }
  return logger(formatter, {}, (line) => {
    if (broken) {
      return
    }
    try {
      writeWhole(fd, line)
    } catch {
      broken = true
    }
  })
}

/**
 * The root logger for a process configured by its environment: it registers the environment's
 * credentials first, then reads `INTAKE_LOG_LEVEL`. Throws `InvalidLogLevel` for an unknown level,
 * after which the caller writes its refusal with `processLog({ role, level: 'error', clock })`.
 */
export function processLogFromEnvironment(
  role: string,
  env: NodeJS.ProcessEnv,
  clock: Pick<Clock, 'wallNow'>,
): EventLog {
  registerEnvironmentSecrets(env)
  return processLog({ role, level: parseLogLevel(env.INTAKE_LOG_LEVEL), clock })
}

/** A logger that writes nothing, for servers built where no record matters. */
export function discardLog(clock: Pick<Clock, 'wallNow'>): EventLog {
  const formatter: Formatter = {
    role: 'discard',
    level: 'error',
    redactor: processRedactor(),
    clock,
  }
  return logger(formatter, {}, () => undefined)
}

export interface RecordingLog extends EventLog {
  /** Each record written, parsed back from its line. */
  readonly records: LogRecord[]
  /** Each line as it would be written. */
  readonly lines: string[]
}

/** A logger for tests: it formats records exactly as `processLog` does and keeps them. */
export function recordingLog(options: {
  clock: Pick<Clock, 'wallNow'>
  role?: string
  level?: Level
  redactor?: LogRedactor
}): RecordingLog {
  const lines: string[] = []
  const records: LogRecord[] = []
  const formatter: Formatter = {
    role: options.role ?? 'test',
    level: options.level ?? 'debug',
    redactor: options.redactor ?? processRedactor(),
    clock: options.clock,
  }
  const root = logger(formatter, {}, (line) => {
    lines.push(line)
    records.push(JSON.parse(line) as LogRecord)
  })
  return Object.assign(root, { records, lines })
}
