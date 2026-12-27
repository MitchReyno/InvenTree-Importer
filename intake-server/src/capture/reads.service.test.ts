import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { confirmationTimes } from './reads.service.ts'

describe('reads.service', () => {
  test('each field’s last confirmation is found by its lot, Part and field', async () => {
    const [batch, lot] = [testId('c', 1), testId('a', 1)]
    const at = new Date('2026-01-02T10:00:00.000Z')
    const rows = ['201', 'supplier'].map((field) => ({
      lot_id: lot,
      part_pk: '144',
      field,
      confirmed_at: at,
    }))
    const { pool, queries } = fakePool([
      { match: 'FROM public.capture_fill_confirmation', reply: () => rows },
    ])

    const times = await confirmationTimes((await pool.connect()) as PoolClient, batch, [lot])

    assert.deepEqual(
      [...times],
      [
        [`${lot}:144:201`, at],
        [`${lot}:144:supplier`, at],
      ],
    )
    assert.deepEqual([...queries[0]!.values], [batch, [lot]])
  })
})
