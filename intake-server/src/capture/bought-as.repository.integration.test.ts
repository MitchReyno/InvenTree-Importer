import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { existingPartBatch } from '#test/support/existing-part-batch.ts'
import { insertBoughtAs, selectLatestBoughtAs } from './bought-as.repository.ts'

useSystemClock()

describe('bought-as.repository', () => {
  test('each lot’s latest row is the current one, and no row is changed or deleted', async (t) => {
    const { fixture, batchId, a, b } = await existingPartBatch(t)
    const { pool } = fixture.api
    const row = {
      batchId,
      actorId: fixture.identity.actor,
      lot_id: a,
      part_pk: '144' as string | null,
      part_subject_id: null,
      supplier_pk: '7002' as string | null,
      supplier_draft_id: null,
      numbers: ['M-1', 'M-2'],
      supplier_part_pk: '7101' as string | null,
      number: null as string | null,
      no_number: null as true | null,
      revision: '90',
    }
    const insert = (fields: Partial<typeof row> = {}) =>
      transaction(pool, (client) => insertBoughtAs(client, { ...row, ...fields }))
    await insert()
    await insert({ supplier_part_pk: null, no_number: true, revision: '91' })
    await insert({ lot_id: b, supplier_part_pk: null, number: 'M-9' })
    const { rows } = await transaction(pool, (client) =>
      selectLatestBoughtAs(client, batchId, [a, b]),
    )
    const { batchId: _batch, actorId: _actor, revision: _revision, ...shown } = row
    assert.sameDeepMembers(rows, [
      { ...shown, supplier_part_pk: null, no_number: true },
      { ...shown, lot_id: b, supplier_part_pk: null, number: 'M-9' },
    ])

    for (const wrong of [
      { part_pk: null },
      { supplier_pk: null },
      { number: 'M-9' },
      { no_number: true as const },
      { numbers: Array.from({ length: 41 }, (_, at) => `M-${at}`) },
    ]) {
      await expect(insert({ ...wrong, revision: '92' })).rejects.toThrow('check constraint')
    }
    for (const change of [
      "UPDATE capture_bought_as SET number = 'X'",
      'DELETE FROM capture_bought_as',
    ]) {
      await expect(fixture.db.pool.query(change)).rejects.toThrow()
    }
  })
})
