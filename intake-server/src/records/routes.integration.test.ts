import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import {
  validate,
  type BatchRecordDto,
  type BatchRecordsDto,
  type RecordExistingValuesDto,
} from '@invimport/contracts'
import { existingPartBatch, PART_144 } from '#test/support/existing-part-batch.ts'
import { randomUUID } from 'node:crypto'
import { manualFixture } from '#test/support/manual.ts'
import { selections, recordBatch, record } from '#test/support/record-edits.ts'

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

  describe('reading records and existing values', () => {
    test('the records read lists the batch’s records, follows edits and writes nothing', async () => {
      const fixture = await manualFixture({ effects: true })
      try {
        const { batchId, partA, partB, refs, batch } = await recordBatch(fixture)
        const before = await selections(fixture, batchId)
        const read = await fixture.http(`/batches/${batchId}/records`)
        assert.strictEqual(read.status, 200, JSON.stringify(read.value))
        const records = read.value as BatchRecordsDto
        assert.strictEqual(records.revision, batch.revision)
        const supplier = records.records.find((item) => item.key === 'company:supplier:12')!
        assert.deepEqual([...supplier.part_ids].sort(), [partA, partB].sort())
        assert.strictEqual(supplier.lot_ids.length, 3)
        assert.deepEqual(await selections(fixture, batchId), before)

        const mapped = await record(
          fixture,
          batchId,
          batch.revision,
          { kind: 'company', role: 'supplier', pk: '12' },
          { op: 'map_to_existing', reference: refs.supplierOnly, base_parts: [partA, partB] },
        )
        assert.strictEqual(mapped.status, 200, JSON.stringify(mapped.value))
        const after = (await fixture.http(`/batches/${batchId}/records`)).value as BatchRecordsDto
        assert.strictEqual(
          after.records.some((item) => item.key === 'company:supplier:12'),
          false,
        )
        assert.deepEqual(
          [...after.records.find((item) => item.key === 'company:supplier:602')!.part_ids].sort(),
          [partA, partB].sort(),
        )
      } finally {
        await fixture.dispose()
      }
    })

    test('the existing values read reads each mapped record from the target and stores nothing', async () => {
      const fixture = await manualFixture({ effects: true })
      try {
        const { batchId } = await recordBatch(fixture)
        const before = await selections(fixture, batchId)
        const records = (await fixture.http(`/batches/${batchId}/records`)).value as BatchRecordsDto
        const mapped = records.records.filter((item) => item.mapped)
        assert.ok(mapped.some((item) => item.key === 'company:supplier:12'))

        const read = await fixture.http(`/batches/${batchId}/records/existing`)
        assert.strictEqual(read.status, 200, JSON.stringify(read.value))
        const existing = read.value as RecordExistingValuesDto
        validate('RecordExistingValues', existing)
        assert.deepEqual(
          existing.records.map((item) => item.key),
          mapped.slice(0, existing.records.length).map((item) => item.key),
        )
        const supplier = existing.records.find((item) => item.key === 'company:supplier:12')!
        assert.strictEqual(supplier.status, 'found')
        assert.ok(
          supplier.status === 'found' &&
            supplier.fields.some((field) => field.name === 'name' && field.value),
        )
        assert.deepEqual(await selections(fixture, batchId), before)
      } finally {
        await fixture.dispose()
      }
    })

    test('the existing values read refuses once the target context has rotated', async () => {
      const fixture = await manualFixture({ effects: true })
      try {
        const { batchId } = await recordBatch(fixture)
        const next = randomUUID()
        await fixture.db.pool.query('INSERT INTO target_context VALUES ($1,$2,2,$3)', [
          next,
          fixture.identity.target,
          Buffer.alloc(32, 1),
        ])
        await fixture.db.pool.query('UPDATE target SET current_context_id=$1 WHERE id=$2', [
          next,
          fixture.identity.target,
        ])
        const read = await fixture.http(`/batches/${batchId}/records/existing`)
        assert.strictEqual(read.status, 409, JSON.stringify(read.value))
        assert.strictEqual((read.value as { code: string }).code, 'target_context_changed')
      } finally {
        await fixture.dispose()
      }
    })

    test('targeted existing lookup reads only requested mapped keys at matching revision and refuses stale revision', async () => {
      const fixture = await manualFixture({ effects: true })
      try {
        const { batchId } = await recordBatch(fixture)
        const records = (await fixture.http(`/batches/${batchId}/records`)).value as BatchRecordsDto
        const lookup = await fixture.http(`/batches/${batchId}/records/existing/lookup`, {
          revision: records.revision,
          keys: ['company:supplier:12', 'foreign:nonexistent'],
        })
        assert.strictEqual(lookup.status, 200, JSON.stringify(lookup.value))
        const existing = lookup.value as RecordExistingValuesDto
        validate('RecordExistingValues', existing)
        assert.strictEqual(existing.truncated, false)
        assert.deepEqual(
          existing.records.map((item) => item.key),
          ['company:supplier:12'],
        )
        assert.strictEqual(existing.records[0]?.status, 'found')

        const stale = await fixture.http(`/batches/${batchId}/records/existing/lookup`, {
          revision: String(BigInt(records.revision) + 1n),
          keys: ['company:supplier:12'],
        })
        assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))
        assert.strictEqual((stale.value as { code: string }).code, 'revision_conflict')
      } finally {
        await fixture.dispose()
      }
    })
  })
})
