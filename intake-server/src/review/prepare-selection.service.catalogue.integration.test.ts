import { randomUUID } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  RECORD_PROMISES,
  type BatchRecordsDto,
  type CapturePartSpecDto,
  type RecordPromise,
} from '@invimport/contracts'
import { assert, describe, test, type TestContext } from 'vitest'
import { observe } from '#test/support/batch-routes.ts'
import { catalogueBatch, COMPONENTS } from '#test/support/catalogue-batch.ts'

useSystemClock()

/** A test of each promise Records makes about what a round made. */
const KEPT: Record<RecordPromise, (t: TestContext) => Promise<void>> = {
  async made_used(t) {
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
  },

  async made_unlike(t) {
    const { capture, ids, edit, prepared, applied, issues } = await catalogueBatch(t)
    await applied(await prepared())
    const rename = (from: string, to: string) =>
      edit({
        kind: 'catalogue_draft',
        op: 'update',
        draft_id: ids.memory,
        update: { kind: 'category', set: { name: to }, base: { name: from } },
      })

    await rename('Memory', 'RAM')
    assert.deepEqual(
      (await issues([capture.b.id])).map(({ code, catalogue }) => [code, catalogue?.draft_id]),
      [['prior_record_spec_changed', ids.memory]],
    )

    await rename('RAM', 'Memory')
    await prepared([capture.b.id])
  },
}

