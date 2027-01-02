import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { insertHandRecord, selectLatestHandRecords } from './hand-records.repository.ts'

useSystemClock()

describe('hand-records.repository', () => {
  test('each step’s latest row is the current one, and no row is changed or deleted', async (t) => {
    const { fixture, b, round } = await releasedBatch(t)
    const { pool } = fixture.api
    const { runId } = await round()
    const { runId: other } = await round([b])
    const row = {
      runId,
      actorId: fixture.identity.actor,
      change_key: 'note',
      sequence: '1',
      answer: 'done' as 'done' | 'nothing_to_do' | null,
    }
    const insert = (fields: Partial<typeof row> = {}) =>
      transaction(pool, (client) => insertHandRecord(client, { ...row, ...fields }))
    await insert()
    await insert({ sequence: '2', answer: null })
    await insert({ change_key: 'tags', answer: 'nothing_to_do' })
    await insert({ runId: other, change_key: 'note', answer: 'done' })

    const { rows } = await transaction(pool, (client) =>
      selectLatestHandRecords(client, runId, ['note', 'tags', 'link']),
    )
    assert.deepEqual(
      rows.map(({ created_at: at, ...kept }) => [kept, at instanceof Date]),
      [
        [{ change_key: 'note', sequence: '2', answer: null }, true],
        [{ change_key: 'tags', sequence: '1', answer: 'nothing_to_do' }, true],
      ],
    )

    await expect(insert({ sequence: '2' })).rejects.toThrow('unique constraint')
    await expect(insert({ sequence: '0' })).rejects.toThrow('check constraint')
    await expect(insert({ sequence: '3', answer: 'maybe' as never })).rejects.toThrow('check')
    await expect(insert({ sequence: '3', actorId: runId })).rejects.toThrow('foreign key')
    for (const change of [
      "UPDATE manual_hand_record SET answer = 'done'",
      'DELETE FROM manual_hand_record',
    ]) {
      await expect(fixture.db.pool.query(change)).rejects.toThrow()
    }
  })
})
