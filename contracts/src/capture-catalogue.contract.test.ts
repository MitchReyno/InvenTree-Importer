import { assert, test } from 'vitest'
import {
  CatalogueDraftError,
  RecordEditError,
  applyRecordChange,
  catalogueDraftTwin,
  checkCatalogueDrafts,
  checkPartSpecDrafts,
  draftDependants,
  mappedPartSpec,
  partSpecDraftIds,
  partSpecSupplierDraftId,
  planCatalogueDraftUpdate,
  supplierDraftsInUse,
  validate,
  type CaptureCatalogueDraftRecordDto,
  type CapturePartSpecDto,
  type CaptureReferenceDraftRecordDto,
  type CaptureSettingsIntentDto,
  type CatalogueDraftDto,
} from './index.ts'

const context = '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03'
const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const observations = [
  {
    id: id(901),
    model: 'category',
    pk: '81',
    target_context_id: context,
    mapping: { kind: 'category' },
  },
  {
    id: id(903),
    model: 'parameter_template',
    pk: '201',
    target_context_id: context,
    mapping: { kind: 'parameter_template', model_type: 'part.part', enabled: true },
  },
  {
    id: id(905),
    model: 'category_parameter',
    pk: '301',
    target_context_id: context,
    mapping: { kind: 'category_parameter', category_id: '81', template_id: '201' },
  },
  {
    id: id(909),
    model: 'company',
    pk: '12',
    target_context_id: context,
    mapping: { kind: 'company', manufacturer: true, supplier: true },
  },
]
const mapped = (n: number, model: string) => {
  const found = observations.find((item) => item.id === id(n))!
  return { observation_id: found.id, target_context_id: context, model, pk: found.pk } as never
}

const provenance = { version: '3', actor_id: id(1), created_at: '2026-12-11T00:00:00.000Z' }
const category = (n: number, name: string, parent: object | null = null) =>
  ({
    draft_id: id(n),
    kind: 'category',
    value: { name, parent },
    ...provenance,
  }) as CaptureCatalogueDraftRecordDto
const template = (n: number, name: string, extra: object = {}) =>
  ({
    draft_id: id(n),
    kind: 'parameter_template',
    value: { name, units: null, choices: [], checkbox: false, ...extra },
    ...provenance,
  }) as CaptureCatalogueDraftRecordDto
const link = (n: number, categoryRef: object, templateRef: object) =>
  ({
    draft_id: id(n),
    kind: 'category_parameter',
    value: { category: categoryRef, template: templateRef },
    ...provenance,
  }) as CaptureCatalogueDraftRecordDto
const manufacturer = (n: number, name: string) =>
  ({
    draft_id: id(n),
    kind: 'manufacturer',
    value: { name },
    ...provenance,
  }) as CaptureCatalogueDraftRecordDto
const draftRef = (n: number, kind: string) => ({ draft_id: id(n), kind }) as never

const refusal = (run: () => unknown, code: string) => {
  let thrown: unknown = undefined
  let didThrow = false
  try {
    run()
  } catch (error) {
    didThrow = true
    thrown = error
  }
  assert.strictEqual(didThrow, true)
  assert.strictEqual(
    ((error: unknown) => {
      assert.ok(error instanceof CatalogueDraftError || error instanceof RecordEditError)
      assert.strictEqual((error as { code: string }).code, code)
      return true
    })(thrown),
    true,
  )
}

test('each draft kind validates, and a choice or name InvenTree would store differently is refused', () => {
  for (const draft of [
    category(50, 'Thin-film resistors', mapped(901, 'category')),
    template(51, 'Tolerance', { units: '%', choices: ['1', '5'] }),
    link(52, draftRef(50, 'category'), draftRef(51, 'parameter_template')),
    manufacturer(53, 'GCT'),
  ]) {
    validate('CaptureCatalogueDraftRecord', draft)
  }
  for (const value of [
    { name: ' leading', units: null, choices: [], checkbox: false },
    { name: 'Mode', units: null, choices: ['a,b'], checkbox: false },
    { name: 'Mode', units: 'x'.repeat(26), choices: [], checkbox: false },
    { name: 'x'.repeat(101), units: null, choices: [], checkbox: false },
  ]) {
    assert.throws(() =>
      validate('CatalogueDraft', { draft_id: id(51), kind: 'parameter_template', value }),
    )
  }
})

