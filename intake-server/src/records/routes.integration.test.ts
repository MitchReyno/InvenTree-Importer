import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { validate, type BatchRecordDto, type BatchRecordsDto } from '@invimport/contracts'
import { existingPartBatch, PART_144 } from '#test/support/existing-part-batch.ts'

useSystemClock()

type Batch = Awaited<ReturnType<typeof existingPartBatch>>

async function partRecord({ fixture, batchId, a }: Batch): Promise<BatchRecordDto> {
  const { status, value } = await fixture.http(`/batches/${batchId}/records`)
  assert.strictEqual(status, 200, JSON.stringify(value))
  validate('BatchRecords', value)
  return (value as BatchRecordsDto).records.find(
    ({ type, lot_ids: lots }) => type === 'part' && lots.includes(a),
  )!
}

describe('records routes', () => {
  test('what an existing Part holds is read on request, for a Part the batch uses', async (t) => {
    const batch = await existingPartBatch(t)
    const { fixture, fake, batchId } = batch
    const held = (pk: string) => fixture.http(`/batches/${batchId}/records/existing/parts/${pk}`)

    await fake.lockPart('144')
    const { status, value } = await held('144')
    assert.strictEqual(status, 200, JSON.stringify(value))
    validate('ExistingPartHoldings', value)
    assert.include(value, {
      status: 'found',
      part_pk: '144',
      locked: true,
      purchaseable: true,
    })
    assert.deepEqual(value.parameters, {
      rows: [
        { row_pk: '3001', template_pk: '211', name: 'Tolerance', data: '5%' },
        { row_pk: '3002', template_pk: '212', name: 'Grade', data: 'Commercial' },
      ],
      complete: true,
    })
    assert.strictEqual(value.manufacturer_parts.rows[0].number, 'RC0603FR-0710KL')
    assert.deepEqual(value.supplier_parts, { rows: [], complete: true })

    for (const other of ['145', 'x']) {
      const refused = await held(other)
      assert.deepInclude(refused, { status: 404 })
      assert.strictEqual(refused.value.code, 'existing_part_not_used')
    }
  })

  test('confirmed changes show on the Part they are for, ready only under /5', async (t) => {
    for (const [version, state] of [
      ['fifth', 'ready'],
      ['fourth', 'confirmed_unavailable'],
    ] as const) {
      const batch = await existingPartBatch(t, { version })
      const { accepted, valueChange, companyPart, company } = batch
      await accepted(valueChange(PART_144.tolerance, '1%'))
      if (version === 'fifth') {
        const mouser = await company(PART_144.supplier)
        await accepted(companyPart('supplier', { company: mouser, number: 'SKU-1' }))
      }
      const { part_changes: changes, fills, ...record } = await partRecord(batch)
      assert.strictEqual(record.part_changes_unapplied, version === 'fourth' ? true : undefined)
      assert.isTrue(changes!.every((change) => change.state === state))
      assert.strictEqual(changes![0]!.confirmed?.expected.data, '5%')
      assert.isUndefined(fills, 'a change is never a fill')
      if (version === 'fifth') {
        assert.include(changes![1]!.detail, 'SKU-1 from Mouser')
      }
    }
  })
})
