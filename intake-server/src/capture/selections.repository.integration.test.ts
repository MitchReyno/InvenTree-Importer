import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, test, type TestContext } from 'vitest'
import { transaction } from '#/db/database.ts'
import { edit } from '#test/support/batch-routes.ts'
import { manualFixture } from '#test/support/manual.ts'
import {
  insertContext,
  insertFillConfirmation,
  insertSelection,
  selectDraftVersions,
  selectLatestContexts,
  selectLatestFillConfirmations,
  selectLatestSelection,
  selectLatestSelections,
  selectLatestStockSelections,
} from './selections.repository.ts'

useSystemClock()

async function batchOf(t: TestContext) {
  const fixture = await manualFixture()
  testCleanup(t).after(() => fixture.dispose())
  const { batch, a, partId } = await fixture.seedCapture()
  const { api, identity } = fixture
  const ids = { batchId: batch.id, lot: a.id, partId, actorId: identity.actor }
  return { ...ids, fixture, pool: api.pool }
}

describe('selections.repository', () => {
  test('a parameter’s latest confirmation keeps what it replaces, and a fill has nothing', async (t) => {
    const { pool, batchId, lot, actorId } = await batchOf(t)
    const fill = {
      batchId,
      lotId: lot,
      partPk: '144',
      templatePk: '11',
      value: '5%' as string | null,
      expected: null as { row_pk: string; data: string } | null,
      sourceKind: 'operator',
      sourceProposalId: null,
      revision: '90',
      actorId,
    }
    await transaction(pool, async (client) => {
      const latest = async () =>
        (await selectLatestFillConfirmations(client, batchId, [lot])).rows.map((row) => [
          row.template_pk,
          row.value,
          row.expected_row_pk,
          row.expected_data,
        ])
      await insertFillConfirmation(client, fill)
      await insertFillConfirmation(client, { ...fill, templatePk: '12', value: 'Military' })
      const expected = { row_pk: '3001', data: '5%' }
      await insertFillConfirmation(client, { ...fill, value: '1%', expected, revision: '91' })
      assert.deepEqual(await latest(), [
        ['11', '1%', '3001', '5%'],
        ['12', 'Military', null, null],
      ])
      await insertFillConfirmation(client, { ...fill, value: null, revision: '92' })
      assert.deepEqual((await latest())[0], ['11', null, null, null])
      assert.isEmpty((await selectLatestFillConfirmations(client, randomUUID(), [lot])).rows)
    })
  })

  test('each subject and field reads as last saved', async (t) => {
    const { pool, batchId, lot, actorId } = await batchOf(t)
    const saved = { batchId, subjectId: lot, observationId: null, actorId }
    await transaction(pool, async (client) => {
      const quantity = (value: string) => ({ mode: 'set', value })
      const field = 'quantity' as const
      await insertSelection(client, { ...saved, field, version: '90', value: quantity('3') })
      await insertSelection(client, { ...saved, field, version: '91', value: quantity('4') })
      const [latest] = await selectLatestSelection(client, batchId, lot, field)
      assert.deepEqual(latest!.value, quantity('4'))
      const own = (await selectLatestSelections(client, batchId)).filter(
        (row) => row.subject_id === lot && row.field === field,
      )
      assert.lengthOf(own, 1)
      assert.isEmpty(await selectLatestStockSelections(client, batchId))

      const context = { batchId, subjectId: lot, actorId }
      await insertContext(client, { ...context, version: '90', value: { text: 'first' } })
      await insertContext(client, { ...context, version: '91', value: { text: 'last' } })
      const contexts = (await selectLatestContexts(client, batchId)).filter(
        (row) => row.subjectId === lot,
      )
      assert.deepEqual(
        contexts.map((row) => row.value),
        [{ text: 'last' }],
      )
    })
  })

  test('a draft’s saved versions give what each named and numbered it, cleared or not', async (t) => {
    const { fixture, pool, batchId, partId } = await batchOf(t)
    const { target, context } = fixture.identity
    const observed = async (model: 'category' | 'company', pk: string, mapping: object) => {
      const id = randomUUID()
      await fixture.db.pool.query(
        `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
         VALUES ($1,$2,$3,$4,$5,$6,'Seeded',now(),$7)`,
        [id, batchId, target, context, model, pk, { kind: model, ...mapping }],
      )
      return { observation_id: id, target_context_id: context, model, pk }
    }
    const company = await observed('company', '6', { manufacturer: true, supplier: true })
    const spec = {
      ...{ name: '10k resistor', category: await observed('category', '5', {}) },
      ...{ parameters: [], manufacturer: null, supplier: null, tags: [] },
    }
    const save = (choice: object) => edit(fixture, batchId, { kind: 'part', id: partId, choice })
    const versions = (batch = batchId) =>
      transaction(pool, (client) => selectDraftVersions(client, batch, partId))

    // It was on an existing Part, and then unset.
    await save({ mode: 'unset' })
    assert.isEmpty(await versions())
    const given = { name: '10k resistor', mpn: null, sku: null }
    await save({ mode: 'create', spec })
    await save({ mode: 'create', spec: { ...spec, supplier: { company, sku: '311-10K' } } })
    await save({ mode: 'create', spec: { ...spec, manufacturer: { company, mpn: 'R-10K' } } })
    await save({ mode: 'create', spec })
    await save({ mode: 'unset' })
    assert.sameDeepMembers(await versions(), [
      given,
      { ...given, sku: '311-10K' },
      { ...given, mpn: 'R-10K' },
    ])
    assert.isEmpty(await versions(randomUUID()))
  })
})