test('a category draft may sit under an existing category or another draft, never in a cycle', () => {
  checkCatalogueDrafts(
    [
      category(50, 'Resistors', mapped(901, 'category')),
      category(51, 'Thin film', draftRef(50, 'category')),
    ],
    context,
    observations,
  )
  refusal(
    () =>
      checkCatalogueDrafts(
        [category(50, 'A', draftRef(51, 'category')), category(51, 'B', draftRef(50, 'category'))],
        context,
        observations,
      ),
    'category_draft_cycle',
  )
  refusal(
    () =>
      checkCatalogueDrafts([category(50, 'A', draftRef(50, 'category'))], context, observations),
    'category_draft_cycle',
  )
  refusal(
    () =>
      checkCatalogueDrafts([category(50, 'A', draftRef(77, 'category'))], context, observations),
    'catalogue_draft_reference_invalid',
  )
})

test('a checkbox template has no units, and twins InvenTree would refuse are refused early', () => {
  refusal(
    () =>
      checkCatalogueDrafts(
        [template(51, 'Fitted', { checkbox: true, units: 'V' })],
        context,
        observations,
      ),
    'template_checkbox_units',
  )
  checkCatalogueDrafts([template(51, 'Fitted', { checkbox: true })], context, observations)
  refusal(
    () =>
      checkCatalogueDrafts(
        [template(51, 'Tolerance'), template(52, 'tolerance')],
        context,
        observations,
      ),
    'catalogue_draft_duplicate',
  )
  // The same name under different parents is two categories.
  checkCatalogueDrafts(
    [category(50, 'Film'), category(51, 'Film', mapped(901, 'category'))],
    context,
    observations,
  )
  refusal(
    () =>
      checkCatalogueDrafts(
        [
          link(52, mapped(901, 'category'), mapped(903, 'parameter_template')),
          link(53, mapped(901, 'category'), mapped(903, 'parameter_template')),
        ],
        context,
        observations,
      ),
    'catalogue_draft_duplicate',
  )
})

test('an update changes only fields that still hold their base, and refuses the rest by name', () => {
  const current = template(51, 'Tolerance', { units: '%' }).value
  assert.deepEqual(
    planCatalogueDraftUpdate(current, {
      kind: 'parameter_template',
      set: { name: 'Tol.' },
      base: { name: 'Tolerance' },
    }),
    { write: { ...current, name: 'Tol.' } },
  )
  assert.deepEqual(
    planCatalogueDraftUpdate(current, {
      kind: 'parameter_template',
      set: { name: 'Tol.', units: 'ppm' },
      base: { name: 'Tolerance', units: 'V' },
    }),
    { changed: ['units'] },
  )
  // Saving the value already there is no conflict and writes nothing.
  assert.deepEqual(
    planCatalogueDraftUpdate(current, {
      kind: 'parameter_template',
      set: { units: '%' },
      base: { units: 'V' },
    }),
    { write: null },
  )
  refusal(
    () =>
      planCatalogueDraftUpdate(current, {
        kind: 'parameter_template',
        set: { units: 'V' },
        base: {},
      }),
    'catalogue_draft_base_missing',
  )
  // A parent read back from jsonb in another key order is the same base.
  const parent = mapped(901, 'category') as Record<string, string>
  const reordered = Object.fromEntries(Object.entries(parent).reverse())
  assert.deepEqual(
    planCatalogueDraftUpdate(
      { name: 'Film', parent: parent as never },
      { kind: 'category', set: { parent: null }, base: { parent: reordered as never } },
    ),
    { write: { name: 'Film', parent: null } },
  )
})

