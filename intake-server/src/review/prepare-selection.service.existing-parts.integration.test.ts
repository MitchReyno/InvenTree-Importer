import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { existingPartBatch, PART_144 } from '#test/support/existing-part-batch.ts'

import { applyInProcess } from '#test/support/in-process-apply.ts'
import { seedOriginal, seedPages } from '#test/support/stage-images.ts'
import { answer, selectDatasheet, settle } from '#test/support/stage-preparation.ts'
import { observe } from '#test/support/batch-routes.ts'

useSystemClock()

const { tolerance, grade, power, maker, supplier } = PART_144
const DRAFT = '00000000-0000-4000-8000-00000000ac3e'

describe('changes to an existing Part through review, preparation and apply', () => {
  test('a deployment prepares, approves and applies them, with the lot’s stock', async (t) => {
    const batch = await existingPartBatch(t)
    const { fixture, accepted, valueChange, companyPart, company, prepared, plan, apply } = batch
    await accepted({
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ draft_id: DRAFT, kind: 'manufacturer', value: { name: 'Acme' } }],
    })
    await accepted(valueChange(tolerance, '1%'))
    await accepted(valueChange(grade, 'Military'))
    const acme = { draft_id: DRAFT, kind: 'manufacturer' as const }
    await accepted(companyPart('manufacturer', { company: acme, number: 'MPN-1' }))
    const mouser = await company(supplier)
    await accepted(companyPart('supplier', { company: mouser, number: 'SKU-1' }))

    // Both were renamed between two reads, and the older read is the row written last.
    await observe(fixture, batch.batchId, 'parameter_template', String(tolerance.template))
    for (const [model, pk] of [
      ['parameter_template', tolerance.template],
      ['company', supplier.pk],
    ]) {
      await fixture.db.pool.query(
        `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
         SELECT gen_random_uuid(),batch_id,target_id,target_context_id,model,pk,'Old name',observed_at - interval '1 hour',mapping
         FROM capture_observation WHERE batch_id=$1 AND model=$2 AND pk=$3 LIMIT 1`,
        [batch.batchId, model, String(pk)],
      )
    }

    const preview = await prepared()
    assert.deepEqual(
      (await plan(preview)).effects!.map(({ kind }) => kind),
      [
        'create_manufacturer',
        'parameter_change',
        'parameter_change',
        'add_manufacturer_part',
        'add_supplier_part',
        'link_stock_barcode',
        'stock_attachment',
      ],
    )
    const change = preview.supported_effects!.find(({ kind }) => kind === 'parameter_change')!
    assert.include(change.inputs, { part: '144', template: '211', data: '1%', expected: '5%' })

    const { value: shown } = await fixture.http(`/preparations/${preview.id}/tree`)
    assert.isTrue(shown.complete)
    const labels = shown.nodes.map(({ label }: { label: string }) => label)
    assert.includeMembers(labels, ['SKU-1 · Mouser', 'Tolerance'])
    assert.notInclude(labels.join(), 'Old name')

    const { result } = await apply(preview)
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    const { rows: values } = await fixture.db.pool.query(
      'SELECT data FROM fake_parameter ORDER BY pk',
    )
    assert.deepEqual(
      values.map(({ data }) => data),
      ['1%', 'Military'],
    )
    const { rows: links } = await fixture.db.pool.query(
      `SELECT s.sku, m.mpn, m.manufacturer_name FROM fake_listed_supplier_part s
       JOIN fake_listed_manufacturer_part m ON m.pk = s.manufacturer_part`,
    )
    assert.deepEqual(links, [{ sku: 'SKU-1', mpn: 'MPN-1', manufacturer_name: 'Acme' }])
  })

  test('a Part made inactive since the answer blocks until the operator is asked, and Changes then says so', async (t) => {
    const { fixture, batchId, a, codes, prepared } = await existingPartBatch(t)
    const partDetail = async () => {
      const { value } = await fixture.http(`/preparations/${(await prepared()).id}/tree`)
      return value.nodes.find(({ key }: { key: string }) => key === 'part:pk:144').detail
    }
    assert.isNull(await partDetail())

    await fixture.db.pool.query('UPDATE fake_part SET active = false WHERE pk = 144')
    assert.deepEqual(await codes(), ['match_target_inactive'])
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a] })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    await settle(fixture)
    await answer(fixture, batchId, a, 'add_stock_inactive_1')
    assert.strictEqual(await partDetail(), 'Inactive in InvenTree')
  })

  test('what InvenTree now holds blocks a change, by what is wrong', async (t) => {
    const batch = await existingPartBatch(t)
    const {
      fake,
      a,
      setValue,
      accepted,
      valueChange,
      companyPart,
      company,
      codes,
      prepared,
      plan,
    } = batch
    // The page reads the template before it confirms a change, so issues can name it.
    await observe(batch.fixture, batch.batchId, 'parameter_template', String(tolerance.template))
    await accepted(valueChange(tolerance, '1%'))
    await accepted(valueChange(grade, 'Space'))
    assert.deepEqual(await codes(), ['parameter_value_refused'])
    await accepted(valueChange(grade, null, { base: 'Space' }))
    await prepared()

    await fake.lockPart('144')
    assert.deepEqual(await codes(), ['part_locked'])
    await fake.lockPart('144', false)
    await setValue(tolerance, '2%')
    const [moved] = await batch.issues()
    assert.strictEqual(moved!.code, 'existing_value_changed')
    assert.include(moved!.message, 'InvenTree now has “2%” for Tolerance, not the value')
    // Someone already set it to the value wanted, so there is nothing to change.
    await setValue(tolerance, '1%')
    assert.notInclude(
      (await plan(await prepared())).effects!.map(({ kind }) => kind),
      'parameter_change',
    )
    await setValue(tolerance, '5%')

    // The lot's Match evidence is its maker's; a second company part of Yageo's isn't added.
    const yageo = await company(maker)
    await accepted(companyPart('manufacturer', { company: yageo, number: 'MPN-1' }))
    await prepared()
    await fake.seedMatch({
      manufacturerParts: [
        { pk: 502, part: 144, mpn: 'MPN-9', manufacturer: maker.pk, manufacturer_name: maker.name },
      ],
    })
    const [present] = await batch.issues()
    assert.strictEqual(present!.code, 'company_part_present')
    assert.include(present!.message, '“MPN-9”')
    assert.strictEqual(present!.lot_id, a)

    // InvenTree answers 400, not an empty list, once a company loses the role.
    await fake.setCompanyRoles(String(maker.pk), { manufacturer: false, supplier: true })
    assert.deepEqual(await codes(), ['target_choice_changed'])
  })

  test('a Part that isn’t purchaseable blocks its company parts, by name', async (t) => {
    const batch = await existingPartBatch(t)
    const { fake, a, accepted, valueChange, companyPart, company, prepared } = batch
    await accepted({
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ draft_id: DRAFT, kind: 'manufacturer', value: { name: 'Acme' } }],
    })
    // A maker not made yet has no list to be refused, but its part would be.
    const acme = { draft_id: DRAFT, kind: 'manufacturer' as const }
    await accepted(companyPart('manufacturer', { company: acme, number: 'MPN-1' }))
    const mouser = await company(supplier)
    await accepted(companyPart('supplier', { company: mouser, number: 'SKU-1' }))
    await accepted(valueChange(tolerance, '1%'))
    await prepared()
    await fake.setPurchaseable('144', false)
    // InvenTree refuses Match's own lists of the Part's company parts too, so the lot is blocked
    // for that as well. The cause is still named, for each company part and nothing else.
    const issues = await batch.issues()
    const named = issues.filter(({ code }) => !/^(match_validation|part_image)_/.test(code))
    assert.deepEqual(
      named.map(({ code, lot_id }) => [code, lot_id]),
      [
        ['part_not_purchaseable', a],
        ['part_not_purchaseable', a],
      ],
    )
    assert.include(named[1]!.message, 'Mark the Part purchaseable')
    await fake.setPurchaseable('144', true)
    await prepared()
  })

  test('pages cut from a data book go on the manufacturer part with the book, unless it has one', async (t) => {
    let refuseFiles = false
    const reader = (inner: MatchReader): MatchReader => ({
      ...inner,
      list: ((operation, timeoutMs) =>
        refuseFiles && operation.kind === 'list_manufacturer_part_attachments'
          ? Promise.resolve({ kind: 'unavailable', reason: 'status' })
          : inner.list(operation, timeoutMs)) as MatchReader['list'],
    })
    const batch = await existingPartBatch(t, { reader })
    const { fixture, batchId, a, b, accepted, companyPart, company, prepared, plan, codes } = batch
    const book = await seedOriginal(fixture, batchId, 'application/pdf')
    const pages = await seedPages(fixture, batchId, book)
    await selectDatasheet(fixture, batchId, a, pages)
    const yageo = { company: await company(maker), number: 'MPN-1' }
    await accepted(companyPart('manufacturer', yageo))

    const preview = await prepared()
    const stored = await plan(preview)
    assert.deepEqual(
      stored.manufacturerDatasheets!.map(({ document, version }) => [document, version.versionId]),
      [
        ['datasheet', pages.version],
        ['full_document', book.version],
      ],
    )
    // Stock is added to a Part someone already keeps, so its own file is only an attachment.
    assert.deepEqual(
      stored.partAttachments.map(({ comment, version }) => [comment, version.versionId]),
      [[null, pages.version]],
    )
    const { value: shown } = await fixture.http(`/preparations/${preview.id}/tree`)
    assert.isTrue(shown.complete)
    const { result } = await batch.apply(preview)
    assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
    const files = async () =>
      (
        await fixture.db.pool.query(
          "SELECT comment FROM fake_attachment WHERE model_type = 'manufacturerpart' AND bytes IS NOT NULL ORDER BY pk",
        )
      ).rows.map(({ comment }) => comment)
    assert.deepEqual(await files(), ['Datasheet', 'Datasheet (full document)'])

    // The other lot's same choice now finds that manufacturer part, and its datasheet.
    await batch.decide(b)
    await accepted(companyPart('manufacturer', yageo, { lot_id: b }))
    const later = await plan(await prepared([b]))
    assert.deepEqual(later.manufacturerDatasheets, [])
    await fixture.db.pool.query(
      "UPDATE fake_attachment SET comment = 'Drawing' WHERE model_type = 'manufacturerpart'",
    )
    assert.lengthOf((await plan(await prepared([b]))).manufacturerDatasheets!, 2)
    refuseFiles = true
    assert.include(await codes([b]), 'datasheet_unknown')
  })

  test('a list InvenTree doesn’t answer never reads as nothing there', async (t) => {
    let refuse = false
    const reader = (inner: MatchReader): MatchReader => ({
      ...inner,
      list: ((operation, timeoutMs) =>
        refuse && operation.kind === 'list_supplier_parts'
          ? Promise.resolve({ kind: 'unavailable', reason: 'http_400' })
          : inner.list(operation, timeoutMs)) as MatchReader['list'],
    })
    const batch = await existingPartBatch(t, { reader })
    const { accepted, companyPart, company, codes, prepared } = batch
    const mouser = await company(supplier)
    await accepted(companyPart('supplier', { company: mouser, number: 'SKU-1' }))
    await prepared()
    refuse = true
    assert.isNotEmpty(await codes())
    refuse = false
    await prepared()
  })

  test('two lots on one Part must agree, and then change it once', async (t) => {
    const batch = await existingPartBatch(t)
    const { a, b, accepted, valueChange, companyPart, company, codes, prepared, plan } = batch
    const mouser = await company(supplier)
    const sku = (number: string) => ({ company: mouser, number })
    await accepted(valueChange(tolerance, '1%'))
    await accepted(valueChange(tolerance, '2%', { lot_id: b }))
    assert.deepEqual([...new Set(await codes([a, b]))], ['parameter_choice_required'])
    await prepared([a])
    await accepted(valueChange(tolerance, '1%', { lot_id: b, base: '2%' }))
    await accepted(companyPart('supplier', sku('SKU-1')))
    await accepted(companyPart('supplier', sku('SKU-2'), { lot_id: b }))
    assert.deepEqual([...new Set(await codes([a, b]))], ['company_part_choice_required'])
    await accepted(companyPart('supplier', sku('SKU-1'), { lot_id: b, base: sku('SKU-2') }))

    const kinds = (await plan(await prepared([a, b]))).effects!.map(({ kind }) => kind)
    assert.deepEqual(
      kinds.filter((kind) => !/stock/.test(kind)),
      ['parameter_change', 'add_supplier_part'],
    )
  })

  test('a choice edited after review needs the lot reviewed again', async (t) => {
    const batch = await existingPartBatch(t)
    const { accepted, valueChange, prepared, approve } = batch
    await accepted(valueChange(tolerance, '1%'))
    const preview = await prepared()
    await accepted(valueChange(tolerance, '2%', { base: '1%' }))
    const stale = await approve(preview)
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))

    const again = await prepared()
    assert.notStrictEqual(again.review_fingerprint, preview.review_fingerprint)
    await accepted(valueChange(tolerance, null, { base: '2%' }))
    assert.isEmpty((await batch.plan(await prepared())).existingPartChanges)
  })

  test('a value changed after approval is left alone, and the stock is still added', async (t) => {
    const batch = await existingPartBatch(t)
    const { fixture, setValue, accepted, valueChange, prepared, approve } = batch
    await accepted(valueChange(tolerance, '1%'))
    const preview = await prepared()
    await setValue(tolerance, '2%')
    const approved = await approve(preview)
    // Approval works from what preparation read; the executor reads the value again.
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    await applyInProcess(fixture, approved.value.run_id)
    const run = await fixture.http(`/runs/${approved.value.run_id}`)
    const effect = run.value.supported_effects.find(
      ({ kind }: { kind: string }) => kind === 'parameter_change',
    )
    assert.include(effect, { certainty: 'none', conflict: 'existing_value_changed' })
    assert.deepEqual(effect.existing_record, { pk: '3001', value: '2%' })
    assert.isNull(effect.recovery_action)
    const { rows } = await fixture.db.pool.query('SELECT count(*)::int AS made FROM fake_stock')
    assert.strictEqual(rows[0].made, 1)
  })

  test('a lot with no location is added where its Part keeps stock, and the run says where', async (t) => {
    const batch = await existingPartBatch(t)
    const { fixture, fake, accepted, valueChange, prepared, approve, a } = batch
    await accepted({ kind: 'lot', id: a, location: { mode: 'clear' } })
    await accepted(valueChange(tolerance, '1%'))
    await fake.setDefaultLocation('144', '55')
    const approved = await approve(await prepared())
    const run = async () => (await fixture.http(`/runs/${approved.value.run_id}`)).value
    assert.deepEqual((await run()).operations[0].unplaced, { location_pk: null })

    await applyInProcess(fixture, approved.value.run_id)

    assert.deepInclude((await run()).operations[0], {
      certainty: 'confirmed',
      unplaced: { location_pk: '55' },
    })
  })

  test('a fill and a change share one lot, and a locked Part refuses both', async (t) => {
    const batch = await existingPartBatch(t, { option: 'fill_gaps_1' })
    const { fake, accepted, valueChange, codes, prepared, plan } = batch
    const fill = {
      ...valueChange({ pk: 1, template: power, data: 'x' }, '0.1 W'),
      expected: undefined,
    }
    await accepted(fill)
    await accepted(valueChange(tolerance, '1%'))
    assert.includeMembers(
      (await plan(await prepared())).effects!.map(({ kind }) => kind),
      ['parameter_fill', 'parameter_change'],
    )
    await fake.lockPart('144')
    assert.deepEqual([...new Set(await codes())], ['part_locked'])
  })
})
