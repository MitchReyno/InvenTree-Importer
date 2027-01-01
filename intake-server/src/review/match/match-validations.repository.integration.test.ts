import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { catalogueBatch } from '#test/support/catalogue-batch.ts'
import {
  insertListReadIntent,
  insertListReadResult,
  selectListReadReceipts,
  selectSubjectListReads,
} from './match-validations.repository.ts'

useSystemClock()

describe('one preparation’s journalled list reads', () => {
  test('a draft’s and a lot’s are kept and read apart', async (t) => {
    const { fixture, capture, ids, prepared } = await catalogueBatch(t)
    await prepared()
    const batchId = capture.batch.id
    const commandId = (
      await fixture.db.pool.query('SELECT id FROM manual_prepare_command WHERE batch_id=$1', [
        batchId,
      ])
    ).rows[0].id as string
    const intentId = randomUUID()
    const [drafts, lots] = await transaction(fixture.db.pool, async (client) => {
      const scope = {
        batchId,
        commandId,
        subjectKind: 'lot',
        subjectId: capture.a.id,
      } as const
      await insertListReadIntent(client, intentId, scope, 1, Buffer.from('{"q":1}'))
      await insertListReadResult(client, intentId, { outcome: 'empty' }, Buffer.from('{"r":1}'))
      return [
        await selectSubjectListReads(client, batchId, commandId, 'catalogue_draft'),
        (await selectListReadReceipts(client, batchId, commandId)).rows,
      ] as const
    })

    assert.sameMembers(
      [...new Set(drafts.map(({ subjectId }) => subjectId))],
      [ids.memory, ids.grade, ids.acme],
    )
    assert.isTrue(drafts.every(({ sequence }) => sequence > 0))
    assert.deepEqual(
      lots.map((row) => [row.lot_id, row.id, row.sequence, row.outcome, row.valid]),
      [[capture.a.id, intentId, 1, 'empty', true]],
    )
  })
})
