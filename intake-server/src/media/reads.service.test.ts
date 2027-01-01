import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { chosenFiles } from './reads.service.ts'

describe('reads.service', () => {
  test('each Part’s and lot’s chosen file is found, with none once it was cleared', async () => {
    const [chosen, cleared, lot] = [testId('b', 1), testId('b', 2), testId('a', 1)]
    const digest = Buffer.alloc(32, 7)
    const { pool } = fakePool([
      {
        match: /from "media_attachment_selection"/,
        // As the driver gives Drizzle its rows: subject, mode, destination, digest, source digest.
        reply: () => [
          [chosen, 'selected', 'part_attachment', digest, Buffer.alloc(32, 8)],
          [cleared, 'declined', 'part_attachment', null, null],
          [lot, 'selected', 'lot_attachment', digest, null],
        ],
      },
    ])

    const files = await chosenFiles((await pool.connect()) as PoolClient, testId('c', 1))

    assert.deepEqual(
      [...files],
      [
        [chosen, { digest: '07'.repeat(32), source: '08'.repeat(32) }],
        [cleared, null],
        [lot, { digest: '07'.repeat(32), source: null }],
      ],
    )
  })
})
