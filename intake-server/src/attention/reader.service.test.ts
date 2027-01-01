import { assert, describe, expect, test } from 'vitest'
import { recordsReader } from '#/records/reader.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeManualBatch, LOTS } from '#test/support/fake-manual-batch.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'
import { attentionReader } from './reader.service.ts'

useSystemClock()

describe('reader.service', () => {
  test('counts what each screen would show, as the batch is reviewed and changed', async () => {
    const { config, pool, prepared, recount } = fakeManualBatch()
    const records = recordsReader(pool, config, undefined, false)
    const read = attentionReader(pool, config, records.withProcessing)
    const counts = async () => {
      const { changes, processing, review } = await read(BATCH)
      return {
        lots: processing.lots,
        check: review.to_check,
        changed: review.changed_after_review,
        runs: changes.runs,
      }
    }

    assert.deepEqual(await counts(), { lots: 2, check: 2, changed: 0, runs: 0 })

    await prepared()
    assert.deepEqual(await counts(), { lots: 2, check: 0, changed: 0, runs: 0 })

    await recount(LOTS[0]!, '7')
    assert.deepEqual(await counts(), { lots: 2, check: 1, changed: 1, runs: 0 })
  })

  test('an approved batch has its import run, and nothing left to check', async () => {
    const { config, pool, prepared } = fakeManualBatch()
    const records = recordsReader(pool, config, undefined, false)
    const { approve } = await prepared()
    await approve()

    const { changes, review } = await attentionReader(pool, config, records.withProcessing)(BATCH)

    assert.deepEqual([changes.runs, review.to_check], [1, 0])
  })

  for (const [projection, match] of [
    ['Review', /from "manual_review"/],
    ['Changes', /from "manual_preparation"/],
    ['Records', /has_table_privilege\('executor_run'/],
  ] as const) {
    test(`a database error in ${projection} fails the read`, async () => {
      const { config, pool } = fakeManualBatch({
        routes: [
          {
            match,
            reply: () => {
              throw new Error('connection_lost')
            },
          },
        ],
      })
      const records = recordsReader(pool, config, undefined, false)

      await expect(attentionReader(pool, config, records.withProcessing)(BATCH)).rejects.toThrow(
        'connection_lost',
      )
    })
  }
})
