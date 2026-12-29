import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { existingPartBatch, PART_144 } from '#test/support/existing-part-batch.ts'
import {
  insertCompanyPartConfirmation,
  selectLatestCompanyPartConfirmations,
  selectLotTargets,
} from './existing-part-choices.repository.ts'

useSystemClock()

describe('existing-part-choices.repository', () => {
  test('reads each lot’s existing Part, and the latest choice per lot, Part and role', async (t) => {
    const { fixture, batchId, a, b, company } = await existingPartBatch(t)
    const { observation_id: observationId } = (await company(PART_144.supplier)) as {
      observation_id: string
    }
    const owned = { batchId, lotId: a, partPk: '144', actorId: fixture.identity.actor }
    const bought = {
      ...owned,
      role: 'supplier' as const,
      observationId,
      draftId: null,
      supplierDraftId: null,
    }

    await transaction(fixture.api.pool, async (client) => {
      assert.deepEqual(
        (await selectLotTargets(client, batchId, [a, b, randomUUID()])).rows,
        [a, b].sort().map((lot) => ({ lot_id: lot, part_pk: '144' })),
      )
      assert.isEmpty((await selectLotTargets(client, randomUUID(), [a])).rows)

      await insertCompanyPartConfirmation(client, { ...bought, number: 'SKU-1', revision: '90' })
      await insertCompanyPartConfirmation(client, { ...bought, number: 'SKU-2', revision: '91' })
      const other = { ...bought, partPk: '9', number: 'SKU-9', revision: '92' }
      await insertCompanyPartConfirmation(client, other)
      const latest = async (lots: string[]) =>
        (await selectLatestCompanyPartConfirmations(client, batchId, lots)).rows.map((row) => [
          row.part_pk,
          row.number,
          row.company_pk,
        ])
      assert.deepEqual(await latest([a, b]), [
        ['9', 'SKU-9', '7002'],
        ['144', 'SKU-2', '7002'],
      ])
      assert.isEmpty(await latest([b]))
      const cleared = { ...bought, observationId: null, number: null, revision: '93' }
      await insertCompanyPartConfirmation(client, cleared)
      assert.deepEqual((await latest([a]))[1], ['144', null, null])
    })
  })

  test('a row names one company with a number, or neither', async (t) => {
    const { fixture, batchId, a, company } = await existingPartBatch(t)
    const { observation_id: observationId } = (await company(PART_144.supplier)) as {
      observation_id: string
    }
    const row = {
      batchId,
      lotId: a,
      partPk: '144',
      actorId: fixture.identity.actor,
      role: 'supplier' as const,
      observationId,
      draftId: null as string | null,
      supplierDraftId: null as string | null,
      number: 'SKU-1' as string | null,
      revision: '90',
    }
    for (const wrong of [
      { ...row, number: null },
      { ...row, observationId: null },
      { ...row, draftId: randomUUID() },
      { ...row, observationId: null, draftId: randomUUID() },
      { ...row, supplierDraftId: randomUUID() },
      { ...row, observationId: null, supplierDraftId: randomUUID() },
      { ...row, partPk: '0' },
    ]) {
      const kept = await transaction(fixture.api.pool, (client) =>
        insertCompanyPartConfirmation(client, wrong),
      ).then(
        () => true,
        () => false,
      )
      assert.isFalse(kept, JSON.stringify(wrong))
    }
  })
})
