import { strictJson } from '@invimport/contracts/json'
import { validate } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { DatabaseError } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import {
  CaptureError,
  fail as refuseCapture,
  failDamaged as captureDamaged,
} from '#/capture/model.ts'
import { verifyBytes } from '#/digest.ts'
import { MediaInputUnavailableError } from '#/media/input-errors.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  fail as refuseProcessing,
  failDamaged as processingDamaged,
  ProcessingError,
} from './model.ts'
import { unreadableBatches } from './unreadable-batches.ts'

useSystemClock()

const BATCH = testId('b', 1)
const OTHER = testId('b', 2)

describe('unreadableBatches', () => {
  test('leaves out a batch whose records are over a limit or don’t decode', async (t) => {
    captureLogs(t)
    const failures: Record<string, () => never | void> = {
      'over a limit': () => refuseProcessing('processing_capacity'),
      'over a capture limit': () => refuseCapture('capture_capacity', 409),
      'a capture record that contradicts another': () =>
        captureDamaged('native_source_binding_invalid'),
      'a Processing record that contradicts another': () =>
        processingDamaged('retained_message_binding_invalid'),
      'an older shape': () => validate('MatchKey', {}),
      'changed bytes': () => verifyBytes(Buffer.from('a'), Buffer.alloc(32)),
      'broken JSON': () => void strictJson('{'),
    }
    for (const [name, read] of Object.entries(failures)) {
      const seen = await unreadableBatches().readable(BATCH, 'jobs', () => {
        read()
        return 1
      })
      assert.isUndefined(seen, name)
    }
    assert.strictEqual(await unreadableBatches().readable(BATCH, 'jobs', () => 1), 1)
  })

  test('any other failure fails the read', async (t) => {
    const { records } = captureLogs(t)
    const timeout = new DatabaseError('canceling statement due to statement timeout', 1, 'error')
    const others = [
      timeout,
      new TypeError('undefined is not a function'),
      new Error('x'),
      new CaptureError(404, 'not_found'),
      new MediaInputUnavailableError('not_ready'),
      new ProcessingError('processing_media_scope_missing'),
    ]
    for (const error of others) {
      await expect(
        unreadableBatches().readable(BATCH, 'jobs', () => Promise.reject(error)),
      ).rejects.toBe(error)
    }
    assert.isEmpty(records)
  })

  test('logs when part of a batch stops being readable and when it is again, not at every read', async (t) => {
    const { records } = captureLogs(t)
    const { readable } = unreadableBatches()
    const refused = () => refuseProcessing('processing_capacity')

    for (const [id, part] of [
      [BATCH, 'jobs'],
      [BATCH, 'jobs'],
      [OTHER, 'jobs'],
    ] as const) {
      await readable(id, part, refused)
    }
    await readable(BATCH, 'counts', () => 1)
    await readable(BATCH, 'jobs', () => 1)
    await readable(BATCH, 'jobs', () => 1)

    assert.deepEqual(
      records.map(({ event, batch_id, part }) => [event, batch_id, part]),
      [
        ['batch_left_out_unreadable', BATCH, 'jobs'],
        ['batch_left_out_unreadable', OTHER, 'jobs'],
        ['batch_readable_again', BATCH, 'jobs'],
      ],
    )
  })
})
