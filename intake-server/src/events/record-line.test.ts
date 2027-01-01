import { assert, describe, test } from 'vitest'
import { LogRedactor } from '#/redaction/log-redaction.ts'
import {
  finishedLine,
  MAX_IDENTITY_CHARS,
  MAX_RECORD_BYTES,
  MAX_STRING_CHARS,
  type LogRecord,
} from './record-line.ts'

const envelope = { time: '2026-01-01T00:00:00.000Z', role: 'web' }
/** A character JSON writes as six bytes. */
const WIDE = '\u0001'

function finished(raw: unknown, redactor = new LogRedactor()) {
  const line = finishedLine(typeof raw === 'string' ? raw : JSON.stringify(raw), envelope, redactor)
  assert.isTrue(line.endsWith('\n'))
  assert.strictEqual(line.indexOf('\n'), line.length - 1)
  return { line, record: JSON.parse(line) as LogRecord }
}

describe('record-line', () => {
  test('the envelope and event lead, and the caller can give neither time nor role', () => {
    const { line } = finished({
      lot_id: 'L-1',
      level: 'warn',
      time: 'theirs',
      role: 'theirs',
      event: 'scan_failed',
      count: 2,
    })

    assert.strictEqual(
      line,
      '{"time":"2026-01-01T00:00:00.000Z","level":"warn","role":"web","event":"scan_failed","lot_id":"L-1","count":2}\n',
    )
  })

  test('a line that is not a JSON object still becomes a record', () => {
    for (const raw of ['', '{"level":', '[1]', 'null', '"text"', '7']) {
      assert.deepEqual(finished(raw).record, {
        ...envelope,
        level: 'error',
        message: 'unreadable log line',
      })
    }
  })

  test('strings are redacted at any depth while numbers, booleans and null are kept', () => {
    const redactor = new LogRedactor([{ value: 'hunter2-secret', kind: 'secret' }])
    const { record } = finished(
      {
        level: 'info',
        event: 'e',
        message: 'with hunter2-secret',
        nested: [{ deep: 'hunter2-secret' }, 1, true, null],
      },
      redactor,
    )

    assert.strictEqual(record.message, 'with [redacted: secret]')
    assert.deepEqual(record.nested, [{ deep: '[redacted: secret]' }, 1, true, null])
  })

  test('a secret crossing the clip is redacted before the string is cut', () => {
    const secret = 'S'.repeat(40)
    const redactor = new LogRedactor([{ value: secret, kind: 'secret' }])
    const { line } = finished(
      { level: 'info', message: `${'m'.repeat(MAX_STRING_CHARS - 10)}${secret}` },
      redactor,
    )

    assert.notInclude(line, 'SSSS')
  })

  test('identities are clipped shorter than other strings, exactly at their limits', () => {
    const { record } = finished({
      level: 'info',
      name: 'n'.repeat(MAX_IDENTITY_CHARS),
      code: 'c'.repeat(MAX_IDENTITY_CHARS + 1),
      note: 'x'.repeat(MAX_STRING_CHARS),
    })

    assert.strictEqual(record.name, 'n'.repeat(MAX_IDENTITY_CHARS))
    assert.strictEqual(record.code, `${'c'.repeat(MAX_IDENTITY_CHARS)}…[1 more]`)
    assert.strictEqual(record.note, 'x'.repeat(MAX_STRING_CHARS))
  })

  test('an oversized record drops cause stacks first and keeps the leading stack', () => {
    const { line, record } = finished({
      level: 'error',
      event: 'request_failed',
      error: {
        type: 'Failed',
        message: 'leading',
        stack: 'at leading',
        cause: { type: 'Cause', message: 'inner', stack: WIDE.repeat(12_000) },
      },
    })

    assert.isAtMost(Buffer.byteLength(line), MAX_RECORD_BYTES)
    assert.deepEqual(record.error, {
      type: 'Failed',
      message: 'leading',
      stack: 'at leading',
      cause: { type: 'Cause', message: 'inner' },
    })
    assert.notProperty(record, 'truncated_bytes')
  })

  test('a leading error too large on its own is clipped last, keeping its identity', () => {
    const { line, record } = finished({
      level: 'error',
      event: 'request_failed',
      error: {
        type: 'Failed',
        code: 'failed',
        message: WIDE.repeat(4096),
        stack: WIDE.repeat(16_000),
      },
    })
    const error = record.error as Record<string, string>

    assert.isAtMost(Buffer.byteLength(line), MAX_RECORD_BYTES)
    assert.strictEqual(error.type, 'Failed')
    assert.strictEqual(error.code, 'failed')
    assert.strictEqual(error.message, `${WIDE.repeat(1024)}…[3072 more]`)
    assert.strictEqual(error.stack, `${WIDE.repeat(4096)}…[11904 more]`)
  })

  test('a record oversized outside its error is cut down, saying how much was lost', () => {
    const fields = Object.fromEntries(
      Array.from({ length: 5 }, (_, index) => [`field_${index}`, WIDE.repeat(4096)]),
    )
    const raw = { level: 'warn', event: 'scan_failed', batch_id: 'b1', route: null, ...fields }
    const { line, record } = finished(raw)
    const { truncated_bytes: truncated, ...kept } = record

    assert.deepEqual(kept, {
      ...envelope,
      level: 'warn',
      event: 'scan_failed',
      batch_id: 'b1',
      route: null,
    })
    assert.isAbove(truncated as number, 5 * 4096 * 6)
    assert.isBelow(Buffer.byteLength(line), 1024)
  })
})
