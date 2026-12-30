import { strictJson } from '@invimport/contracts/json'
import { validate } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { DatabaseError } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { CaptureError, fail as refuseCapture } from '#/capture/model.ts'
import { verifyBytes } from '#/digest.ts'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { fail as refuseProcessing, ProcessingError } from './model.ts'
import { UNREADABLE_LOG_MS, unreadableBatches } from './unreadable-batches.ts'

const BATCH = testId('b', 1)
const OTHER = testId('b', 2)

describe('unreadableBatches', () => {
  test('leaves out a batch whose records are over a limit or don’t decode', async (t) => {
    useClock(t, manualClock().clock)
    captureLogs(t)
    const failures: Record<string, () => never | void> = {
      'over a limit': () => refuseProcessing('processing_capacity'),
      'a capture refusal': () => refuseCapture('native_source_binding_invalid', 409),
      'an older shape': () => validate('MatchKey', {}),
      'changed bytes': () => verifyBytes(Buffer.from('a'), Buffer.alloc(32)),
      'broken JSON': () => void strictJson('{'),
    }
    for (const [name, read] of Object.entries(failures)) {
      const seen = await unreadableBatches().readable(BATCH, () => {
        read()
        return 1
      })
      assert.isUndefined(seen, name)
    }
    assert.strictEqual(await unreadableBatches().readable(BATCH, () => 1), 1)
  })

  test('any other failure fails the read', async (t) => {
    useClock(t, manualClock().clock)
    const { records } = captureLogs(t)
    const timeout = new DatabaseError('canceling statement due to statement timeout', 1, 'error')
    const others = [
      timeout,
      new TypeError('undefined is not a function'),
      new Error('x'),
      new CaptureError(404, 'not_found'),
      new ProcessingError('processing_media_scope_missing'),
    ]
    for (const error of others) {
      await expect(unreadableBatches().readable(BATCH, () => Promise.reject(error))).rejects.toBe(
        error,
      )
    }
    assert.isEmpty(records)
  })

  test('logs each batch once in a while, not at every read', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const { records } = captureLogs(t)
    const { readable } = unreadableBatches()
    const read = (id: string) => readable(id, () => refuseProcessing('processing_capacity'))

    for (const id of [BATCH, BATCH, OTHER]) {
      await read(id)
    }
    assert.deepEqual(
      records.map(({ event, batch_id }) => [event, batch_id]),
      [
        ['batch_left_out_unreadable', BATCH],
        ['batch_left_out_unreadable', OTHER],
      ],
    )

    time.advance(UNREADABLE_LOG_MS)
    await read(BATCH)
    assert.lengthOf(records, 3)
  })
})
