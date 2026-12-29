import { randomUUID } from 'node:crypto'
import { assert, describe, test, type TestContext } from 'vitest'
import type { BatchRecordDto, CapturePartSpecDto } from '@invimport/contracts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { catalogueBatch } from '#test/support/catalogue-batch.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { existingPartBatch, PART_144 } from '#test/support/existing-part-batch.ts'
import { supplierSettings } from '#test/support/new-supplier.ts'

useSystemClock()

/** A batch with one new supplier, named by both its new Parts, and by its settings no longer. */
async function suppliedBatch(t: TestContext) {
  const batch = await catalogueBatch(t)
  const { capture, edit } = batch
  const rockby = { draft_id: randomUUID(), name: 'Rockby' }
  await edit(supplierSettings([rockby]))
  const company = { draft_id: rockby.draft_id, kind: 'company' as const }
  const supply = async (id: string, sku: string) => {
    const { choice } = capture.batch.parts.find((part) => part.id === id)!
    const spec = (choice as { spec: CapturePartSpecDto }).spec
    await edit({
      kind: 'part',
      id,
      choice: { mode: 'create', spec: { ...spec, supplier: { company, sku } } },
    })
  }
  const other = capture.batch.lots.find(({ id }) => id === capture.b.id)!.part_subject_id!
  await supply(capture.partId, 'R-1')
  await supply(other, 'R-2')
  const drafts = () => capture.batch.reference_drafts.map((draft) => draft.draft_id)
  return { ...batch, rockby, company, supply, other, drafts }
}