describe('catalogue drafts through review, preparation and apply', () => {
  test('a Part that names a template by its draft and as the record a round made is stopped', async (t) => {
    const { capture, fixture, ids, edit, prepared, applied, issues, sent } = await catalogueBatch(t)
    await applied(await prepared())
    const [{ template: pk }] = (await sent('/api/parameter/')) as [Record<string, unknown>]
    const template = await observe(fixture, capture.batch.id, 'parameter_template', String(pk))
    const link = { draft_id: randomUUID(), kind: 'category_parameter' as const }
    const memory = { draft_id: ids.memory, kind: 'category' as const }
    await edit({
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ ...link, value: { category: memory, template } }],
    })
    const other = capture.batch.lots.find(({ id }) => id === capture.b.id)!.part_subject_id!
    const { choice } = capture.batch.parts.find(({ id }) => id === other)!
    const { spec } = choice as { spec: CapturePartSpecDto }
    const drafted = {
      template: { draft_id: ids.grade, kind: 'parameter_template' as const },
      category_mapping: { draft_id: ids.gradeLink, kind: 'category_parameter' as const },
      value: 'Military',
    }
    const observed = { template, category_mapping: link, value: 'Commercial' }
    const give = (parameters: CapturePartSpecDto['parameters']) =>
      edit({ kind: 'part', id: other, choice: { mode: 'create', spec: { ...spec, parameters } } })
    await give([drafted, observed])
    assert.deepEqual(
      (await issues([capture.b.id])).map(({ code, lot_id }) => [code, lot_id]),
      [['part_parameter_repeated', capture.b.id]],
    )
    await give([drafted])
    await applied(await prepared([capture.b.id]))
  })

  for (const [key, promise] of Object.entries(RECORD_PROMISES)) {
    test(promise, KEPT[key as RecordPromise])
  }

  test('Records reads what a round made as existing, and the rest of the batch as new', async (t) => {
    const { capture, fixture, ids, edit, prepared, applied, issues, sent } = await catalogueBatch(t)
    const records = async () => {
      const { status, value } = await fixture.http(`/batches/${capture.batch.id}/records`)
      assert.strictEqual(status, 200, JSON.stringify(value))
      const { records } = value as BatchRecordsDto
      return new Map(records.map((record) => [record.key, record]))
    }
    const other = capture.batch.lots.find(({ id }) => id === capture.b.id)!.part_subject_id!
    const made = [
      `category:draft:${ids.memory}`,
      `parameter_template:draft:${ids.grade}`,
      `category_parameter:draft:${ids.gradeLink}`,
      `company:manufacturer:draft:${ids.acme}`,
      `part:${capture.partId}`,
      `manufacturer_part:${capture.partId}`,
      `parameter:${capture.partId}:draft:${ids.grade}`,
    ]
    const stock = `stock_item:${capture.a.id}`
    const unmade = [`part:${other}`, `stock_item:${capture.b.id}`]
    const preview = await prepared()
    const before = await records()
    for (const key of [...made, stock, ...unmade]) {
      assert.strictEqual(before.get(key)?.state, 'new', key)
      assert.notProperty(before.get(key), 'made_by', key)
    }

    const run_id = await applied(preview)

    const after = await records()
    for (const key of made) {
      const record = after.get(key)!
      assert.strictEqual(record.state, 'exists', key)
      assert.deepInclude(record.made_by, { round_number: '1', run_id, outcome: 'made' }, key)
    }
    const [part] = await sent('/api/part/')
    const category = after.get(made[0]!)!
    assert.deepEqual([category.label, category.made_by!.pk], ['Memory', String(part!.category)])
    assert.strictEqual(after.get(stock)?.state, 'exists')
    for (const key of unmade) {
      assert.strictEqual(after.get(key)?.state, 'new', key)
    }
    assert.isEmpty([...after.values()].filter((record) => record.made_by?.changed_since))

    // Records says what preparing the next lot would refuse.
    await edit({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: ids.memory,
      update: { kind: 'category', set: { name: 'RAM' }, base: { name: 'Memory' } },
    })
    const renamed = (await records()).get(made[0]!)!
    assert.deepInclude(renamed.made_by, { changed_since: true, made_as: 'Memory' })
    assert.include(
      (await issues([capture.b.id])).map(({ code }) => code),
      'prior_record_spec_changed',
    )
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

  test('a later round finds what the first made renamed or deleted in InvenTree', async (t) => {
    const { capture, fake, ids, prepared, applied, issues, sent } = await catalogueBatch(t)
    await applied(await prepared())
    const pk = String((await sent('/api/part/'))[0]!.category)
    const found = async () =>
      (await issues([capture.b.id])).map(({ code, catalogue }) => [code, catalogue?.draft_id])

    // Its name in InvenTree is theirs to change; a retained preparation still reads back.
    await fake.renameCatalogue('category', pk, 'Memories')
    await prepared([capture.b.id])

    await fake.deleteCatalogue('category', pk)
    assert.deepEqual(await found(), [['inventory_read_unavailable', ids.memory]])
  })

  test('a draft’s issue is on the lot that needs it, not one whose Part is already made', async (t) => {
    const { capture, fake, ids, edit, prepared, applied, issues, sent } = await catalogueBatch(t)
    await applied(await prepared())
    const { a, b, batch, partId } = capture
    const unmade = batch.parts.find(({ id }) => id !== partId)!.id
    await edit({ kind: 'add_lot', label: 'More', note: 'Counted 5.', part_subject_id: unmade })
    const more = capture.batch.lots.find(({ id }) => id !== a.id && id !== b.id)!.id
    await edit({ kind: 'lot', id: more, quantity: { mode: 'set', value: '5' } })
    // Lots are taken in ID order, so the first of the two gets the made Part.
    const [first, needs] = [b.id, more].sort() as [string, string]
    await edit({ kind: 'lot', id: first, part_subject_id: partId })
    const found = async (lots: string[]) =>
      (await issues(lots)).map((issue) => [issue.code, issue.catalogue?.draft_id, issue.lot_id])
    const rename = (from: string, to: string) =>
      edit({
        kind: 'catalogue_draft',
        op: 'update',
        draft_id: ids.memory,
        update: { kind: 'category', set: { name: to }, base: { name: from } },
      })

    await rename('Memory', 'RAM')
    const changed = 'prior_record_spec_changed'
    assert.deepEqual(await found([first, needs]), [[changed, ids.memory, needs]])
    assert.deepEqual(await found([first]), [[changed, ids.memory, first]])
    await rename('RAM', 'Memory')

    await fake.deleteCatalogue('category', String((await sent('/api/part/'))[0]!.category))
    assert.deepInclude(await found([first, needs]), [
      'inventory_read_unavailable',
      ids.memory,
      needs,
    ])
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

  test('a new Part is held back while InvenTree would refuse its text or a value', async (t) => {
    const { capture, fake, edit, useTemplate, issues, applied, prepared, sent } =
      await catalogueBatch(t)
    const named = (name: string) => {
      const { choice } = capture.batch.parts.find((part) => part.id === capture.partId)!
      assert(choice.mode === 'create')
      const spec = { ...choice.spec, name }
      return edit({ kind: 'part', id: capture.partId, choice: { mode: 'create', spec } })
    }
    for (const name of ['NMC<b27', 'N'.repeat(101)]) {
      await named(name)
      assert.deepEqual(
        (await issues()).map(({ code }) => code),
        ['part_text_unsupported'],
        name,
      )
    }
    // Sent as InvenTree stores it, so its answer is what was sent.
    await named('NMC27C256\u200e')

    await fake.seedCatalogue({
      templates: [
        { pk: 5002, name: 'Range', choices: 'Commercial, Industrial' },
        { pk: 5003, name: 'Drop', units: 'V' },
        { pk: 5004, name: 'Rating', choices: 'Commercial, Military' },
      ],
    })
    for (const [pk, reason] of [
      ['5002', 'it isn’t one of the choices of the parameter “Range”'],
      ['5003', 'it has no number, and the parameter “Drop” is measured in V'],
    ] as const) {
      await useTemplate(pk)
      const [issue, ...others] = await issues()
      assert.isEmpty(others)
      assert.strictEqual(issue!.code, 'catalogue_value_refused')
      assert.include(issue!.message, `“Military”: ${reason}`)
    }
    assert.isEmpty(await sent('/api/part/'))
    await useTemplate('5004')
    await named('NMC27C256\u200e')
    await applied(await prepared())
    assert.strictEqual((await sent('/api/part/'))[0]!.name, 'NMC27C256')
    const [value] = await sent('/api/parameter/')
    assert.deepInclude(value, { template: '5004', data: 'Military' })
  })

  test('a /4 deployment still can’t plan a draft', async (t) => {
    const { review } = await catalogueBatch(t, 'fourth')
    const reviewed = await review()
    assert.strictEqual(reviewed.status, 409, JSON.stringify(reviewed.value))
    assert.include(JSON.stringify(reviewed.value), 'catalogue_draft_unplanned')
  })
})
