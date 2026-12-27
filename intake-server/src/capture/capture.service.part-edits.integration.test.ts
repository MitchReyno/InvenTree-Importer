import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type {
  CaptureSnapshotDto,
  InventoryPartSpecDto,
  OperatorReviewDto,
} from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'
import { type Fixture, selections, recordBatch, record } from '#test/support/record-edits.ts'

useSystemClock()

describe('editing a Part’s record', () => {
  async function capture(fixture: Fixture, batchId: string) {
    const result = await fixture.http(`/batches/${batchId}`)
    assert.strictEqual(result.status, 200)
    return result.value as CaptureSnapshotDto
  }

  function specOf(batch: CaptureSnapshotDto, partId: string) {
    const choice = batch.parts.find((part) => part.id === partId)!.choice
    assert.strictEqual(choice.mode, 'create')
    return (choice as { spec: InventoryPartSpecDto }).spec
  }

  test('a shared company maps on every Part in one revision, attributed to the operator', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const { batchId, partA, partB, refs, batch } = await recordBatch(fixture)
      const before = await selections(fixture, batchId)

      const stale = await record(
        fixture,
        batchId,
        (BigInt(batch.revision) - 1n).toString(),
        { kind: 'company', role: 'supplier', pk: '12' },
        { op: 'map_to_existing', reference: refs.supplierOnly, base_parts: [partA, partB] },
      )
      assert.strictEqual(stale.status, 412, JSON.stringify(stale.value))
      assert.deepEqual(await selections(fixture, batchId), before)

      const mapped = await record(
        fixture,
        batchId,
        batch.revision,
        { kind: 'company', role: 'supplier', pk: '12' },
        { op: 'map_to_existing', reference: refs.supplierOnly, base_parts: [partA, partB] },
      )
      assert.strictEqual(mapped.status, 200, JSON.stringify(mapped.value))
      const after = mapped.value as CaptureSnapshotDto
      assert.strictEqual(after.revision, (BigInt(batch.revision) + 1n).toString())
      assert.strictEqual(specOf(after, partA).supplier!.company.pk, '602')
      assert.strictEqual(specOf(after, partA).supplier!.sku, 'S-47')
      assert.strictEqual(specOf(after, partA).manufacturer!.company.pk, '12')
      assert.strictEqual(specOf(after, partB).supplier!.company.pk, '602')
      const written = (await selections(fixture, batchId)).slice(before.length)
      assert.deepEqual(
        written.map((row) => row.subject_id),
        [partA, partB].sort(),
      )
      assert.ok(written.every((row) => row.actor_id === after.actor_id))
    } finally {
      await fixture.dispose()
    }
  })

  test('a company map to one without that role is refused and changes nothing', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const { batchId, partA, partB, refs, batch } = await recordBatch(fixture)
      const refusedEdit = await record(
        fixture,
        batchId,
        batch.revision,
        { kind: 'company', role: 'supplier', pk: '12' },
        { op: 'map_to_existing', reference: refs.manufacturerOnly, base_parts: [partA, partB] },
      )
      assert.strictEqual(refusedEdit.status, 422, JSON.stringify(refusedEdit.value))
      assert.strictEqual(refusedEdit.value.code, 'company_role_incompatible')
      assert.strictEqual((await capture(fixture, batchId)).revision, batch.revision)
    } finally {
      await fixture.dispose()
    }
  })

  test('a template map without a Part’s category mapping is refused unless that Part is excluded', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const { batchId, partA, partB, refs, batch } = await recordBatch(fixture)
      const target = { kind: 'parameter_template' as const, pk: '201' }
      const omitting = (exclude: string[]) => ({
        op: 'map_template' as const,
        template: refs.resistorType,
        category_mappings: [refs.resistors202],
        exclude_parts: exclude,
        base_parts: [partA, partB],
      })
      const refusedEdit = await record(fixture, batchId, batch.revision, target, omitting([]))
      assert.strictEqual(refusedEdit.status, 422, JSON.stringify(refusedEdit.value))
      assert.strictEqual(refusedEdit.value.code, 'parameter_category_incompatible')
      assert.strictEqual((await capture(fixture, batchId)).revision, batch.revision)

      const excluded = await record(fixture, batchId, batch.revision, target, omitting([partB]))
      assert.strictEqual(excluded.status, 200, JSON.stringify(excluded.value))
      const after = excluded.value as CaptureSnapshotDto
      assert.strictEqual(specOf(after, partA).parameters[0].template.pk, '202')
      assert.strictEqual(specOf(after, partA).parameters[0].category_mapping.pk, '311')
      assert.strictEqual(specOf(after, partB).parameters[0].template.pk, '201')

      const both = await record(fixture, batchId, after.revision, target, {
        ...omitting([]),
        category_mappings: [refs.capacitors202],
      })
      assert.strictEqual(both.status, 200, JSON.stringify(both.value))
      assert.strictEqual(specOf(both.value, partB).parameters[0].category_mapping.pk, '313')
    } finally {
      await fixture.dispose()
    }
  })

  test('a category change is refused while a parameter is neither mapped nor dropped', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const { batchId, partA, refs, batch } = await recordBatch(fixture)
      const target = { kind: 'part' as const, part_subject_id: partA }
      const unmapped = await record(fixture, batchId, batch.revision, target, {
        op: 'set_category',
        reference: refs.capacitors,
        parameter_mappings: [],
        drop_parameters: [],
        base: refs.resistors,
      })
      assert.strictEqual(unmapped.status, 422, JSON.stringify(unmapped.value))
      assert.strictEqual(unmapped.value.code, 'parameter_mapping_required')

      const mapped = await record(fixture, batchId, batch.revision, target, {
        op: 'set_category',
        reference: refs.capacitors,
        parameter_mappings: [{ template_pk: '201', category_mapping: refs.capacitors201 }],
        drop_parameters: [],
        base: refs.resistors,
      })
      assert.strictEqual(mapped.status, 200, JSON.stringify(mapped.value))
      assert.strictEqual(specOf(mapped.value, partA).category.pk, '82')
    } finally {
      await fixture.dispose()
    }
  })

  test('editing a Part marks its reviewed lots changed since review, and no others', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const { batchId, partA, a, b, c, refs } = await recordBatch(fixture)
      const current = await capture(fixture, batchId)
      const reviewed = await fixture.http(`/batches/${batchId}/reviews`, {
        expected_batch_revision: current.revision,
        selected_lot_ids: [a.id, b.id, c.id],
      })
      assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
      const latest = await capture(fixture, batchId)

      const sku = await record(
        fixture,
        batchId,
        latest.revision,
        { kind: 'supplier_part', part_subject_id: partA },
        {
          op: 'set_sku',
          company: refs.both,
          sku: 'S-48',
          base: { company: refs.both, sku: 'S-47' },
        },
      )
      assert.strictEqual(sku.status, 200, JSON.stringify(sku.value))
      const review = (await fixture.http(`/batches/${batchId}/operator-review`))
        .value as OperatorReviewDto
      const state = (id: string) => review.lots.find((lot) => lot.lot_id === id)?.review_state
      assert.strictEqual(state(a.id), 'changed_after_review')
      assert.strictEqual(state(b.id), 'changed_after_review')
      assert.strictEqual(state(c.id), 'reviewed')
    } finally {
      await fixture.dispose()
    }
  })

  test('a description is set on one Part and clearing removes it from the spec', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const { batchId, partA, batch } = await recordBatch(fixture)
      const target = { kind: 'part' as const, part_subject_id: partA }
      const set = await record(fixture, batchId, batch.revision, target, {
        op: 'set_description',
        value: 'Through-hole, 1/4 W',
        base: null,
      })
      assert.strictEqual(set.status, 200, JSON.stringify(set.value))
      assert.strictEqual(specOf(set.value, partA).description, 'Through-hole, 1/4 W')
      const cleared = await record(fixture, batchId, set.value.revision, target, {
        op: 'set_description',
        value: null,
        base: 'Through-hole, 1/4 W',
      })
      assert.strictEqual(cleared.status, 200, JSON.stringify(cleared.value))
      assert.strictEqual('description' in specOf(cleared.value, partA), false)
    } finally {
      await fixture.dispose()
    }
  })

  test('an edit made from an earlier value is refused, and a repeated command keeps its first answer', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const { batchId, partA, refs, batch } = await recordBatch(fixture)
      const target = { kind: 'parameter' as const, part_subject_id: partA, template_pk: '201' }
      const [read] = specOf(batch, partA).parameters
      const set = (value: string, base?: typeof read) => ({
        kind: 'record',
        target,
        operation: {
          op: 'set_parameter',
          template: refs.resistance,
          category_mapping: refs.resistors201,
          value,
          ...(base ? { base } : {}),
        },
      })
      const send = (revision: string, change: object, key = randomUUID()) =>
        fixture.http(`/batches/${batchId}/edits`, { expected_revision: revision, change }, key)

      const key = randomUUID()
      const first = await send(batch.revision, set('5.6 kΩ', read), key)
      assert.strictEqual(first.status, 200, JSON.stringify(first.value))
      const saved = first.value as CaptureSnapshotDto

      // Another tab loaded the new revision but kept a draft it began from the earlier value.
      const written = await selections(fixture, batchId)
      for (const [change, status, code] of [
        [set('6.8 kΩ', read), 409, 'record_field_changed'],
        [set('6.8 kΩ'), 422, 'record_base_missing'],
      ] as const) {
        const refusedEdit = await send(saved.revision, change)
        assert.strictEqual(refusedEdit.status, status, JSON.stringify(refusedEdit.value))
        assert.strictEqual(refusedEdit.value.code, code)
      }
      assert.deepEqual(await selections(fixture, batchId), written)

      const kept = await send(saved.revision, set('6.8 kΩ', specOf(saved, partA).parameters[0]))
      assert.strictEqual(kept.status, 200, JSON.stringify(kept.value))

      // The first command's answer was lost: sent again, it answers as it did and writes nothing.
      const repeated = await send(batch.revision, set('5.6 kΩ', read), key)
      assert.strictEqual(repeated.status, 200, JSON.stringify(repeated.value))
      assert.strictEqual(repeated.value.revision, saved.revision)
      assert.strictEqual(
        specOf(await capture(fixture, batchId), partA).parameters[0].value,
        '6.8 kΩ',
      )
    } finally {
      await fixture.dispose()
    }
  })
})
