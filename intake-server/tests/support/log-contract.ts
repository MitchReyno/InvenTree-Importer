import assert from 'node:assert/strict'
import type { Logger } from 'pino'
import { IntakeError } from '#/errors/intake-error.ts'
import { MAX_RECORD_BYTES, MAX_STACK_CHARS, type LogRecord } from '#/events/log.ts'
import { LogRedactor } from '#/redaction/log-redaction.ts'

/** The role the contract test's process has, which one registered credential also spells. */
export const CONTRACT_ROLE = 'web'
/** A registered credential a call passes as its `event`. */
export const EVENT_CREDENTIAL = 'sample_password'
const CREDENTIALS = [CONTRACT_ROLE, EVENT_CREDENTIAL]
/** The longest marker a clipped string ends with. */
const CLIP_MARKER_CHARS = 32

export class ContractFailure extends IntakeError {
  readonly code = 'contract_failure'
}

/** The redactor the contract test captures with: it holds both credentials. */
export function contractRedactor() {
  return new LogRedactor(CREDENTIALS.map((value) => ({ value, kind: 'database password' })))
}

/** The identifiers a record must carry, from its logger's bindings and the context it ran in. */
export type Identifiers = Readonly<Record<string, string>>

export interface CallShape {
  name: string
  level: 'info' | 'warn' | 'error'
  call(logger: Logger): void
  /** What this shape's record must hold, beyond the guarantees every record meets. */
  check(record: LogRecord, identifiers: Identifiers): void
}

function throwing(): never {
  throw new Error('getter')
}

function hostileError() {
  const hostile = new Error('hostile')
  Object.defineProperty(hostile, 'message', { get: throwing })
  return hostile
}

/** An aggregate of three errors whose middle entry throws when read. */
function aggregateWithUnreadableEntry() {
  const aggregate = new AggregateError([new Error('first'), new Error('second')], 'several failed')
  Object.defineProperty(aggregate.errors, 1, { get: throwing, enumerable: true })
  aggregate.errors.push(new Error('third'))
  return aggregate
}

function errorOf(record: LogRecord) {
  return record.error as {
    type: string
    code?: string
    message?: string
    caught_by?: string
    cause?: { type: string; message?: string; errors?: { type: string; message?: string }[] }
  }
}

function unexpected(record: LogRecord, caughtBy: string) {
  const error = errorOf(record)
  assert.equal(error.type, 'UnexpectedError')
  assert.equal(error.code, 'unexpected_error')
  assert.equal(error.caught_by, caughtBy)
  assert.equal('err' in record, false)
  return error.cause!
}