const draftSpec = (overrides: Partial<CapturePartSpecDto> = {}): CapturePartSpecDto => ({
  name: 'Thin film resistor',
  category: draftRef(50, 'category'),
  parameters: [
    {
      template: draftRef(51, 'parameter_template'),
      category_mapping: draftRef(52, 'category_parameter'),
      value: '1%',
    },
  ],
  manufacturer: { company: draftRef(53, 'manufacturer'), mpn: 'R-10' },
  supplier: null,
  tags: [],
  ...overrides,
})
const drafts = [
  category(50, 'Thin film', mapped(901, 'category')),
  template(51, 'Tolerance', { units: '%' }),
  link(52, draftRef(50, 'category'), draftRef(51, 'parameter_template')),
  manufacturer(53, 'GCT'),
]

const none = { reference_drafts: [] }

test('a Part names drafts by identity; a link must pair its parameter’s template with the Part’s category', () => {
  checkPartSpecDrafts(draftSpec(), drafts, none)
  assert.deepEqual(partSpecDraftIds(draftSpec()), [id(50), id(51), id(52), id(53)])
  assert.strictEqual(mappedPartSpec(draftSpec()), null)
  refusal(
    () => checkPartSpecDrafts(draftSpec({ category: mapped(901, 'category') }), drafts, none),
    'parameter_category_incompatible',
  )
  refusal(
    () =>
      checkPartSpecDrafts(
        draftSpec(),
        drafts.filter((draft) => draft.draft_id !== id(53)),
        none,
      ),
    'catalogue_draft_reference_invalid',
  )
  // An existing link can't join a draft template to the Part.
  refusal(
    () =>
      checkPartSpecDrafts(
        draftSpec({
          parameters: [
            {
              template: draftRef(51, 'parameter_template'),
              category_mapping: mapped(905, 'category_parameter'),
              value: '1%',
            },
          ],
        }),
        drafts,
        none,
      ),
    'parameter_category_incompatible',
  )
  assert.deepEqual(
    draftDependants(drafts, id(50)).map((draft) => draft.draft_id),
    [id(52)],
  )
})

const supplier = (n: number, name: string) =>
  ({
    draft_id: id(n),
    kind: 'company',
    value: { name, description: '', also_manufacturer: false, logo: null },
    ...provenance,
  }) as CaptureReferenceDraftRecordDto
const newSupplier = (n: number) => ({ draft_id: id(n), kind: 'company' as const })
const partId = id(10)
const snapshotWith = (spec: CapturePartSpecDto) => ({
  parts: [{ id: partId, choice: { mode: 'create', spec } }],
  lots: [{ id: id(100), part_subject_id: partId, retired: false }],
  observations,
  catalogue_drafts: drafts,
  reference_drafts: [supplier(60, 'Rockby')],
})
const mappedSpec = (): CapturePartSpecDto => ({
  name: 'Resistor',
  category: mapped(901, 'category'),
  parameters: [
    {
      template: mapped(903, 'parameter_template'),
      category_mapping: mapped(905, 'category_parameter'),
      value: '1%',
    },
  ],
  manufacturer: { company: mapped(909, 'company'), mpn: 'R-10' },
  supplier: null,
  tags: [],
})

