import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'vitest'
import assert from 'node:assert/strict'
import { batchRecords, captureLot, captureSnapshot, TEST_IDS } from '@invimport/contracts/testing'
import { existingValuesReader } from './existing.ts'

useSystemClock()

describe('records-existing-timers', () => {
  const observationId = '00000000-0000-4000-8000-000000000042'
  const partSubjectId = '00000000-0000-4000-8000-000000000043'
  const mappedPart = batchRecords(
    captureSnapshot({
      revision: '2',
      observations: [
        {
          id: observationId,
          model: 'part',
          pk: '42',
          label: 'LM358',
          target_context_id: TEST_IDS.targetContext,
          observed_at: '2026-11-03T00:00:00.000Z',
        },
      ],
      parts: [
        {
          id: partSubjectId,
          label: 'LM358',
          revision: '1',
          choice: {
            mode: 'set',
            value: {
              observation_id: observationId,
              target_context_id: TEST_IDS.targetContext,
              model: 'part',
              pk: '42',
            },
          },
        },
      ],
      lots: [captureLot({ part_subject_id: partSubjectId })],
    }),
  ).records.find((record) => record.mapped?.model === 'part' && record.mapped.pk === '42')!

  test('a rejected target read returns unavailable and cancels its budget timer immediately', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const readExisting = existingValuesReader({
      targetContextId: TEST_IDS.targetContext,
      async read() {
        throw new Error('ECONNREFUSED')
      },
    })
    const result = await readExisting([mappedPart])
    assert.deepEqual(result.records, [{ key: mappedPart.key, status: 'unavailable' }])
    assert.deepEqual(manual.pendingTimers(), [])
  })
})