describe('a new supplier through review, preparation and apply', () => {
  test('one only Parts name is made once, and a later round uses it', async (t) => {
    const { capture, rockby, edit, drafts, prepared, applied, sent, tree } = await suppliedBatch(t)
    // The settings send only what they use, so this save leaves the supplier out.
    const mouser = { draft_id: randomUUID(), name: 'Mouser' }
    await edit(supplierSettings([mouser]))
    assert.sameMembers(drafts(), [rockby.draft_id, mouser.draft_id])

    const preview = await prepared()
    assert.lengthOf(
      preview.supported_effects!.filter(({ kind }) => kind === 'create_company'),
      2,
    )
    const { complete, nodes } = await tree(preview)
    assert.isTrue(complete)
    assert.deepEqual(
      nodes!.filter(({ label }) => label === 'Rockby').map(({ kind, state }) => [kind, state]),
      [['company', 'new']],
    )
    await applied(preview)
    assert.sameMembers(
      (await sent('/api/company/')).map(({ name }) => name),
      ['Mouser', 'Rockby', 'Acme'],
    )
    const [first] = await sent('/api/company/part/')
    assert.strictEqual(first!.SKU, 'R-1')

    const later = await prepared([capture.b.id])
    assert.notInclude(
      later.supported_effects!.map(({ kind }) => kind),
      'create_company',
    )
    await applied(later)
    const [, second] = await sent('/api/company/part/')
    assert.deepEqual([second!.SKU, second!.supplier], ['R-2', first!.supplier])
    assert.lengthOf(await sent('/api/company/'), 3)
  })

  test('it goes with the last Part that names it, and can’t be chosen after', async (t) => {
    const { capture, rockby, edit, drafts, other, supply } = await suppliedBatch(t)
    const mouser = { draft_id: randomUUID(), name: 'Mouser' }
    const clear = async (id: string) => {
      const { choice } = capture.batch.parts.find((part) => part.id === id)!
      const spec = (choice as { spec: CapturePartSpecDto }).spec
      await edit({
        kind: 'part',
        id,
        choice: { mode: 'create', spec: { ...spec, supplier: null } },
      })
    }
    await clear(capture.partId)
    await edit(supplierSettings([mouser]))
    assert.include(drafts(), rockby.draft_id, 'the other Part still names it')
    await clear(other)
    await edit({ ...supplierSettings([mouser]), title: 'Two packets' })
    assert.deepEqual(drafts(), [mouser.draft_id])
    let refused: unknown
    await supply(other, 'R-2').catch((error: unknown) => (refused = error))
    assert.isDefined(refused)
  })

  test('two of one name are named before anything is prepared', async (t) => {
    const { edit, issues } = await suppliedBatch(t)
    await edit(supplierSettings([{ draft_id: randomUUID(), name: 'Rockby' }]))
    assert.deepEqual(
      (await issues()).map(({ code }) => code),
      ['supplier_draft_repeated'],
    )
  })

  test('renamed after a round made it, it holds the Parts still to be made', async (t) => {
    const batch = await suppliedBatch(t)
    const { capture, rockby, edit, prepared, applied, review, issues, fixture } = batch
    await applied(await prepared())
    await edit(supplierSettings([{ ...rockby, name: 'Rockby Electronics' }]))
    assert.strictEqual((await review([capture.b.id])).status, 200)
    const { status, value } = await fixture.http(`/batches/${capture.batch.id}/preparations`, {
      expected_batch_revision: capture.batch.revision,
      selected_lot_ids: [capture.b.id],
    })
    assert.deepEqual([status, value.code], [409, 'prior_record_spec_changed'])
    // Once only Parts name it, the refusal is on a lot that needs it.
    const mouser = { draft_id: randomUUID(), name: 'Mouser' }
    await edit(supplierSettings([mouser, { ...rockby, name: 'Rockby Electronics' }]))
    assert.deepEqual(
      (await issues([capture.b.id])).map(({ code, lot_id }) => [code, lot_id]),
      [['prior_record_spec_changed', capture.b.id]],
    )
    await edit(supplierSettings([rockby]))
    await prepared([capture.b.id])
  })

  test('one deleted from InvenTree since blocks the lots that need it, by name', async (t) => {
    const { capture, fake, prepared, applied, issues, fixture } = await suppliedBatch(t)
    await applied(await prepared())
    const { rows } = await fixture.db.pool.query(
      "SELECT pk FROM fake_known_company WHERE name = 'Rockby'",
    )
    await fake.deleteCatalogue('company', String(rows[0].pk))
    const found = (await issues([capture.b.id])).filter(({ message }) => message.includes('Rockby'))
    assert.deepEqual(
      found.map(({ code, lot_id }) => [code, lot_id]),
      [['inventory_read_unavailable', capture.b.id]],
    )
  })

  test('an existing Part takes a supplier part of it, kept while that is chosen', async (t) => {
    const batch = await existingPartBatch(t)
    const { fixture, batchId, accepted, refused, companyPart, prepared, plan, apply } = batch
    const rockby = { draft_id: randomUUID(), name: 'Rockby' }
    const chosen = {
      company: { draft_id: rockby.draft_id, kind: 'company' as const },
      number: 'R-1',
    }
    assert.strictEqual(await refused(companyPart('supplier', chosen)), 'company_draft_unavailable')
    await accepted(supplierSettings([rockby]))
    assert.strictEqual(
      await refused(companyPart('manufacturer', chosen)),
      'company_draft_unavailable',
    )
    await accepted(companyPart('supplier', chosen))
    await accepted(supplierSettings([]))
    const { records } = (await fixture.http(`/batches/${batchId}/records`)).value
    const listed = records.filter(({ supplier_draft }: BatchRecordDto) => supplier_draft)
    assert.deepEqual(
      listed.map(({ label, state }: BatchRecordDto) => [label, state]),
      [['Rockby (new)', 'new']],
    )

    const preview = await prepared()
    const kinds = (await plan(preview)).effects!.map(({ kind }) => kind)
    assert.includeMembers(kinds, ['create_company', 'add_supplier_part'])
    const { result } = await apply(preview)
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    const { rows } = await fixture.db.pool.query(
      'SELECT sku, supplier_name FROM fake_listed_supplier_part WHERE part = 144',
    )
    assert.deepEqual(rows, [{ sku: 'R-1', supplier_name: 'Rockby' }])

    const mouser = await batch.company(PART_144.supplier)
    await accepted(companyPart('supplier', { company: mouser, number: 'S-1' }, { base: chosen }))
    await accepted({ ...supplierSettings([]), title: 'Two packets' })
    assert.isEmpty((await snapshotOf(fixture, batchId)).reference_drafts)
  })
})