test('choosing a draft needs the base it was chosen from, and is refused once that has changed', () => {
  const snapshot = snapshotWith(mappedSpec())
  const target = { kind: 'manufacturer_part' as const, part_subject_id: partId }
  const choose = (base: unknown) =>
    applyRecordChange(snapshot, {
      kind: 'record',
      target,
      operation: {
        op: 'set_mpn',
        company: draftRef(53, 'manufacturer'),
        mpn: 'R-10',
        ...(base === undefined ? {} : { base: base as never }),
      },
    })
  refusal(() => choose(undefined), 'record_base_missing')
  refusal(() => choose({ company: mapped(909, 'company'), mpn: 'R-11' }), 'record_field_changed')
  const chosen = choose({ company: mapped(909, 'company'), mpn: 'R-10' })
  assert.deepEqual(chosen.specs.get(partId)!.manufacturer, {
    company: draftRef(53, 'manufacturer'),
    mpn: 'R-10',
  })
  // A draft of another kind is never taken for a manufacturer.
  refusal(
    () =>
      applyRecordChange(snapshot, {
        kind: 'record',
        target,
        operation: {
          op: 'set_mpn',
          company: draftRef(50, 'manufacturer'),
          mpn: 'R-10',
          base: { company: mapped(909, 'company'), mpn: 'R-10' },
        },
      }),
    'catalogue_draft_reference_invalid',
  )
})

test('a Part’s supplier may be one of the batch’s new suppliers, and no other draft', () => {
  const spec = { ...mappedSpec(), supplier: { company: newSupplier(60), sku: 'S-1' } }
  validate('CapturePartSpec', spec)
  // A plan before `/5` can't hold it, and it isn't one of the catalogue drafts.
  assert.strictEqual(mappedPartSpec(spec), null)
  assert.deepEqual(partSpecDraftIds(spec), [])
  assert.strictEqual(partSpecSupplierDraftId(spec), id(60))
  assert.strictEqual(partSpecSupplierDraftId(mappedSpec()), null)
  assert.throws(() =>
    validate('CapturePartSpec', {
      ...spec,
      supplier: { company: draftRef(53, 'manufacturer'), sku: 'S-1' },
    }),
  )

  const choose = (draftId: number, base: CapturePartSpecDto['supplier'] | undefined) =>
    applyRecordChange(snapshotWith(mappedSpec()), {
      kind: 'record',
      target: { kind: 'supplier_part', part_subject_id: partId },
      operation: {
        op: 'set_sku',
        company: newSupplier(draftId),
        sku: 'S-1',
        ...(base === undefined ? {} : { base }),
      },
    })
  assert.deepEqual(choose(60, null).specs.get(partId)!.supplier, spec.supplier)
  refusal(() => choose(60, undefined), 'record_base_missing')
  refusal(() => choose(60, spec.supplier), 'record_field_changed')
  refusal(() => choose(61, null), 'supplier_draft_missing')
  refusal(
    () => checkPartSpecDrafts(spec, [], { reference_drafts: [supplier(61, 'Mouser')] }),
    'supplier_draft_missing',
  )
})

test('the suppliers in use are the one the settings choose and those the Parts name, once each', () => {
  const drafts = [60, 61, 62].map((n) => supplier(n, `Supplier ${n}`))
  const using = (...named: number[]) => ({
    reference_drafts: drafts,
    parts: named.map((n) => ({
      choice: {
        mode: 'create',
        spec: { ...mappedSpec(), supplier: { company: newSupplier(n), sku: 'S-1' } },
      },
    })),
  })
  const settings = (selection: object, absent = false) => ({
    value: { supplier: { absent, selection } } as unknown as CaptureSettingsIntentDto,
  })
  const inUse = (snapshot: Parameters<typeof supplierDraftsInUse>[0]) =>
    supplierDraftsInUse(snapshot).map((draft) => draft.draft_id)
  const chosen = { mode: 'draft', draft_id: id(60) }
  assert.deepEqual(inUse({ ...using(61, 60, 61), settings_intent: settings(chosen) }), [
    id(60),
    id(61),
  ])
  assert.deepEqual(inUse({ ...using(61), settings_intent: null }), [id(61)])
  assert.deepEqual(inUse({ ...using(), settings_intent: settings(chosen, true) }), [])
  assert.deepEqual(inUse({ ...using(), settings_intent: settings({ mode: 'unset' }) }), [])
  // One no longer kept is not offered.
  assert.deepEqual(inUse({ ...using(63), settings_intent: null }), [])
  // An existing Part's supplier part is chosen outside the snapshot.
  const forExisting = supplierDraftsInUse({ ...using(61), settings_intent: null }, [id(60), id(61)])
  assert.deepEqual(
    forExisting.map(({ draft_id }) => draft_id),
    [id(61), id(60)],
  )
})

