import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { latestInstructions, loadReviewContext } from './review-context.service.ts'

const AT = '2026-01-01 00:00:00+00'

type Edge = [predecessor: string, successor: string, action: 'split' | 'merge']

/** One batch's rows, each in the order its repository selects the columns. */
function context(rows: { lineage?: Edge[]; retired?: unknown[][]; dispositions?: unknown[][] }) {
  const { pool } = fakePool([
    { match: 'from "capture_lot_lineage"', reply: () => rows.lineage ?? [] },
    { match: 'from "capture_lot_retirement"', reply: () => rows.retired ?? [] },
    { match: 'from "capture_issue_disposition"', reply: () => rows.dispositions ?? [] },
  ])
  return loadReviewContext(pool as unknown as PoolClient, 'batch')
}

describe('review-context.service', () => {
  test('a batch never restructured has an empty context', async () => {
    const empty = await context({})

    assert.strictEqual(empty.retiredLotIds.size, 0)
    assert.deepEqual(empty.retired, [])
    assert.strictEqual(empty.predecessors.size, 0)
    assert.strictEqual(empty.dispositions.size, 0)
  })

  test('a split and a merge name their successors, sorted, and each predecessor', async () => {
    const result = await context({
      lineage: [
        ['whole', 'z-half', 'split'],
        ['whole', 'a-half', 'split'],
        ['left', 'joined', 'merge'],
        ['right', 'joined', 'merge'],
      ],
      retired: [
        ['whole', '9007199254740993'],
        ['left', '3'],
        ['right', '3'],
      ],
    })

    assert.deepEqual([...result.retiredLotIds], ['whole', 'left', 'right'])
    assert.deepEqual(result.retired[0], {
      lotId: 'whole',
      action: 'split',
      revision: '9007199254740993',
      successorLotIds: ['a-half', 'z-half'],
    })
    assert.deepEqual(result.retired[1]!.successorLotIds, ['joined'])
    assert.deepEqual(result.predecessors.get('joined'), ['left', 'right'])
    assert.deepEqual(result.predecessors.get('a-half'), ['whole'])
  })

  test('a retirement with no lineage is a fault, not an empty history', async () => {
    await expect(context({ retired: [['lost', '2']] })).rejects.toThrow(
      'capture_retirement_without_lineage',
    )
  })

  test('dispositions keep their order by subject, with the digest as hex', async () => {
    const digest = Buffer.alloc(32, 0xab)
    const result = await context({
      dispositions: [
        ['newer', 'lot', 'possible_duplicate_part', digest, 'same', 'actor', AT],
        ['older', 'lot', 'possible_duplicate_part', digest, 'first', 'actor', AT],
        ['other', 'part', 'no_supporting_evidence', digest, 'known', 'actor', AT],
      ],
    })

    assert.deepEqual(
      result.dispositions.get('lot')!.map((item) => item.id),
      ['newer', 'older'],
    )
    assert.strictEqual(result.dispositions.get('part')![0]!.dependencyDigest, 'ab'.repeat(32))
    assert.strictEqual(result.dispositions.get('part')![0]!.createdAt, '2026-01-01T00:00:00.000Z')
  })

  test('instructions read with exact versions and the batch-wide one ungrouped', async () => {
    const { pool } = fakePool([
      {
        match: 'from "capture_instruction"',
        reply: () => [
          ['one', null, '9007199254740993', 'all', 'actor', AT],
          ['two', 'group', '1', 'these', 'actor', AT],
        ],
      },
    ])
    const read = await latestInstructions(pool as unknown as PoolClient, 'batch')

    assert.deepEqual(
      read.map((item) => [item.groupId, item.version, item.text, item.createdAt]),
      [
        [null, '9007199254740993', 'all', '2026-01-01T00:00:00.000Z'],
        ['group', '1', 'these', '2026-01-01T00:00:00.000Z'],
      ],
    )
  })
})
