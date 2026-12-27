import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { catalogueBatch, COMPONENTS } from '#test/support/catalogue-batch.ts'

useSystemClock()

describe('catalogue drafts through review, preparation and apply', () => {
  test('a /5 deployment prepares and applies them, and a later round uses what it made', async (t) => {
    const { capture, prepared, applied, sent } = await catalogueBatch(t)
    const preview = await prepared()
    assert.deepEqual(
      preview.supported_effects!.map(({ kind }) => kind),
      [
        'create_category',
        'create_template',
        'create_category_link',
        'create_manufacturer',
        'create_part',
        'parameter',
        'manufacturer',
        'link_stock_barcode',
      ],
    )
    assert.notProperty(preview, 'catalogue_notes')
    await applied(preview)
    const [category] = await sent('/api/part/category/')
    assert.deepEqual(category, { name: 'Memory', parent: String(COMPONENTS) })
    const [first] = await sent('/api/part/')

    const later = await prepared([capture.b.id])
    assert.notInclude(
      later.supported_effects!.map(({ kind }) => kind),
      'create_category',
    )
    await applied(later)
    assert.lengthOf(await sent('/api/part/category/'), 1)
    const [, second] = await sent('/api/part/')
    assert.strictEqual(second!.category, first!.category)
  })

  test('two rounds prepared before either is applied make each record once', async (t) => {
    const { capture, prepared, approve, applied, sent } = await catalogueBatch(t)
    const first = await prepared()
    const second = await prepared([capture.b.id])
    assert.include(
      second.supported_effects!.map(({ kind }) => kind),
      'create_category',
    )

    await applied(first)
    const stale = await approve(second)
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.value))

    await applied(await prepared([capture.b.id]))
    assert.lengthOf(await sent('/api/part/category/'), 1)
  })

  test('a later round finds what the first made renamed, changed here or deleted', async (t) => {
    const { capture, fake, ids, edit, prepared, applied, issues, sent } = await catalogueBatch(t)
    await applied(await prepared())
    const pk = String((await sent('/api/part/'))[0]!.category)
    const found = async () =>
      (await issues([capture.b.id])).map(({ code, catalogue }) => [code, catalogue?.draft_id])

    // Its name in InvenTree is theirs to change; a retained preparation still reads back.
    await fake.renameCatalogue('category', pk, 'Memories')
    await prepared([capture.b.id])

    const rename = (from: string, to: string) =>
      edit({
        kind: 'catalogue_draft',
        op: 'update',
        draft_id: ids.memory,
        update: { kind: 'category', set: { name: to }, base: { name: from } },
      })
    await rename('Memory', 'RAM')
    assert.deepEqual(await found(), [['prior_record_spec_changed', ids.memory]])
    await rename('RAM', 'Memory')

    await fake.deleteCatalogue('category', pk)
    assert.deepEqual(await found(), [['inventory_read_unavailable', ids.memory]])
  })

  test('a record a run made can also be chosen, and is then held to the name it was read by', async (t) => {
    const { capture, fake, addLotIn, prepared, applied, issues, sent } = await catalogueBatch(t)
    await applied(await prepared())
    const pk = String((await sent('/api/part/'))[0]!.category)
    // B's Part names the category by its draft, and the new lot's by its PK, in one preparation.
    const both = [capture.b.id, await addLotIn(pk)]
    await prepared(both)

    await fake.renameCatalogue('category', pk, 'Memories')
    assert.include(
      (await issues(both)).map(({ code }) => code),
      'target_choice_changed',
    )
  })

  test('a record InvenTree already has blocks its draft, naming both', async (t) => {
    const { fake, ids, issues, sent } = await catalogueBatch(t)
    await fake.seedMatch({ categories: [{ pk: 5001, name: 'Memory', parent: COMPONENTS }] })
    await fake.seedCatalogue({
      templates: [{ pk: 5002, name: 'GRADE' }],
      companies: [{ pk: 5003, name: 'Acme', is_manufacturer: false, is_supplier: true }],
    })
    const found = await issues()
    assert.sameDeepMembers(
      found.map(({ code, catalogue }) => [code, catalogue?.draft_id, catalogue?.existing]),
      [
        ['catalogue_record_exists', ids.memory, { pk: '5001', label: 'Memory' }],
        ['catalogue_record_exists', ids.grade, { pk: '5002', label: 'GRADE' }],
        ['catalogue_record_exists', ids.acme, { pk: '5003', label: 'Acme' }],
      ],
    )
    assert.isEmpty(await sent('/api/part/category/'))
  })

  test('a category moved since it was read leaves the lot ready', async (t) => {
    const { fixture, capture, fake, prepared } = await catalogueBatch(t)
    const read = capture.batch.observations.find(({ pk }) => pk === String(COMPONENTS))!
    assert.deepInclude(read, { path: read.label, structural: false })
    await fake.seedMatch({ categories: [{ pk: 5001, name: 'Stores' }] })
    const { pool } = fixture.db
    await pool.query('UPDATE fake_match_category SET parent = 5001 WHERE pk = $1', [COMPONENTS])
    const again = await fixture.http(`/batches/${capture.batch.id}/observations`, {
      model: 'category',
      pk: String(COMPONENTS),
    })
    assert.strictEqual(again.value.path, `Stores/${read.label}`)
    await prepared()
  })

  test('a name that differs only in case is noted, and holds nothing', async (t) => {
    const { fake, prepared, applied } = await catalogueBatch(t)
    await fake.seedMatch({ categories: [{ pk: 5001, name: 'MEMORY', parent: COMPONENTS }] })
    await fake.seedCatalogue({
      companies: [{ pk: 5003, name: 'ACME', is_manufacturer: true, is_supplier: false }],
    })
    const preview = await prepared()
    const keys = new Map(preview.supported_effects!.map((e) => [e.operation_key, e.kind]))
    assert.sameDeepMembers(
      preview.catalogue_notes!.map((note) => [keys.get(note.operation_key), note.existing]),
      [
        ['create_category', { pk: '5001', label: 'MEMORY' }],
        ['create_manufacturer', { pk: '5003', label: 'ACME' }],
      ],
    )
    await applied(preview)
  })

  test('a list InvenTree refuses, or won’t answer, never reads as nothing there', async (t) => {
    const { fake, ids, issues, sent } = await catalogueBatch(t)
    // A list under a category that is gone is refused with 400.
    await fake.deleteCatalogue('category', String(COMPONENTS))
    const refused = await issues()
    assert.includeDeepMembers(
      refused.map(({ code, catalogue }) => [code, catalogue?.draft_id]),
      [['inventory_read_unavailable', ids.memory]],
    )
    await fake.fault('read_unavailable')
    const drafted = (await issues()).filter(({ catalogue }) => catalogue)
    assert.sameMembers(
      drafted.map(({ catalogue }) => catalogue!.draft_id),
      [ids.memory, ids.grade, ids.acme],
    )
    assert.isEmpty(await sent('/api/part/category/'))
  })

  test('text InvenTree would refuse blocks its draft by name', async (t) => {
    const { ids, edit, review, reviewIssues } = await catalogueBatch(t)
    await edit({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: ids.acme,
      update: { kind: 'manufacturer', set: { name: 'A<b>cme' }, base: { name: 'Acme' } },
    })
    assert.deepEqual(
      (await reviewIssues()).map(({ code, catalogue }) => [code, catalogue?.draft_id]),
      [['catalogue_draft_refused', ids.acme]],
    )
    const reviewed = await review()
    assert.strictEqual(reviewed.status, 409)
    assert.strictEqual(reviewed.value.code, 'catalogue_draft_refused')
  })

  test('a designated server’s new parameter blocks its lot until InvenTree has it', async (t) => {
    const { capture, fake, ids, issues, useTemplate, prepared, sent } = await catalogueBatch(
      t,
      'fifth',
      true,
    )

    const [blocked, ...others] = await issues()
    assert.lengthOf(others, 0)
    assert.deepEqual(
      [blocked!.code, blocked!.lot_id, blocked!.catalogue?.draft_id],
      ['template_needs_staff', capture.a.id, ids.grade],
    )
    assert.include(blocked!.message, 'the new parameter “Grade”')
    // The other drafts stay allowed, so a lot that needs no new parameter can be added.
    const other = await prepared([capture.b.id])
    assert.include(
      other.supported_effects!.map(({ kind }) => kind),
      'create_category',
    )

    // Once InvenTree has it, preparation names it, and the lot can use it with its value as it was.
    await fake.seedCatalogue({
      templates: [{ pk: 5002, name: 'Grade', choices: 'Commercial, Military' }],
    })
    assert.deepEqual(
      (await issues()).map(({ code, catalogue }) => [code, catalogue?.existing?.pk]),
      [['catalogue_record_exists', '5002']],
    )
    await useTemplate('5002')
    const kinds = (await prepared()).supported_effects!.map(({ kind }) => kind)
    assert.include(kinds, 'parameter')
    assert.notInclude(kinds, 'create_template')
    assert.isEmpty(await sent('/api/parameter/template/'))
  })

  test('a /4 deployment still can’t plan a draft', async (t) => {
    const { review } = await catalogueBatch(t, 'fourth')
    const reviewed = await review()
    assert.strictEqual(reviewed.status, 409, JSON.stringify(reviewed.value))
    assert.include(JSON.stringify(reviewed.value), 'catalogue_draft_unplanned')
  })
})