/** Every way the server and Fastify call a logger, and the hostile forms reviews found. */
export const CALL_SHAPES: readonly CallShape[] = [
  {
    name: 'a message only',
    level: 'info',
    call: (logger) => logger.info('media drain started'),
    check(record) {
      assert.equal(record.message, 'media drain started')
      assert.equal('event' in record, false)
    },
  },
  {
    name: 'fields and a message',
    level: 'info',
    call: (logger) => logger.info({ count: 3, note: 'kept' }, 'pass finished'),
    check(record) {
      assert.equal(record.message, 'pass finished')
      assert.equal(record.count, 3)
      assert.equal(record.note, 'kept')
    },
  },
  {
    name: 'fields with an event only',
    level: 'warn',
    call: (logger) => logger.warn({ event: 'lot_claim_retrying', attempt: 2 }),
    check(record) {
      assert.equal(record.event, 'lot_claim_retrying')
      assert.equal(record.attempt, 2)
      assert.equal('message' in record, false)
    },
  },
  {
    name: 'fields with neither an event nor a message',
    level: 'info',
    call: (logger) => logger.info({ count: 1 }),
    check(record) {
      assert.equal(record.message, 'unlabelled record')
      assert.equal(record.count, 1)
    },
  },
  {
    name: 'a bare error',
    level: 'error',
    call: (logger) => logger.error(new Error('boom')),
    check(record) {
      assert.equal(record.message, 'unlabelled record')
      const cause = unexpected(record, 'log')
      assert.equal(cause.type, 'Error')
      assert.equal(cause.message, 'boom')
    },
  },
  {
    name: 'one of our own errors under err',
    level: 'error',
    call: (logger) => logger.error({ event: 'thing_failed', err: new ContractFailure('own') }),
    check(record) {
      const error = errorOf(record)
      assert.equal(error.type, 'ContractFailure')
      assert.equal(error.code, 'contract_failure')
      assert.equal(error.message, 'own')
      assert.equal('err' in record, false)
    },
  },
  {
    name: 'a foreign error under error',
    level: 'error',
    call: (logger) =>
      logger.error({ event: 'thing_failed', error: new Error('foreign') }, 'failed'),
    check(record) {
      assert.equal(record.message, 'failed')
      const cause = unexpected(record, 'thing_failed')
      assert.equal(cause.message, 'foreign')
    },
  },
  {
    name: 'an error whose message getter throws',
    level: 'error',
    call: (logger) => logger.error(hostileError()),
    check(record) {
      const cause = unexpected(record, 'log')
      assert.equal(cause.type, 'Error')
      assert.equal('message' in cause, false)
    },
  },
  {
    name: 'an aggregate error holding an entry that throws when read',
    level: 'error',
    call: (logger) =>
      logger.error({ event: 'thing_failed', error: aggregateWithUnreadableEntry() }),
    check(record) {
      const cause = unexpected(record, 'thing_failed')
      assert.equal(cause.type, 'AggregateError')
      assert.equal(cause.message, 'several failed')
      assert.deepEqual(
        cause.errors!.map((entry) => [entry.type, entry.message]),
        [
          ['Error', 'first'],
          ['unreadable_error', undefined],
          ['Error', 'third'],
        ],
      )
    },
  },
  {
    name: 'fields named like the envelope and a bound identifier',
    level: 'info',
    call: (logger) =>
      logger.info(
        { time: 'other', level: 'other', role: 'other', request_id: 'caller-request' },
        'spoofed',
      ),
    check(record, identifiers) {
      // With no request in progress the field names the record's subject, so it is kept.
      assert.equal(record.request_id, identifiers.request_id ?? 'caller-request')
    },
  },
  {
    name: 'a registered credential that spells the role',
    level: 'info',
    call: (logger) => logger.info({ note: `the ${CONTRACT_ROLE} role` }, `from ${CONTRACT_ROLE} `),
    check(record) {
      assert.match(String(record.message), /^from \[redacted[^\]]*\] $/)
    },
  },
  {
    name: 'a registered credential passed as the event',
    level: 'info',
    call: (logger) => logger.info({ event: EVENT_CREDENTIAL }),
    check(record) {
      assert.match(String(record.event), /^\[redacted[^\]]*\]$/)
    },
  },
  {
    name: 'a field whose getter throws',
    level: 'info',
    call(logger) {
      const fields = { event: 'thing_seen', kept: 'yes' }
      Object.defineProperty(fields, 'detail', { get: throwing, enumerable: true })
      logger.info(fields)
    },
    check(record) {
      assert.equal(record.event, 'thing_seen')
      assert.equal(record.kept, 'yes')
      assert.equal(record.detail, '[unreadable]')
    },
  },
  {
    name: 'a nested field whose getter throws',
    level: 'info',
    call(logger) {
      const nested = { kept: 'yes' }
      Object.defineProperty(nested, 'detail', { get: throwing, enumerable: true })
      logger.info({ event: 'thing_seen', sibling: 1, nested })
    },
    check(record) {
      assert.equal(record.event, 'thing_seen')
      assert.equal(record.sibling, 1)
      // Pino replaces the whole value that could not be serialized and keeps its siblings.
      assert.equal(typeof record.nested, 'string')
    },
  },
  {
    name: 'a record over the size cap',
    level: 'error',
    call(logger) {
      const filler = Object.fromEntries(
        Array.from({ length: 40 }, (_, index) => [`filler_${index}`, 'x'.repeat(4096)]),
      )
      logger.error(
        { event: 'request_failed', route: '/r/:id', error: new ContractFailure('big'), ...filler },
        'too large',
      )
    },
    check(record) {
      assert.equal(record.event, 'request_failed')
      assert.equal(record.message, 'too large')
      assert.equal(record.route, '/r/:id')
      assert.deepEqual(record.error, { type: 'ContractFailure', code: 'contract_failure' })
      assert.equal(typeof record.truncated_bytes, 'number')
      assert.equal('filler_0' in record, false)
    },
  },
]

function occurrences(line: string, key: string) {
  return line.split(`"${key}":`).length - 1
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).flatMap(strings)
  }
  return []
}

export interface Written {
  /** Every line the call wrote. */
  lines: readonly string[]
  level: string
  /** The clock's reading when the call was made. */
  time: string
  identifiers: Identifiers
}

/**
 * G1 to G6 on the line as written. Keys are counted in the raw text, because parsing a line hides
 * a key written twice. Returns the parsed record for the shape's own checks.
 */
export function assertGuarantees(written: Written): LogRecord {
  assert.equal(written.lines.length, 1, 'one line per call')
  const line = written.lines[0]!

  // G6: one line of valid JSON, within the byte cap.
  assert.ok(Buffer.byteLength(line, 'utf8') <= MAX_RECORD_BYTES)
  assert.equal(line.indexOf('\n'), line.length - 1)
  const record = JSON.parse(line) as LogRecord

  // G1: the envelope once each, from the process.
  for (const key of ['time', 'level', 'role']) {
    assert.equal(occurrences(line, key), 1, `${key} written once`)
  }
  assert.equal(record.time, written.time)
  assert.equal(record.level, written.level)
  assert.equal(record.role, CONTRACT_ROLE)

  // G2: an event, a message or both.
  assert.ok(typeof record.event === 'string' || typeof record.message === 'string')

  // G3: each bound identifier once, with the bound value.
  for (const [key, value] of Object.entries(written.identifiers)) {
    assert.equal(occurrences(line, key), 1, `${key} written once`)
    assert.equal(record[key], value)
  }

  // G5: every string redacted and clipped. The role is the process's own and is exempt.
  const { time: _time, level: _level, role: _role, ...given } = record
  for (const text of strings(given)) {
    assert.ok(text.length <= MAX_STACK_CHARS + CLIP_MARKER_CHARS, 'clipped')
    for (const credential of CREDENTIALS) {
      assert.equal(text.includes(credential), false, `no credential in ${JSON.stringify(text)}`)
    }
  }
  return record
}
