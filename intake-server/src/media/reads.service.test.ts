import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { chosenFiles } from './reads.service.ts'

describe('reads.service', () => {
  test('each Part’s and lot’s chosen file is found, with none once it was cleared', async () => {
    const [chosen, cleared, lot] = [testId('b', 1), testId('b', 2), testId('a', 1)]
    const [version, book] = [testId('d', 1), testId('d', 2)]
    const file = (kind: string) => [version, kind, 'application/pdf', Buffer.alloc(32, 7)]
    const found = { blobDigest: '07'.repeat(32), mediaType: 'application/pdf' }
    const { pool } = fakePool([
      {
        match: /from "media_attachment_selection"/,
        // As the driver gives Drizzle its rows: the choice, the file, then what it was cut from.
        reply: () => [
          [
            chosen,
            'selected',
            'part_attachment',
            ...file('derived'),
            book,
            Buffer.alloc(32, 8),
            '900',
          ],
          [cleared, 'declined', 'part_attachment', ...Array(7).fill(null)],
          [lot, 'selected', 'lot_attachment', ...file('original'), null, null, null],
        ],
      },
    ])

    const files = await chosenFiles((await pool.connect()) as PoolClient, testId('c', 1))

    assert.deepEqual(
      [...files],
      [
        [
          chosen,
          {
            ...found,
            kind: 'derived',
            originalVersionId: book,
            source: { versionId: book, blobDigest: '08'.repeat(32), byteSize: '900' },
          },
        ],
        [cleared, null],
        [lot, { ...found, kind: 'original', originalVersionId: version, source: null }],
      ],
    )
  })
})
