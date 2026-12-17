import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { MANUAL_WALL_START, manualClock, useClock } from '#test/support/clocks.ts'
import type { ErrorRecord } from '#/events/error-record.ts'
import { captureLogs, startLogCapture } from '#test/support/logs.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { LogRedactor } from '#/redaction/log-redaction.ts'
import { BINDINGS } from './log.ts'
import {
  configureLog,
  formatRecord,
  InvalidLogLevel,
  log,
  MAX_IDENTITY_CHARS,
  MAX_RECORD_BYTES,
  parseLogLevel,
  swapLogStream,
  withLogContext,
  type LogRecord,
} from './log.ts'

describe('log', () => {
  class TestFailure extends IntakeError {
    readonly code = 'test_failure'
  }

  const TOKEN = 'inv-0123456789abcdef-20301231'

  function single(captured: { records: LogRecord[] }) {
    assert.strictEqual(captured.records.length, 1)
    return captured.records[0]!
  }

  test('importing the module and logging with no stream needs no clock', () => {
    // The test scripts' preload leaves the logger with no stream, and this test installs no clock.
    assert.doesNotThrow(() => log.error({ event: 'thing_failed', error: new Error('x') }))
  })

  test('captures stopped out of order hand back to the one still running, then to the process', (t) => {
    useClock(t, manualClock().clock)
    const before = configureLog({ role: 'before', level: 'warn' })
    testCleanup(t).after(() => configureLog(before))
    const first = startLogCapture({ role: 'first' })
    const second = startLogCapture({ role: 'second', level: 'error' })

    first.stop()
    log.error({ event: 'while_second_runs' })
    second.stop()
    first.stop()

    assert.deepEqual(first.records, [])
    assert.deepEqual(
      second.records.map((record) => [record.role, record.event]),
      [['second', 'while_second_runs']],
    )
    assert.deepEqual(configureLog(before), { role: 'before', level: 'warn' })
  })

  test('a captured record is stamped from the installed clock and reaches no other stream', (t) => {
    useClock(t, manualClock().clock)
    const outer: string[] = []
    const restore = swapLogStream({ write: (raw) => outer.push(raw) })
    testCleanup(t).after(restore)
    const captured = captureLogs(t)
    log.info('captured')
    assert.strictEqual(single(captured).time, new Date(MANUAL_WALL_START).toISOString())
    assert.deepEqual(outer, [])
  })

  test('a record with a stream and no clock installed fails as any clock read does', (t) => {
    const captured = captureLogs(t)
    assert.throws(() => log.info('no clock'), /clock_not_installed/)
    assert.deepEqual(captured.lines, [])
  })

  test('a record that fits once its causes are shortened keeps every cause identity', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    // Each message is 4096 characters JSON writes as six bytes, so removing stacks is not enough.
    const causes = Array.from({ length: 3 }, (_, index) => `${index}`.padEnd(4096, '\u0001'))
    const error = causes.reduceRight<Error | undefined>(
      (cause, message) => new TestFailure(message, { cause }),
      undefined,
    )
    log.error({
      event: 'thing_failed',
      error: new TestFailure('leading', { cause: error }),
      kept: 1,
    })
    const line = captured.lines[0]!
    assert.ok(Buffer.byteLength(line, 'utf8') <= MAX_RECORD_BYTES)
    const record = single(captured)
    assert.strictEqual(record.kept, 1)
    assert.strictEqual('truncated_bytes' in record, false)
    const leading = record.error as { message: string; cause: { type: string; cause: unknown } }
    assert.strictEqual(leading.message, 'leading')
    const identity = { type: 'TestFailure', name: 'Error', code: 'test_failure' }
    assert.deepEqual(leading.cause, { ...identity, cause: { ...identity, cause: identity } })
  })

  test('the cut-down record fits with five maximum-length identifiers, a route and an error', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    // Characters JSON writes as six bytes each, at the longest a string may be.
    const longest = '\u0001'.repeat(4096)
    const identifiers = Object.fromEntries(BINDINGS.map((name) => [name, longest]))
    const filler = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`filler_${index}`, longest]),
    )
    const error = new TestFailure('m')
    Object.defineProperty(error, 'code', { value: longest })
    withLogContext(identifiers, () => {
      log.error({ event: longest, route: longest, error, ...filler }, longest)
    })
    const line = captured.lines[0]!
    assert.ok(Buffer.byteLength(line, 'utf8') <= MAX_RECORD_BYTES)
    const record = single(captured)
    const { error: cutError, truncated_bytes: truncatedBytes, ...kept } = record
    assert.deepEqual(Object.keys(kept).sort(), [
      'batch_id',
      'event',
      'job_id',
      'level',
      'lot_id',
      'message',
      'request_id',
      'role',
      'route',
      'session_id',
      'time',
    ])
    assert.deepEqual(Object.keys(cutError as object), ['type', 'code'])
    const marker = `…[${4096 - MAX_IDENTITY_CHARS} more]`
    for (const key of ['event', 'message', 'route', ...BINDINGS]) {
      assert.strictEqual(kept[key], `${'\u0001'.repeat(MAX_IDENTITY_CHARS)}${marker}`, key)
    }
    assert.ok((truncatedBytes as number) > MAX_RECORD_BYTES)
  })

  test('a record with only a message is cut down to its clipped message', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    const filler = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`filler_${index}`, 'x'.repeat(4096)]),
    )
    log.info(filler, 'm'.repeat(1000))
    const record = single(captured)
    assert.deepEqual(Object.keys(record).sort(), [
      'level',
      'message',
      'role',
      'time',
      'truncated_bytes',
    ])
    assert.strictEqual(
      record.message,
      `${'m'.repeat(MAX_IDENTITY_CHARS)}…[${1000 - MAX_IDENTITY_CHARS} more]`,
    )
  })

  test('a token is redacted in a message, a field, a bound value and an error text', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t, { redactor: new LogRedactor() })
    log.child({ session_id: TOKEN }).warn(
      {
        event: 'thing_failed',
        url: `https://host/?t=${TOKEN}`,
        error: new Error(`refused ${TOKEN}`),
      },
      `sent ${TOKEN}`,
    )
    assert.strictEqual(captured.lines[0]!.includes(TOKEN), false)
    const record = single(captured)
    assert.match(String(record.message), /^sent \[redacted/)
    assert.match(String(record.url), /^https:\/\/host\/\?t=\[redacted/)
    assert.match(String(record.session_id), /^\[redacted/)
  })

  test('strings are clipped at 4096 characters and stacks at 16384, with how much was cut', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    const error = new TestFailure('m')
    error.stack = 's'.repeat(20000)
    log.info({ event: 'thing_seen', detail: 'd'.repeat(10000), error })
    const record = single(captured)
    assert.strictEqual(record.detail, `${'d'.repeat(4096)}…[5904 more]`)
    assert.strictEqual(
      (record.error as { stack: string }).stack,
      `${'s'.repeat(16384)}…[3616 more]`,
    )
  })

  test('INTAKE_LOG_LEVEL names one of the four levels, never a Pino-only one', () => {
    assert.strictEqual(parseLogLevel(undefined), 'info')
    assert.strictEqual(parseLogLevel('debug'), 'debug')
    for (const refused of ['trace', 'fatal', 'silent', 'verbose', '']) {
      assert.throws(() => parseLogLevel(refused), InvalidLogLevel)
    }
  })

  test('trace and fatal calls are written as debug and error, and trace only at a debug minimum', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t, { level: 'debug' })
    log.trace('finest')
    log.fatal('worst')
    assert.deepEqual(
      captured.records.map((record) => [record.level, record.message]),
      [
        ['debug', 'finest'],
        ['error', 'worst'],
      ],
    )
    configureLog({ role: 'test', level: 'info' })
    log.trace('hidden')
    log.debug('hidden')
    assert.strictEqual(captured.records.length, 2)
  })

  test('formatRecord yields the line without writing it, and nothing below the minimum', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t, { role: 'session-worker', level: 'warn' })
    assert.strictEqual(formatRecord('info', { event: 'raw_output_stored' }), undefined)
    const line = formatRecord('warn', { event: 'raw_output_dropped', count: 2 })
    assert.deepEqual(JSON.parse(line!), {
      time: new Date(MANUAL_WALL_START).toISOString(),
      level: 'warn',
      role: 'session-worker',
      event: 'raw_output_dropped',
      count: 2,
    })
    assert.strictEqual(line!.endsWith('\n'), true)
    configureLog({ role: 'session-worker', level: 'info' })
    assert.notStrictEqual(formatRecord('info', { event: 'raw_output_stored' }), undefined)
    assert.deepEqual(captured.lines, [])
  })

  test('two interleaved chains keep their own identifiers, and work outside carries none', async (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    let releaseFirst = () => {}
    const firstWaits = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const first = withLogContext({ request_id: 'one' }, async () => {
      await firstWaits
      log.info({ event: 'after_read' })
    })
    const second = withLogContext({ request_id: 'two' }, async () => {
      await Promise.resolve()
      log.info({ event: 'after_read' })
      releaseFirst()
    })
    await Promise.all([first, second])
    log.info({ event: 'outside', batch_id: 'named-by-caller' })
    assert.deepEqual(
      captured.records.map((record) => [record.event, record.request_id, record.batch_id]),
      [
        ['after_read', 'two', undefined],
        ['after_read', 'one', undefined],
        ['outside', undefined, 'named-by-caller'],
      ],
    )
  })

  test('an inner context adds to the outer one', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    withLogContext({ batch_id: 'b' }, () => withLogContext({ lot_id: 'l' }, () => log.info('in')))
    const record = single(captured)
    assert.strictEqual(record.batch_id, 'b')
    assert.strictEqual(record.lot_id, 'l')
  })

  test('a field with no value is left out, and a value that refers to itself is still written', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    const circular: Record<string, unknown> = { name: 'loop' }
    circular.self = circular
    log.info({ event: 'thing_seen', absent: undefined, circular })
    const record = single(captured)
    assert.strictEqual('absent' in record, false)
    assert.deepEqual(record.circular, { name: 'loop', self: '[Circular]' })
  })
  test('fields shaped like a request or a reply keep the record’s event and other fields', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    log.info({ event: 'request_seen', method: 'GET', headers: { host: 'h' }, socket: {} })
    log.info({ event: 'reply_seen', status: 200, setHeader: () => undefined })
    assert.deepEqual(
      captured.records.map(({ event, method, headers, status }) => [
        event,
        method,
        headers,
        status,
      ]),
      [
        ['request_seen', 'GET', { host: 'h' }, undefined],
        ['reply_seen', undefined, undefined, 200],
      ],
    )
  })

  test('a null req, res or error keeps the record’s identifier and message', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    log.error({ event: 'request_failed', request_id: 'r-1', req: null, res: null }, 'kept')
    log.error({ event: 'read_failed', error: null })
    const unreadable = {
      get method(): string {
        throw new Error('no method')
      },
    }
    log.error({ event: 'request_failed', request_id: 'r-2', req: unreadable }, 'kept too')
    const [first, second, third] = captured.records
    assert.deepEqual(
      [third!.request_id, third!.message, third!.req],
      ['r-2', 'kept too', { method: '[unreadable]' }],
    )
    assert.deepEqual(
      [first!.event, first!.request_id, first!.message],
      ['request_failed', 'r-1', 'kept'],
    )
    const error = second!.error as ErrorRecord
    assert.strictEqual(error.cause?.type, 'non_error')
    assert.strictEqual(error.cause?.message, 'null')
  })

  test('a cut-down record of an unmatched request keeps its null route', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    const filler = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`filler_${index}`, 'x'.repeat(4096)]),
    )
    log.info({ event: 'request_completed', route: null, ...filler })
    const record = single(captured)
    assert.strictEqual(record.route, null)
    assert.strictEqual(typeof record.truncated_bytes, 'number')
  })
  test('an oversized record whose error only resembles an error record is still cut down', (t) => {
    useClock(t, manualClock().clock)
    const captured = captureLogs(t)
    const filler = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`filler_${index}`, 'x'.repeat(4096)]),
    )
    const child = log.child({ ...filler, error: { type: 'upstream', errors: { first: 'nested' } } })
    child.info({ event: 'payload_seen' })
    const record = single(captured)
    assert.strictEqual(record.event, 'payload_seen')
    assert.strictEqual(typeof record.truncated_bytes, 'number')
  })
})
