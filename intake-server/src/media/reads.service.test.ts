import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { chosenPartFiles } from './reads.service.ts'

describe('reads.service', () => {
  test('each Part’s chosen file is found, with none once it was cleared', async () => {
    const [chosen, cleared, lot] = [testId('b', 1), testId('b', 2), testId('a', 1)]
    const version = testId('d', 1)
    const { pool } = fakePool([
      {
        match: /from "media_attachment_selection"/,
        // As the driver gives Drizzle its rows: ID, subject, mode, version, destination.
        reply: () => [
          [testId('e', 1), chosen, 'selected', version, 'part_attachment'],
          [testId('e', 2), cleared, 'declined', null, 'part_attachment'],
          [testId('e', 3), lot, 'selected', version, 'lot_attachment'],
        ],
      },
    ])

    const files = await chosenPartFiles((await pool.connect()) as PoolClient, testId('c', 1))

    assert.deepEqual(
      [...files],
      [
        [chosen, version],
        [cleared, null],
      ],
    )
  })
})
