import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'vitest'
import assert from 'node:assert/strict'
import type { BatchRecordDto } from '@invimport/contracts'
import { existingValuesReader } from './existing.ts'

useSystemClock()

describe('records-existing-timers', () => {
  const record = {
    key: 'part:existing:42',
    mapped: { model: 'part', pk: '42' },
  } as unknown as BatchRecordDto

  test('a rejected target read returns unavailable and cancels its budget timer immediately', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const readExisting = existingValuesReader({
      targetContextId: '00000000-0000-4000-8000-000000000003',
      async read() {
        throw new Error('ECONNREFUSED')
      },
    })
    const result = await readExisting([record])
    assert.deepEqual(result.records, [{ key: 'part:existing:42', status: 'unavailable' }])
    assert.deepEqual(manual.pendingTimers(), [])
  })
})
