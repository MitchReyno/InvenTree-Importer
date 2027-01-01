import { assert } from 'vitest'
import type {
  CaptureObservationDto,
  CaptureSnapshotDto,
  RecordChangeDto,
} from '@invimport/contracts'
import { manualFixture } from './manual.ts'

export type Fixture = Awaited<ReturnType<typeof manualFixture>>

export type Model = 'category' | 'parameter_template' | 'category_parameter' | 'company'

export async function selections(fixture: Fixture, batchId: string) {
  const result = await fixture.db.pool.query(
    `SELECT subject_id, actor_id FROM capture_selection
     WHERE batch_id=$1 AND field='choice' ORDER BY version, subject_id`,
    [batchId],
  )
  return result.rows as { subject_id: string; actor_id: string }[]
}

/**
 * Part A (Resistors, used by lots A and B) and Part B (Capacitors, used by lot C) both use
 * template 201 and supplier company 12; only Part A has a manufacturer.
 */
export async function recordBatch(fixture: Fixture) {
  const seeded = await fixture.seedCapture()
  let batch = seeded.batch
  const batchId = batch.id
  async function observe<M extends Model>(model: M, pk: string) {
    const response = await fixture.http(`/batches/${batchId}/observations`, { model, pk })
    assert.strictEqual(response.status, 201, JSON.stringify(response.value))
    const observed = response.value as CaptureObservationDto
    return {
      observation_id: observed.id,
      target_context_id: observed.target_context_id,
      model,
      pk: observed.pk,
    }
  }
  async function edit(change: Record<string, unknown>) {
    const response = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: batch.revision,
      change,
    })
    assert.strictEqual(response.status, 200, JSON.stringify(response.value))
    batch = response.value as CaptureSnapshotDto
  }
  const refs = {
    resistors: await observe('category', '81'),
    capacitors: await observe('category', '82'),
    resistance: await observe('parameter_template', '201'),
    resistorType: await observe('parameter_template', '202'),
    resistors201: await observe('category_parameter', '301'),
    resistors202: await observe('category_parameter', '311'),
    capacitors201: await observe('category_parameter', '312'),
    capacitors202: await observe('category_parameter', '313'),
    both: await observe('company', '12'),
    manufacturerOnly: await observe('company', '601'),
    supplierOnly: await observe('company', '602'),
  }
  const partA = seeded.partId
  await edit({
    kind: 'part',
    id: partA,
    choice: {
      mode: 'create',
      spec: {
        name: 'Carbon film resistor',
        category: refs.resistors,
        parameters: [
          { template: refs.resistance, category_mapping: refs.resistors201, value: '4.7 kΩ' },
        ],
        manufacturer: { company: refs.both, mpn: 'CF-47' },
        supplier: { company: refs.both, sku: 'S-47' },
        tags: ['SMD'],
      },
    },
  })
  await edit({ kind: 'add_part', label: 'Ceramic capacitor' })
  const partB = batch.parts.find((part) => part.label === 'Ceramic capacitor')!.id
  await edit({
    kind: 'part',
    id: partB,
    choice: {
      mode: 'create',
      spec: {
        name: 'Ceramic capacitor',
        category: refs.capacitors,
        parameters: [
          { template: refs.resistance, category_mapping: refs.capacitors201, value: '100 nF' },
        ],
        manufacturer: null,
        supplier: { company: refs.both, sku: 'S-100' },
        tags: [],
      },
    },
  })
  await edit({
    kind: 'add_lot',
    label: 'Packet C',
    note: '5 counted pieces.',
    part_subject_id: partB,
  })
  const c = batch.lots.find((lot) => lot.label === 'Packet C')!
  await edit({ kind: 'lot', id: c.id, quantity: { mode: 'set', value: '5' } })
  return { batchId, partA, partB, a: seeded.a, b: seeded.b, c, refs, batch }
}

export function record(
  fixture: Fixture,
  batchId: string,
  revision: string,
  target: RecordChangeDto['target'],
  operation: RecordChangeDto['operation'],
) {
  return fixture.http(`/batches/${batchId}/edits`, {
    expected_revision: revision,
    change: { kind: 'record', target, operation },
  })
}
