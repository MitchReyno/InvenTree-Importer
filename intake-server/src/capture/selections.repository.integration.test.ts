import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, test, type TestContext } from 'vitest'
import type { CapturePartSpecDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { COMPANY, reference, SPEC } from '#test/support/fake-capture.ts'
import { manualFixture } from '#test/support/manual.ts'
import {
  insertContext,
  insertFillConfirmation,
  insertSelection,
  selectDraftGiven,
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
  return { pool: api.pool, batchId: batch.id, lot: a.id, partId, actorId: identity.actor }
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

  test('a draft has been given a name or an identifier once any version had one', async (t) => {
    const { pool, batchId, partId, actorId } = await batchOf(t)
    const unnumbered: CapturePartSpecDto = { ...SPEC, manufacturer: null }
    const company = reference(COMPANY, 'company', '6')
    await transaction(pool, async (client) => {
      const given = () => selectDraftGiven(client, batchId, partId)
      let version = 90
      const save = async (spec: CapturePartSpecDto | null) => {
        version += 1
        const value = spec ? { mode: 'create', spec } : { mode: 'unset' }
        await insertSelection(client, {
          ...{ batchId, subjectId: partId, field: 'choice', version: String(version), value },
          ...{ observationId: null, actorId },
        })
      }
      await save(null)
      assert.deepEqual(await given(), { name: false, identifier: false })
      await save(unnumbered)
      await save(null)
      assert.deepEqual(await given(), { name: true, identifier: false })
      await save({ ...unnumbered, supplier: { company, sku: '311-10K' } })
      await save(unnumbered)
      assert.deepEqual(await given(), { name: true, identifier: true })
      const elsewhere = await selectDraftGiven(client, randomUUID(), partId)
      assert.deepEqual(elsewhere, { name: false, identifier: false })
    })
  })
})
