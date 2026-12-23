import { assert, describe, test } from 'vitest'
import { LogRedactor } from '#/redaction/log-redaction.ts'
import {
  LocalDecoderOwnerFailed,
  ownerFailure,
  ownerFailureMessage,
  stopReport,
  stopSummary,
} from './stop-report.ts'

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
})
