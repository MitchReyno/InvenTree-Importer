import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { fillConfirmations, parameterConfirmations } from '#/records/fills.service.ts'
import { existingPartBatch, PART_144 } from '#test/support/existing-part-batch.ts'
import { snapshot } from '#test/support/stage-preparation.ts'
import { companyPartChoices, lotTargets } from './existing-part-choices.service.ts'

useSystemClock()

type Batch = Awaited<ReturnType<typeof existingPartBatch>>

function choices({ fixture, batchId, a, b }: Batch) {
  return transaction(fixture.api.pool, async (client) =>
    companyPartChoices(client, batchId, await lotTargets(client, batchId, [a, b])),
  )
}

const { tolerance, maker, supplier } = PART_144

describe('existing-part choices', () => {
  test('a value is replaced only on the Part the lot uses, from what was last confirmed', async (t) => {
    const batch = await existingPartBatch(t)
    const { fixture, batchId, a, accepted, refused, valueChange } = batch
    const confirmed = () =>
      transaction(fixture.api.pool, (client) => parameterConfirmations(client, batchId, [a]))
    const change = (value: string | null, fields = {}) => valueChange(tolerance, value, fields)

    assert.strictEqual(await refused(change('1%', { part_pk: '9' })), 'existing_part_not_used')
    assert.strictEqual(await refused(change('5%')), 'parameter_not_changed')
    assert.strictEqual(await refused(change(' 1%')), 'invalid_parameter_fill')
    // InvenTree reads this as HTML and would store something else.
    assert.strictEqual(await refused(change('<b>1%</b>')), 'invalid_parameter_fill')
    // Without what it replaces it is a fill, which this lot's decision doesn't make.
    assert.strictEqual(await refused(change('1%', { expected: undefined })), 'fill_not_decided')
    const proposal = { kind: 'proposal', proposal_id: a }
    assert.strictEqual(await refused(change('1%', { source: proposal })), 'fill_source_mismatch')

    await accepted(change('1%'))
    const expected = { row_pk: '3001', data: '5%' }
    assert.deepEqual(
      (await confirmed()).map((item) => [item.template_pk, item.value, item.expected]),
      [['211', '1%', expected]],
    )
    // It is never read as a fill of an empty parameter.
    assert.isEmpty(
      await transaction(fixture.api.pool, (client) => fillConfirmations(client, batchId, [a])),
    )

    assert.strictEqual(await refused(change('2%')), 'record_field_changed')
    assert.strictEqual(await refused(change('2%', { base: undefined })), 'record_base_missing')
    await accepted(change('2%', { base: '1%' }))
    await accepted(change(null, { base: '2%' }))
    assert.isEmpty(await confirmed())
  })

  test('a company part names a company read in its role, and is kept as history', async (t) => {
    const batch = await existingPartBatch(t)
    const { fixture, a, accepted, refused, company, companyPart } = batch
    const yageo = await company(maker)
    const mouser = await company(supplier)
    const bought = { company: mouser, number: 'SKU-1' }
    const made = { company: yageo, number: 'MPN-1' }

    for (const [change, code] of [
      [companyPart('supplier', bought, { part_pk: '9' }), 'existing_part_not_used'],
      [companyPart('supplier', { company: yageo, number: 'SKU-1' }), 'company_role_incompatible'],
      [companyPart('manufacturer', bought), 'company_role_incompatible'],
      [
        companyPart('supplier', { company: { ...mouser, pk: '7001' } as never, number: 'S' }),
        'mapping_observation_invalid',
      ],
      [
        companyPart('manufacturer', { ...made, company: { draft_id: a, kind: 'manufacturer' } }),
        'company_draft_unavailable',
      ],
      [companyPart('supplier', { ...bought, number: 'SKU-1 ' }), 'invalid_company_part_number'],
      [companyPart('supplier', bought, { base: undefined }), 'record_base_missing'],
      [companyPart('supplier', bought, { base: made }), 'record_field_changed'],
    ] as const) {
      assert.strictEqual(await refused(change), code)
    }

    await accepted(companyPart('supplier', bought))
    await accepted(companyPart('manufacturer', made))
    assert.deepEqual(
      (await choices(batch)).map(({ lotId, role, choice }) => [lotId, role, choice]),
      [
        [a, 'manufacturer', made],
        [a, 'supplier', bought],
      ],
    )
    // Read again, the company is the same one.
    const again = { ...bought, company: await company(supplier) }
    await accepted(companyPart('supplier', { ...bought, number: 'SKU-2' }, { base: again }))
    await accepted(companyPart('supplier', null, { base: { ...bought, number: 'SKU-2' } }))
    assert.lengthOf(await choices(batch), 1)

    const { rows } = await fixture.db.pool.query(
      "SELECT number FROM capture_company_part_confirmation WHERE role = 'supplier' ORDER BY revision",
    )
    assert.deepEqual(
      rows.map(({ number }) => number),
      ['SKU-1', 'SKU-2', null],
    )
    for (const change of ["SET number = 'X'", null]) {
      const sql = change
        ? `UPDATE capture_company_part_confirmation ${change}`
        : 'DELETE FROM capture_company_part_confirmation'
      await assertRejects(fixture.db.pool.query(sql))
    }
  })

  test('a drafted maker stays while chosen, and a choice waits out a change of Part', async (t) => {
    const batch = await existingPartBatch(t)
    const { fixture, batchId, a, accepted, refused, companyPart } = batch
    const draft_id = '00000000-0000-4000-8000-00000000ac3e'
    const chosen = { company: { draft_id, kind: 'manufacturer' as const }, number: 'MPN-1' }
    await accepted({
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ draft_id, kind: 'manufacturer', value: { name: 'Acme' } }],
    })
    assert.strictEqual(await refused(companyPart('supplier', chosen)), 'company_draft_unavailable')
    await accepted(companyPart('manufacturer', chosen))
    const version = (await batch.edit({ kind: 'batch', title: 'Later' })).value.catalogue_drafts[0]
      .version as string
    const retire = { kind: 'catalogue_draft', op: 'retire', draft_id, base: version }
    assert.strictEqual(await refused(retire), 'catalogue_draft_in_use')

    // Another choice of Part leaves it out, so the draft can go, and it doesn't come back.
    const { lots } = await snapshot(fixture, batchId)
    const part = lots.find((lot) => lot.id === a)!.part_subject_id
    await accepted({ kind: 'part', id: part, choice: { mode: 'unknown' } })
    assert.isEmpty(await choices(batch))
    await accepted(retire)
    assert.isEmpty(await choices(batch))
  })
})

async function assertRejects(work: Promise<unknown>) {
  const failed = await work.then(
    () => false,
    () => true,
  )
  assert.isTrue(failed)
}
