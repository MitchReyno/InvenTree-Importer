import { AsyncLocalStorage } from 'node:async_hooks'
import { writeSync } from 'node:fs'
import pino, { type LogFn, type Logger } from 'pino'
import { IntakeError } from '#/errors/intake-error.ts'
import type { LogRedactor } from '#/redaction/log-redaction.ts'
import { processRedactor, registerEnvironmentSecrets } from '#/redaction/secrets.ts'
import { clock } from '#/time/clock.ts'
import {
  BINDINGS,
  LEVELS,
  eventSpec,
  type Binding,
  type EventCode,
  type FieldsOf,
  type Level,
} from './catalogue.ts'
import { errorRecord } from './error-record.ts'
import { finishedLine, type Envelope, type LogRecord } from './record-line.ts'

export {
  MAX_IDENTITY_CHARS,
  MAX_RECORD_BYTES,
  MAX_STACK_CHARS,
  MAX_STRING_CHARS,
  type LogRecord,
} from './record-line.ts'

/** The message of a record whose call gave neither an event nor a message. */
const UNLABELLED_MESSAGE = 'unlabelled record'
/** What a field holds when reading it threw. */
const UNREADABLE = '[unreadable]'
/** Names only the process gives a record; a caller's field of one of them is dropped. */
const ENVELOPE_NAMES: ReadonlySet<string> = new Set(['time', 'level', 'role'])
/** How long one wait for a full pipe lasts before the write is tried again. */
const FULL_PIPE_WAIT_MS = 5
/** Pino's level numbers as ours: its `trace` is our `debug` and its `fatal` our `error`. */
const PINO_LEVELS: Readonly<Record<string, Level>> = {
  trace: 'debug',
  debug: 'debug',
  info: 'info',
  warn: 'warn',
  error: 'error',
  fatal: 'error',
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

/** Where a logger's serialized lines go, each with the envelope the process gives it. */
export interface LogStream {
  write(raw: string, envelope: Envelope): void
}

/** A stream that finishes each line (envelope, redaction, clipping, size cap) and hands it on. */
export function recordStream(redactor: LogRedactor, deliver: (line: string) => void): LogStream {
  return {
    write(raw, envelope) {
      deliver(finishedLine(raw, envelope, redactor))
    },
  }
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

/**
 * The stream a process writes its records to: each finished line goes to `fd` synchronously, so
 * nothing is lost when the process exits. A failed write (a closed stderr) stops writing and never
 * reaches the caller.
 */
export function outputStream(fd: number, redactor: LogRedactor): LogStream {
  let broken = false
  return recordStream(redactor, (line) => {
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

/** Identifiers of the request or command in progress, added to every record written inside it. */
export type LogContext = Partial<Record<Binding, string>>

const context = new AsyncLocalStorage<LogContext>()

/**
 * Runs `run` with `fields` on every record it and the work it awaits write, whichever module
 * writes them. An inner context adds to the outer one.
 */
export function withLogContext<T>(fields: LogContext, run: () => T): T {
  return context.run({ ...context.getStore(), ...fields }, run)
}

/**
 * Runs `run` in no context, for work that outlives whichever request started it. A pooled
 * connection is opened this way, so a later error on it is not recorded under that request.
 */
export function withoutLogContext<T>(run: () => T): T {
  return context.exit(run)
}

export interface LogSettings {
  role: string
  level: Level
}

const boundNames = new WeakMap<object, ReadonlySet<string>>()

/** The field names a logger has bound, which no call or context may write a second time. */
function boundTo(logger: Logger): ReadonlySet<string> {
  const known = boundNames.get(logger)
  if (known) {
    return known
  }
  const names = new Set(Object.keys(logger.bindings()))
  boundNames.set(logger, names)
  return names
}

/** One property of a value that may be absent or may throw when read. */
function readOr(source: unknown, name: string): unknown {
  try {
    return source === null || source === undefined ? undefined : Reflect.get(Object(source), name)
  } catch {
    return UNREADABLE
  }
}

function safeString(value: unknown) {
  try {
    return String(value)
  } catch {
    return UNREADABLE
  }
}

/** A call's own fields, each read once and guarded, without the names it may not give. */
function readableFields(source: object, bound: ReadonlySet<string>): Record<string, unknown> {
  const entries: [string, unknown][] = []
  for (const key of Object.keys(source)) {
    if (ENVELOPE_NAMES.has(key) || bound.has(key)) {
      continue
    }
    try {
      entries.push([key, (source as Record<string, unknown>)[key]])
    } catch {
      entries.push([key, UNREADABLE])
    }
  }
  return Object.fromEntries(entries)
}

/** The fields a call's first argument gives: an object's own, a bare error as `error`, or none. */
function givenFields(first: unknown, bound: ReadonlySet<string>): Record<string, unknown> {
  if (first instanceof Error) {
    return { error: first }
  }
  if (first !== null && typeof first === 'object') {
    return readableFields(first, bound)
  }
  return {}
}

/**
 * Pino takes top-level fields shaped like a Node request or response for the object itself and
 * writes them under `req` or `res` alone. Neither marker field can be written as JSON, so both go.
 */
function withoutHttpShape(fields: Record<string, unknown>) {
  if (fields.method && fields.headers && fields.socket) {
    delete fields.socket
  }
  if (typeof fields.setHeader === 'function') {
    delete fields.setHeader
  }
}

/**
 * A log call's arguments as Pino is given them: plain fields, a message and any format arguments.
 * An `error` or `err` value becomes an error record under `error`, before Pino can read the
 * error's message. A call with neither a string `event` nor a message gets the fixed one.
 */
function normalisedCall(args: readonly unknown[], bound: ReadonlySet<string>): Parameters<LogFn> {
  const [first, ...rest] = args
  const messageFirst = first !== null && first !== undefined && typeof first !== 'object'
  const { err, message: messageField, ...fields } = givenFields(first, bound)
  // TODO(#725): an explicit `error: undefined` (a caught `throw undefined`) is dropped here.
  const thrown = fields.error !== undefined ? fields.error : err
  if (thrown === undefined) {
    delete fields.error
  } else {
    const caughtBy = typeof fields.event === 'string' ? fields.event : 'log'
    fields.error = errorRecord(thrown, caughtBy)
  }

  withoutHttpShape(fields)
  const given = messageFirst ? first : rest[0]
  const formatArguments = messageFirst ? rest : rest.slice(1)
  if (given !== undefined && given !== null) {
    return [fields, typeof given === 'string' ? given : safeString(given), ...formatArguments]
  }
  if (typeof messageField === 'string') {
    return [fields, messageField]
  }
  if (typeof fields.event === 'string') {
    return [messageField === undefined ? fields : { ...fields, message: messageField }]
  }
  return [fields, UNLABELLED_MESSAGE]
}

/** What is still written when a call's fields cannot be: its event and message, if readable. */
function lastResortCall(args: readonly unknown[]): Parameters<LogFn> {
  const [first, second] = args
  let event: unknown
  try {
    event = first !== null && typeof first === 'object' ? Reflect.get(first, 'event') : undefined
  } catch {
    event = undefined
  }
  const message = [first, second].find((argument) => typeof argument === 'string')
  return [
    { ...(typeof event === 'string' ? { event } : {}), fields: UNREADABLE },
    typeof message === 'string' ? message : UNLABELLED_MESSAGE,
  ]
}

/** One Pino instance with the state its hooks read. */
class Channel {
  role: string
  minimum: Level
  /** The clock's reading for the record being written, taken before Pino runs. */
  private time = ''
  readonly redactor: LogRedactor
  /** Where lines go; a channel with none writes nothing and reads no clock. */
  stream: LogStream | undefined
  readonly logger: Logger

  constructor(settings: LogSettings, redactor: LogRedactor, stream: LogStream | undefined) {
    this.role = settings.role
    this.minimum = settings.level
    this.redactor = redactor
    this.stream = stream
    this.logger = this.build()
  }

  /** A Pino instance whose every record, from any call shape or child logger, meets our rules. */
  // TODO(#949): a child made with its own options, or `setBindings`, can get past these rules.
  private build(): Logger {
    // Pino calls its hook with the logger as `this`, so the channel's part is in these closures.
    const begins = (level: Level) => {
      if (!this.stream || rank(level) < rank(this.minimum)) {
        return false
      }
      // Read before Pino runs, so a process with no clock fails here as any clock read does.
      this.time = clock.wallNow().toISOString()
      return true
    }

    const deliver = (raw: string) => {
      this.stream?.write(raw, { time: this.time, role: this.role })
    }

    return pino(
      {
        // Pino passes every call on; the hook applies the minimum, so one setting reaches every
        // child logger, however early it was made.
        level: 'trace',
        base: undefined,
        timestamp: false,
        messageKey: 'message',
        formatters: {
          level: (label) => ({ level: PINO_LEVELS[label] ?? 'error' }),
        },
        serializers: {
          req: (request: unknown) => ({ method: readOr(request, 'method') }),
          res: (reply: unknown) => ({ status: readOr(reply, 'statusCode') }),
        },
        mixin(_fields, _level, logger) {
          const bound = boundTo(logger)
          const identifiers = Object.entries(context.getStore() ?? {})
          return Object.fromEntries(identifiers.filter(([name]) => !bound.has(name)))
        },
        // The context's identifiers replace a caller's fields of the same names.
        mixinMergeStrategy: (fields, identifiers) => Object.assign(fields, identifiers),
        hooks: {
          logMethod(args, method, levelNumber) {
            const level = PINO_LEVELS[pino.levels.labels[levelNumber] ?? 'fatal'] ?? 'error'
            if (!begins(level)) {
              return
            }
            try {
              method.apply(this, normalisedCall(args, boundTo(this)))
            } catch {
              writeLastResort(this, method, args)
            }
          },
        },
      },
      { write: deliver },
    )
  }
}

function writeLastResort(logger: Logger, method: LogFn, args: readonly unknown[]) {
  try {
    method.apply(logger, lastResortCall(args))
  } catch {
    // Recording never throws; a record that cannot be written at all is lost.
  }
}

const root = new Channel(
  { role: 'unset', level: 'info' },
  processRedactor(),
  outputStream(2, processRedactor()),
)

/**
 * The process's logger. Any module writes a record with `log.warn({ event, ...fields }, message)`:
 * the method sets the level, and `event`, `message` or both name the record. It works from
 * import, with role `unset` at `info` until the entry point calls `configureLog`.
 */
export const log: Logger = root.logger

/** Sets the process's role and minimum level, at its entry point. Returns the earlier settings. */
export function configureLog(settings: LogSettings): LogSettings {
  const earlier = { role: root.role, level: root.minimum }
  root.role = settings.role
  root.minimum = settings.level
  return earlier
}

/** The streams swapped in and not yet put back, oldest first, over the process's own. */
const swapped: { stream: LogStream | undefined }[] = []
const processStream = root.stream

/**
 * Sends the logger's lines to `stream`, or nowhere, until the returned function is called; the
 * logger then writes to the most recent stream still swapped in, or to the process's own. For
 * tests: production code never swaps it.
 */
export function swapLogStream(stream: LogStream | undefined): () => void {
  const mine = { stream }
  swapped.push(mine)
  root.stream = stream
  return () => {
    const at = swapped.indexOf(mine)
    if (at !== -1) {
      swapped.splice(at, 1)
    }
    const latest = swapped.at(-1)
    root.stream = latest ? latest.stream : processStream
  }
}

/** Each line `write` produces on `target`, handed to `sink` and not written. */
function redirected(target: Channel, sink: (line: string) => void, write: () => void) {
  const earlier = target.stream
  target.stream = recordStream(target.redactor, sink)
  try {
    write()
  } finally {
    target.stream = earlier
  }
}

/**
 * The line a record would be written as, without writing it, for a process that writes some
 * records off the event loop. None when the level is below the minimum.
 */
export function formatRecord(level: Level, fields: Record<string, unknown>): string | undefined {
  let line: string | undefined
  redirected(
    root,
    (formatted) => {
      line = formatted
    },
    () => root.logger[level](fields),
  )
  return line
}

// The old interface, kept until every area writes through `log`.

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

function onlyBindings(bindings: Partial<Record<Binding, string>>) {
  const kept: Partial<Record<Binding, string>> = {}
  for (const name of BINDINGS) {
    const value = bindings[name]
    if (typeof value === 'string') {
      kept[name] = value
    }
  }
  return kept
}

function eventLog(
  target: Channel,
  bindings: Partial<Record<Binding, string>>,
  sink?: (line: string) => void,
): EventLog {
  // Made from the root each time, so a rebound name is written once.
  const logger = Object.keys(bindings).length > 0 ? target.logger.child(bindings) : target.logger
  return {
    write(event, fields = {}, options = {}) {
      const level = options.level ?? eventSpec(event).level

      const write = () => logger[level]({ event, ...fields })

      if (sink) {
        redirected(target, sink, write)
      } else {
        write()
      }
    },
    child(childBindings) {
      return eventLog(target, { ...bindings, ...onlyBindings(childBindings) }, sink)
    },
    redirect(nextSink) {
      return eventLog(target, bindings, nextSink)
    },
    enabled(level) {
      return rank(level) >= rank(target.minimum)
    },
  }
}

export interface ProcessLogOptions {
  role: string
  level: Level
}

/** Configures the process's logger and returns it behind the old interface. */
export function processLog(options: ProcessLogOptions): EventLog {
  configureLog(options)
  return eventLog(root, {})
}

/**
 * The root logger for a process configured by its environment: it registers the environment's
 * credentials first, then reads `INTAKE_LOG_LEVEL`. Throws `InvalidLogLevel` for an unknown level,
 * after which the caller writes its refusal with `processLog({ role, level: 'error' })`.
 */
export function processLogFromEnvironment(role: string, env: NodeJS.ProcessEnv): EventLog {
  registerEnvironmentSecrets(env)
  return processLog({ role, level: parseLogLevel(env.INTAKE_LOG_LEVEL) })
}

let discarding: EventLog | undefined

/** A logger that writes nothing, for servers built where no record matters. */
export function discardLog(): EventLog {
  discarding ??= eventLog(
    new Channel({ role: 'discard', level: 'error' }, processRedactor(), undefined),
    {},
  )
  return discarding
}

export interface RecordingLog extends EventLog {
  /** Each record written, parsed back from its line. */
  readonly records: LogRecord[]
  /** Each line as it would be written. */
  readonly lines: string[]
}

/** A logger for tests: it formats records exactly as the process's logger does and keeps them. */
export function recordingLog(
  options: { role?: string; level?: Level; redactor?: LogRedactor } = {},
): RecordingLog {
  const lines: string[] = []
  const records: LogRecord[] = []
  const redactor = options.redactor ?? processRedactor()
  const stream = recordStream(redactor, (line) => {
    lines.push(line)
    records.push(JSON.parse(line) as LogRecord)
  })
  const settings = { role: options.role ?? 'test', level: options.level ?? 'debug' }
  return Object.assign(eventLog(new Channel(settings, redactor, stream), {}), { records, lines })
}