test('a draft category carries the Part’s draft parameters across with their links', () => {
  const start = draftSpec({ category: mapped(901, 'category'), parameters: [] })
  const snapshot = snapshotWith(start)
  const result = applyRecordChange(snapshot, {
    kind: 'record',
    target: { kind: 'part', part_subject_id: partId },
    operation: {
      op: 'set_category',
      reference: draftRef(50, 'category'),
      parameter_mappings: [],
      drop_parameters: [],
      base: mapped(901, 'category'),
    },
  })
  assert.deepEqual(result.specs.get(partId)!.category, draftRef(50, 'category'))
  const withParameter = snapshotWith(result.specs.get(partId)!)
  const added = applyRecordChange(withParameter, {
    kind: 'record',
    target: { kind: 'parameter', part_subject_id: partId, template_draft_id: id(51) },
    operation: {
      op: 'set_parameter',
      template: draftRef(51, 'parameter_template'),
      category_mapping: draftRef(52, 'category_parameter'),
      value: '1%',
      base: null,
    },
  })
  assert.deepEqual(added.specs.get(partId)!.parameters, draftSpec().parameters)
  // An existing category can't keep a link drafted for the new one.
  refusal(
    () =>
      applyRecordChange(snapshotWith(added.specs.get(partId)!), {
        kind: 'record',
        target: { kind: 'part', part_subject_id: partId },
        operation: {
          op: 'set_category',
          reference: mapped(901, 'category'),
          parameter_mappings: [
            { template_draft_id: id(51), category_mapping: draftRef(52, 'category_parameter') },
          ],
          drop_parameters: [],
          base: draftRef(50, 'category'),
        },
      }),
    'parameter_category_incompatible',
  )
})

test('a create may carry the record edit that puts its draft to use', () => {
  const change = {
    kind: 'catalogue_draft',
    op: 'create',
    drafts: [
      { draft_id: id(53), kind: 'manufacturer', value: { name: 'GCT' } },
    ] as CatalogueDraftDto[],
    then: {
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partId },
      operation: {
        op: 'set_mpn',
        company: draftRef(53, 'manufacturer'),
        mpn: 'R-10',
        base: null,
      },
    },
  }
  validate('CaptureEdit', { expected_revision: '4', change })
  assert.throws(() =>
    validate('CaptureEdit', {
      expected_revision: '4',
      change: {
        kind: 'catalogue_draft',
        op: 'update',
        draft_id: id(52),
        update: { kind: 'category_parameter', set: {}, base: {} },
      },
    }),
  )
})

test('a manufacturer draft and a supplier draft can’t share a name, as InvenTree keeps one company', () => {
  // Recorded in intake-server/tests/fixtures/inventree-1.5.0/manufacturer_create_clashes_with_supplier.json.
  refusal(
    () => checkCatalogueDrafts([manufacturer(53, 'GCT')], context, observations, ['GCT']),
    'company_draft_name_taken',
  )
  // InvenTree compares company names in the same case, so another case is another company.
  checkCatalogueDrafts([manufacturer(53, 'GCT')], context, observations, ['Gct'])
})

