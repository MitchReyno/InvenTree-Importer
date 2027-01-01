import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { errorRecord } from '#/events/error-record.ts'
import { log } from '#/events/log.ts'
import { LogRedactor } from '#/redaction/log-redaction.ts'
import { startLogCapture } from '#test/support/logs.ts'
import {
  LocalDecoderOwnerFailed,
  ownerFailure,
  ownerFailureMessage,
  stopReport,
  stopSummary,
  writeDevelopmentDecoderStop,
  type StopReport,
} from './stop-report.ts'

useSystemClock()

const SECRET = 'synthetic-secret-value'

describe('stop-report', () => {
  test('a report holds an error’s own fields and nothing it carries', () => {
    const error = Object.assign(new TypeError('no'), {
      code: 'ECONNREFUSED',
      errcode: 5,
      config: { password: SECRET },
    })
    error.stack = 'at a'

    assert.deepEqual(stopReport(error), {
      name: 'TypeError',
      message: 'no',
      code: 'ECONNREFUSED',
      errcode: 5,
      stack: 'at a',
    })
    assert.deepEqual(stopReport('text'), { name: 'unknown', message: 'unknown' })
  })

  test('a secret is removed before the text is cut, so no part of it is left', () => {
    const error = new Error(`${'x'.repeat(490)}${SECRET}`)
    error.stack = `${'y'.repeat(3990)}${SECRET}`
    const report = stopReport(error, new LogRedactor([{ value: SECRET, kind: 'token' }]))

    assert.isAtMost(report.message.length, 500)
    assert.isAtMost(report.stack!.length, 4000)
    assert.notInclude(report.message, SECRET.slice(0, 6))
    assert.notInclude(report.stack!, SECRET.slice(0, 6))
  })

  test('the summary names the code, then the SQLite code, then the error, on one line', () => {
    const summary = (fields: object) =>
      stopSummary({ name: 'E', message: 'a\nb\u001b[2J', ...fields })

    assert.strictEqual(
      summary({ code: 'C', errcode: 5 }),
      'Development decoder stopped: C: a\\u000ab\\u001b[2J. Inspect retained commands.',
    )
    assert.include(summary({ errcode: 5 }), 'stopped: 5: ')
    assert.include(summary({}), 'stopped: E: ')
    assert.include(summary({ name: 7 }), 'unreadable error name')
    assert.include(stopSummary(stopReport(null)), 'for an unknown reason')
  })

  test("the owner's report becomes the cause of the failure the caller sees", () => {
    const sent = structuredClone(
      ownerFailureMessage(Object.assign(new RangeError('no'), { code: 'C', errcode: 5 })),
    )
    const failure = ownerFailure(sent)!
    const cause = failure.cause as Error & { code: string; errcode: number }

    assert.instanceOf(failure, LocalDecoderOwnerFailed)
    assert.deepEqual(
      [cause.name, cause.message, cause.code, cause.errcode, cause.stack],
      ['RangeError', 'no', 'C', 5, sent.stack],
    )
  })

  test('a message that is not a failure report is not taken for one', () => {
    for (const message of [
      'ready',
      null,
      ['failed'],
      { name: 'E', message: 'no' },
      { failed: 'true', name: 'E', message: 'no' },
      { failed: true, name: 'E' },
      { failed: true, name: 7, message: 'no' },
    ]) {
      assert.isUndefined(ownerFailure(message), JSON.stringify(message))
    }
    const long = ownerFailure({ failed: true, name: 'E', message: 'm'.repeat(600), code: 7 })!
    assert.lengthOf((long.cause as Error).message, 500)
    assert.notProperty(long.cause, 'code')
  })

  const RAW_CONTROL = /[\u0000-\u001f\u007f-\u009f]/

  function fixedError(error: Error, fields: Record<string, unknown>, frames: string[]) {
    Object.assign(error, fields)
    error.stack = [`${error.name}: fixture`, ...frames.map((frame) => `    at ${frame}`)].join('\n')
    return error
  }

  function withMessage(error: Error, message: unknown) {
    Object.defineProperty(error, 'message', { value: message })
    return error
  }

  const STOP_OUTPUTS: {
    fixture: string
    error: () => unknown
    cause: Record<string, unknown>
    summary: string
  }[] = [
    {
      fixture: 'code',
      error: () =>
        fixedError(new Error('socket hang up'), { code: 'ECONNRESET' }, ['reserve (pool.ts:1:1)']),
      cause: {
        type: 'Error',
        message: 'socket hang up',
        code: 'ECONNRESET',
        stack: 'Error: fixture\n    at reserve (pool.ts:1:1)',
      },
      summary:
        'Development decoder stopped: ECONNRESET: socket hang up. Inspect retained commands.',
    },
    {
      fixture: 'errcode',
      error: () =>
        fixedError(new Error('database disk image is malformed'), { errcode: 11 }, [
          'step (owner.ts:2:2)',
        ]),
      cause: {
        type: 'Error',
        message: 'database disk image is malformed',
        errcode: 11,
        stack: 'Error: fixture\n    at step (owner.ts:2:2)',
      },
      summary:
        'Development decoder stopped: 11: database disk image is malformed. Inspect retained commands.',
    },
    {
      fixture: 'name',
      error: () => fixedError(new TypeError('decoder_state_invalid'), {}, ['parse (state.ts:3:3)']),
      cause: {
        type: 'TypeError',
        message: 'decoder_state_invalid',
        stack: 'TypeError: fixture\n    at parse (state.ts:3:3)',
      },
      summary:
        'Development decoder stopped: TypeError: decoder_state_invalid. Inspect retained commands.',
    },
    {
      fixture: 'stack',
      error: () =>
        fixedError(new Error('state read failed'), { code: 'E_FIXTURE_STATE' }, [
          'readState (fixture-state.ts:10:3)',
          'loadDecoder (fixture-decoder.ts:20:5)',
          'startDecoder (fixture-main.ts:30:7)',
        ]),
      cause: {
        type: 'Error',
        message: 'state read failed',
        code: 'E_FIXTURE_STATE',
        stack:
          'Error: fixture\n' +
          '    at readState (fixture-state.ts:10:3)\n' +
          '    at loadDecoder (fixture-decoder.ts:20:5)\n' +
          '    at startDecoder (fixture-main.ts:30:7)',
      },
      summary:
        'Development decoder stopped: E_FIXTURE_STATE: state read failed. Inspect retained commands.',
    },
    {
      fixture: 'controls',
      error: () =>
        fixedError(new Error('a\u0001b\u0007c\bd\ne\rf\u001bg\u007fh\u0085i\u009bj'), {}, [
          'read (controls.ts:4:4)',
        ]),
      cause: {
        type: 'Error',
        message: 'a\u0001b\u0007c\bd\ne\rf\u001bg\u007fh\u0085i\u009bj',
        stack: 'Error: fixture\n    at read (controls.ts:4:4)',
      },
      summary:
        'Development decoder stopped: Error: ' +
        'a\\u0001b\\u0007c\\u0008d\\u000ae\\u000df\\u001bg\\u007fh\\u0085i\\u009bj' +
        '. Inspect retained commands.',
    },
    {
      fixture: 'string',
      error: () => 'decoder_interrupted',
      cause: { type: 'non_error', message: 'decoder_interrupted' },
      summary: 'Development decoder stopped for an unknown reason. Inspect retained commands.',
    },
    {
      fixture: 'malformed',
      error: () =>
        fixedError(withMessage(new Error(), 42), { code: 7 }, ['read (malformed.ts:5:5)']),
      cause: { type: 'Error', code: '7', stack: 'Error: fixture\n    at read (malformed.ts:5:5)' },
      summary: 'Development decoder stopped: Error: unreadable message. Inspect retained commands.',
    },
  ]

  for (const expected of STOP_OUTPUTS) {
    test(`the development decoder's stop handler writes the record and summary for a ${expected.fixture} stop`, () => {
      const error = expected.error()
      const capture = startLogCapture({ role: 'dev-media' })
      let written = ''
      try {
        log.error({ event: 'development_decoder_stopped', error })
        writeDevelopmentDecoderStop(error, (line) => {
          written += line
        })
      } finally {
        capture.stop()
      }
      assert.strictEqual(capture.records.length, 1)
      const record = capture.records[0]!
      assert.deepEqual(Object.keys(record).sort(), ['error', 'event', 'level', 'role', 'time'])
      assert.strictEqual(record.event, 'development_decoder_stopped')
      assert.strictEqual(record.level, 'error')
      assert.strictEqual(record.role, 'dev-media')
      const logged = record.error as Record<string, unknown>
      assert.strictEqual(logged.type, 'UnexpectedError')
      assert.strictEqual(logged.caught_by, 'development_decoder_stopped')
      assert.deepEqual(logged.cause, expected.cause)
      assert.strictEqual(written, `${expected.summary}\n`)
      assert.notMatch(written.slice(0, -1), RAW_CONTROL)
    })
  }

  test('a stopped decoder reports its name, message, code and stack, and nothing else', () => {
    const error = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET',
      connection: 'postgres://app:secret@127.0.0.1/intake',
      password: 'secret',
    })
    error.stack = 'Error: socket hang up\n    at reserve'

    const report = stopReport(error)
    assert.deepEqual(report, {
      name: 'Error',
      message: 'socket hang up',
      code: 'ECONNRESET',
      stack: 'Error: socket hang up\n    at reserve',
    })
    assert.strictEqual(JSON.stringify(report).includes('secret'), false)
  })

  test('a non-error stop has a fixed unknown report', () => {
    assert.deepEqual(stopReport('decoder_interrupted'), { name: 'unknown', message: 'unknown' })
  })

  test('an owner failure keeps the sqlite errcode and drops every other field', () => {
    const error = Object.assign(new Error('database disk image is malformed'), {
      errcode: 11,
      path: 'private-owner-file',
    })
    const message = ownerFailureMessage(error)
    assert.strictEqual(message.failed, true)
    assert.strictEqual(message.errcode, 11)
    assert.strictEqual('path' in message, false)

    const failure = errorRecord(ownerFailure(message), 'test')
    assert.strictEqual(failure.code, 'local_decoder_owner_failed')
    assert.strictEqual(failure.cause?.message, 'database disk image is malformed')
    assert.strictEqual(failure.cause?.errcode, 11)
    assert.strictEqual(JSON.stringify(failure).includes('private-owner-file'), false)
  })

  test('an owner message that is not a failure report is not logged', () => {
    assert.strictEqual(ownerFailure('ready'), undefined)
    assert.strictEqual(ownerFailure('failed'), undefined)
    assert.strictEqual(ownerFailure({ failed: true, password: 'secret' }), undefined)
    assert.strictEqual(ownerFailure(null), undefined)
  })

  test('a summary names the code and message of the error that stopped the decoder', () => {
    const error = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET',
      errcode: 11,
    })
    error.stack = 'Error: socket hang up\n    at reserve (private-frame.ts:1:1)'

    const summary = stopSummary(stopReport(error))
    assert.strictEqual(
      summary,
      'Development decoder stopped: ECONNRESET: socket hang up. Inspect retained commands.',
    )
    assert.strictEqual(summary.includes('private-frame'), false)
  })

  test('a summary names the errcode when the error has no code', () => {
    const error = Object.assign(new Error('database disk image is malformed'), { errcode: 11 })

    assert.strictEqual(
      stopSummary(stopReport(error)),
      'Development decoder stopped: 11: database disk image is malformed. Inspect retained commands.',
    )
  })

  test('a summary names the error name when there is no code or errcode', () => {
    const error = new TypeError('immutable_decoder_required')

    assert.strictEqual(
      stopSummary(stopReport(error)),
      'Development decoder stopped: TypeError: immutable_decoder_required. Inspect retained commands.',
    )
  })

  test('a summary for a thrown non-error gives an unknown reason', () => {
    assert.strictEqual(
      stopSummary(stopReport('decoder_interrupted')),
      'Development decoder stopped for an unknown reason. Inspect retained commands.',
    )
  })

  test('a summary escapes control characters so it stays on one line', () => {
    const error = Object.assign(new Error('first\nsecond\r\u001b[2J third\u0085 fourth\u007f'), {
      code: 'E\tCODE',
    })

    const summary = stopSummary(stopReport(error))
    assert.strictEqual(
      summary,
      'Development decoder stopped: E\\u0009CODE: first\\u000asecond\\u000d\\u001b[2J third\\u0085 fourth\\u007f. Inspect retained commands.',
    )
    assert.notMatch(summary, RAW_CONTROL)
  })

  /** Every C0 control, DEL and every C1 control, each with its escaped form written out. */
  const CONTROL_ESCAPES: [string, string][] = [
    ['\u0000', '\\u0000'],
    ['\u0001', '\\u0001'],
    ['\u0002', '\\u0002'],
    ['\u0003', '\\u0003'],
    ['\u0004', '\\u0004'],
    ['\u0005', '\\u0005'],
    ['\u0006', '\\u0006'],
    ['\u0007', '\\u0007'],
    ['\u0008', '\\u0008'],
    ['\u0009', '\\u0009'],
    ['\u000a', '\\u000a'],
    ['\u000b', '\\u000b'],
    ['\u000c', '\\u000c'],
    ['\u000d', '\\u000d'],
    ['\u000e', '\\u000e'],
    ['\u000f', '\\u000f'],
    ['\u0010', '\\u0010'],
    ['\u0011', '\\u0011'],
    ['\u0012', '\\u0012'],
    ['\u0013', '\\u0013'],
    ['\u0014', '\\u0014'],
    ['\u0015', '\\u0015'],
    ['\u0016', '\\u0016'],
    ['\u0017', '\\u0017'],
    ['\u0018', '\\u0018'],
    ['\u0019', '\\u0019'],
    ['\u001a', '\\u001a'],
    ['\u001b', '\\u001b'],
    ['\u001c', '\\u001c'],
    ['\u001d', '\\u001d'],
    ['\u001e', '\\u001e'],
    ['\u001f', '\\u001f'],
    ['\u007f', '\\u007f'],
    ['\u0080', '\\u0080'],
    ['\u0081', '\\u0081'],
    ['\u0082', '\\u0082'],
    ['\u0083', '\\u0083'],
    ['\u0084', '\\u0084'],
    ['\u0085', '\\u0085'],
    ['\u0086', '\\u0086'],
    ['\u0087', '\\u0087'],
    ['\u0088', '\\u0088'],
    ['\u0089', '\\u0089'],
    ['\u008a', '\\u008a'],
    ['\u008b', '\\u008b'],
    ['\u008c', '\\u008c'],
    ['\u008d', '\\u008d'],
    ['\u008e', '\\u008e'],
    ['\u008f', '\\u008f'],
    ['\u0090', '\\u0090'],
    ['\u0091', '\\u0091'],
    ['\u0092', '\\u0092'],
    ['\u0093', '\\u0093'],
    ['\u0094', '\\u0094'],
    ['\u0095', '\\u0095'],
    ['\u0096', '\\u0096'],
    ['\u0097', '\\u0097'],
    ['\u0098', '\\u0098'],
    ['\u0099', '\\u0099'],
    ['\u009a', '\\u009a'],
    ['\u009b', '\\u009b'],
    ['\u009c', '\\u009c'],
    ['\u009d', '\\u009d'],
    ['\u009e', '\\u009e'],
    ['\u009f', '\\u009f'],
  ]

  test('a summary escapes every C0, DEL and C1 control character', () => {
    assert.strictEqual(CONTROL_ESCAPES.length, 65)
    for (const [control, escaped] of CONTROL_ESCAPES) {
      const error = Object.assign(new Error(`before${control}after`), { code: `E${control}` })

      assert.strictEqual(
        stopSummary(stopReport(error)),
        `Development decoder stopped: E${escaped}: before${escaped}after. Inspect retained commands.`,
      )
    }
  })

  test('a summary keeps the printable neighbours of the control ranges', () => {
    const error = new Error(' ~\u00a0')

    assert.strictEqual(
      stopSummary(stopReport(error)),
      'Development decoder stopped: Error:  ~\u00a0. Inspect retained commands.',
    )
  })

  test('the summary reads each field of the error once', () => {
    let reads = 0
    const error = new Error('socket hang up')
    Object.defineProperty(error, 'code', {
      get() {
        reads += 1
        if (reads > 1) {
          throw new Error('code read twice')
        }
        return 'ECONNRESET'
      },
    })

    const report = stopReport(error)
    assert.strictEqual(report.code, 'ECONNRESET')
    assert.strictEqual(
      stopSummary(report),
      'Development decoder stopped: ECONNRESET: socket hang up. Inspect retained commands.',
    )
    assert.strictEqual(reads, 1)
  })

  test('an escaped control character in a name is kept when the name is the label', () => {
    const error = new Error('stopped')
    error.name = 'Bad\u009bName'

    assert.strictEqual(
      stopSummary(stopReport(error)),
      'Development decoder stopped: Bad\\u009bName: stopped. Inspect retained commands.',
    )
  })

  test('a summary falls back for fields that are not strings at runtime', () => {
    const report = {
      name: 404,
      message: { text: 'not a string' },
      code: 7,
      errcode: 1.5,
    } as unknown as StopReport

    assert.strictEqual(
      stopSummary(report),
      'Development decoder stopped: unreadable error name: unreadable message. Inspect retained commands.',
    )
  })

  test('a failure report is clipped to its field bounds', () => {
    const failure = ownerFailure({
      failed: true,
      name: 'n'.repeat(200),
      message: 'm'.repeat(800),
      code: 'c'.repeat(200),
      stack: 's'.repeat(5_000),
      errcode: 1.5,
    })
    const report = errorRecord(failure, 'test').cause as unknown as Record<string, unknown>
    assert.strictEqual(report.name, 'n'.repeat(80))
    assert.strictEqual(report.message, 'm'.repeat(500))
    assert.strictEqual(report.code, 'c'.repeat(80))
    assert.strictEqual(report.stack, 's'.repeat(4_000))
    assert.strictEqual('errcode' in report, false)
  })

  /** A credential the redactor knows by its shape, long enough to straddle a clip boundary. */
  const SYNTHETIC_KEY = `sk-ant-api03-${'Q7x'.repeat(30)}`

  test('an owner report is redacted before it is clipped, so no part of a credential is left', () => {
    // The key starts four characters before the message bound, so a clip first would keep `sk-a`.
    const message = `${'m'.repeat(495)} ${SYNTHETIC_KEY} after`
    const report = ownerFailureMessage(new Error(message))

    assert.strictEqual(report.message.length <= 500, true)
    assert.strictEqual(report.message.startsWith(`${'m'.repeat(495)} `), true)
    assert.strictEqual(report.message.includes('sk-a'), false, report.message)
  })

  test('a stop on an error whose message is null or undefined still yields a report and summary', () => {
    for (const message of [null, undefined]) {
      const error = new Error('placeholder')
      Object.defineProperty(error, 'message', { value: message })
      const report = stopReport(error)

      assert.strictEqual(report.message, 'unreadable message')
      assert.strictEqual(
        stopSummary(report),
        'Development decoder stopped: Error: unreadable message. Inspect retained commands.',
      )
      // The owner sends the same report, and the elector accepts it as a cause.
      const failure = errorRecord(ownerFailure(ownerFailureMessage(error)), 'test')
      assert.strictEqual(failure.cause?.message, 'unreadable message')
    }
  })
})
