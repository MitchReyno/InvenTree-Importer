import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { decodeSessionCursor, encodeSessionCursor } from '#/agents/session/sessions.service.ts'
import { ProcessingError } from '#/processing/model.ts'

useSystemClock()

describe('agent session list cursor', () => {
  const attemptId = '3f2c1b7a-9d4e-4c8a-b1f6-0a5e7d9c2b41'
  const queuedAt = '2026-11-24T03:15:09.120Z'
  // base64url of the JSON array ["2026-11-24T03:15:09.120Z","3f2c1b7a-9d4e-4c8a-b1f6-0a5e7d9c2b41"]
  const issued =
    'WyIyMDI2LTExLTI0VDAzOjE1OjA5LjEyMFoiLCIzZjJjMWI3YS05ZDRlLTRjOGEtYjFmNi0wYTVlN2Q5YzJiNDEiXQ'

  function encoded(fields: unknown) {
    return Buffer.from(JSON.stringify(fields), 'utf8').toString('base64url')
  }

  function refused(value: string) {
    let thrown: unknown
    try {
      decodeSessionCursor(value)
    } catch (error) {
      thrown = error
    }
    assert.instanceOf(thrown, ProcessingError, value)
    assert.deepEqual([thrown.code, thrown.statusCode], ['invalid_session_cursor', 400], value)
  }

  test('a cursor is the queue time and attempt, and reads back as issued', () => {
    assert.strictEqual(encodeSessionCursor({ queuedAt, attemptId }), issued)
    assert.deepEqual(decodeSessionCursor(issued), { queuedAt, attemptId })
  })

  test('anything this list did not issue is refused as a bad request', () => {
    refused('')
    refused('not base64url json')
    refused(encoded({ queuedAt, attemptId }))
    refused(encoded([queuedAt]))
    refused(encoded([queuedAt, attemptId, 'extra']))
    refused(encoded([queuedAt, attemptId.toUpperCase()]))
    refused(encoded([queuedAt, 7]))
    // Second precision, an offset, a day that does not exist and year 0 are not times it issues.
    refused(encoded(['2026-11-24T03:15:09Z', attemptId]))
    refused(encoded(['2026-11-24T03:15:09.120+00:00', attemptId]))
    refused(encoded(['2026-02-30T03:15:09.120Z', attemptId]))
    refused(encoded(['0000-01-01T00:00:00.000Z', attemptId]))
  })
})