test('a twin is the draft InvenTree would treat as the same record, a template in any case', () => {
  const held = [template(51, 'Tolerance'), category(50, 'Film', mapped(901, 'category'))]
  const tolerance = {
    kind: 'parameter_template' as const,
    value: { name: 'TOLERANCE', units: '%', choices: [], checkbox: false },
  }
  assert.strictEqual(catalogueDraftTwin(held, tolerance)?.draft_id, id(51))
  assert.strictEqual(
    catalogueDraftTwin(held, { kind: 'category', value: { name: 'Film', parent: null } }),
    undefined,
  )
  assert.strictEqual(
    catalogueDraftTwin(held, {
      kind: 'category',
      value: { name: 'Film', parent: mapped(901, 'category') },
    })?.draft_id,
    id(50),
  )
})

test('leaving a draft needs the base it was left from, as choosing one does', () => {
  const snapshot = snapshotWith(draftSpec())
  const maker = (base?: unknown) =>
    applyRecordChange(snapshot, {
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partId },
      operation: {
        op: 'set_mpn',
        company: mapped(909, 'company'),
        mpn: 'R-10',
        ...(base === undefined ? {} : { base: base as never }),
      },
    })
  refusal(() => maker(), 'record_base_missing')
  refusal(() => maker({ company: mapped(909, 'company'), mpn: 'R-10' }), 'record_field_changed')
  maker(draftSpec().manufacturer)

  const remove = (base?: unknown) =>
    applyRecordChange(snapshot, {
      kind: 'record',
      target: { kind: 'parameter', part_subject_id: partId, template_draft_id: id(51) },
      operation: { op: 'remove_parameter', ...(base === undefined ? {} : { base: base as never }) },
    })
  refusal(() => remove(), 'record_base_missing')
  refusal(() => remove({ ...draftSpec().parameters[0], value: '5%' }), 'record_field_changed')
  assert.deepEqual(remove(draftSpec().parameters[0]).specs.get(partId)?.parameters, [])

  const recategorise = (base?: unknown) =>
    applyRecordChange(snapshot, {
      kind: 'record',
      target: { kind: 'part', part_subject_id: partId },
      operation: {
        op: 'set_category',
        reference: mapped(901, 'category'),
        parameter_mappings: [],
        drop_parameters: [],
        drop_draft_parameters: [id(51)],
        base_dropped: draftSpec().parameters,
        ...(base === undefined ? {} : { base: base as never }),
      },
    })
  refusal(() => recategorise(), 'record_base_missing')
  recategorise(draftRef(50, 'category'))
})

test('mapping a template across Parts refuses a Part whose parameter uses a draft link unless it is left out', () => {
  const onDraftLink = {
    ...mappedSpec(),
    parameters: [
      {
        template: mapped(903, 'parameter_template'),
        category_mapping: draftRef(52, 'category_parameter'),
        value: '1%',
      },
    ],
  }
  const linkOnObserved = [
    link(52, mapped(901, 'category'), mapped(903, 'parameter_template')),
    ...drafts.filter((draft) => draft.kind === 'manufacturer'),
  ]
  const other = id(11)
  const base = snapshotWith(onDraftLink)
  const snapshot = {
    ...base,
    parts: [...base.parts, { id: other, choice: { mode: 'create', spec: mappedSpec() } }],
    lots: [...base.lots, { id: id(101), part_subject_id: other, retired: false }],
    catalogue_drafts: linkOnObserved,
  }
  const map = (exclude: string[]) =>
    applyRecordChange(snapshot, {
      kind: 'record',
      target: { kind: 'parameter_template', pk: '201' },
      operation: {
        op: 'map_template',
        template: mapped(903, 'parameter_template'),
        category_mappings: [mapped(905, 'category_parameter')],
        exclude_parts: exclude,
        base_parts: [partId, other],
      },
    })
  refusal(() => map([]), 'record_base_missing')
  // Left out, it keeps its draft link while the other Part takes the mapping.
  const result = map([partId])
  assert.strictEqual(result.specs.get(partId), undefined)
  assert.deepEqual(
    result.specs.get(other)?.parameters.map((item) => item.category_mapping),
    [mapped(905, 'category_parameter')],
  )
})
